import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  attributedFindings,
  buildPrompt,
  parseReview,
  postReview,
  removeSymlinks,
  splitFindings,
  verifyChecksum,
} from './opencode.js';
import { fetchThreads } from './threads.js';

export const MUSE_VERSION = '1.5.5-R11585.1';

// Muse reads absolute paths outside its workspace, so it runs only inside
// this pinned container. The slim image ships no CA bundle, so the runner
// bundle is mounted read-only at the standard path.
export const MUSE_IMAGE =
  'docker.io/library/debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979';
const CA_CERTS = '/etc/ssl/certs/ca-certificates.crt';
const CONTAINER_HOME = '/tmp/ai-review-muse-home';
export const MUSE_OUTPUT_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          line: { type: 'integer' },
          body: { type: 'string' },
        },
        required: ['path', 'line', 'body'],
        additionalProperties: false,
      },
    },
  },
  required: ['summary', 'findings'],
  additionalProperties: false,
});

const TARGETS = {
  'linux-x64': {
    asset: 'muse-x86-linux',
    sha256: 'cd34211ca3e22a1847108c0ea2631a54f5e682b5c4ccda2312443685cde409af',
  },
  'linux-arm64': {
    asset: 'muse-aarch64-linux',
    sha256: 'ca1f71034563d1542d8a0d3a78cf1f2ecc1aa9342fa2976de66de3f04e102a13',
  },
};

export function releaseTarget(platform, arch) {
  const target = TARGETS[`${platform}-${arch}`];
  if (!target)
    throw new Error(
      `muse ${MUSE_VERSION} is not available for ${platform}/${arch}; only linux-x64 and linux-arm64 are pinned`,
    );
  return target;
}

export function installMuse({ env, platform, arch, exec, target }) {
  const resolved = target || releaseTarget(platform, arch);
  const root = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), 'muse-'));
  const bin = join(root, resolved.asset);
  const url = `https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=${MUSE_VERSION}&file=${resolved.asset}`;
  exec('curl', ['--fail', '--location', '--output', bin, url]);
  verifyChecksum(readFileSync(bin), resolved.sha256, resolved.asset, 'muse');
  chmodSync(bin, 0o755);
  return bin;
}

// Match the structured terminal facets, not a retried HTTP status. A 402 is a
// quota failure only when Muse labels it billing_error in the terminal event.
export function isQuotaFailure(output) {
  for (const line of (output || '').split('\n')) {
    try {
      const event = JSON.parse(line);
      const facets = event.payload?.event?.details?.facets;
      if (
        event.payload_type === 'task.lifecycle.status' &&
        Array.isArray(facets) &&
        facets.some((facet) => facet.error_kind === 'tier_limit')
      )
        return true;
      if (
        event.payload_type === 'run.terminal.failed' &&
        /^API error 402:.*\(billing_error\)/.test(event.payload?.reason || '')
      )
        return true;
    } catch {
      // Ignore non-JSON diagnostics.
    }
  }
  return false;
}

// Blob SHA of the root AGENTS.md at ref, or null when the file is absent. Only
// the missing-file 404 means absent, so an unknown ref or other error throws.
function agentsBlob({ env, exec }, ref) {
  try {
    return JSON.parse(exec('gh', ['api', `repos/${env.GITHUB_REPOSITORY}/contents/AGENTS.md?ref=${ref}`])).sha;
  } catch (error) {
    if (String(error.stderr).includes('Not Found (HTTP 404)')) return null;
    throw error;
  }
}

// Opt-in APPROVE or REQUEST_CHANGES for HEAD_SHA. Errors propagate, so a failed
// read or POST never looks like a clean review.
function submitVerdict({ env, exec, review }) {
  if (env.MUSE_REVIEW_VERDICT !== 'true') return;
  // Invalid-only findings never get here: postReview throws and the caller skips.
  const open =
    splitFindings(review.findings).valid.length ||
    attributedFindings(fetchThreads(exec, env.GITHUB_REPOSITORY, env.PR_NUMBER), env.HEAD_SHA, 'muse').length;
  const path = `repos/${env.GITHUB_REPOSITORY}/pulls/${env.PR_NUMBER}`;
  // The diff is read from the current head, which may be newer than HEAD_SHA.
  const pr = JSON.parse(exec('gh', ['api', path]));
  if (pr.head.sha !== env.HEAD_SHA || pr.draft) {
    console.log('::notice::Muse submitted no review verdict, because the PR head moved or the PR is a draft.');
    return;
  }
  // The review prompt follows AGENTS.md, so a PR that edits it must not steer its own verdict.
  // Compare with the merge base, so later base-branch edits do not count as changes by the PR.
  const compare = `repos/${env.GITHUB_REPOSITORY}/compare/${pr.base.sha}...${env.HEAD_SHA}`;
  const mergeBase = JSON.parse(exec('gh', ['api', compare])).merge_base_commit.sha;
  if (agentsBlob({ env, exec }, mergeBase) !== agentsBlob({ env, exec }, env.HEAD_SHA)) {
    console.log(
      '::notice::Muse submitted no review verdict, because root AGENTS.md differs between the merge base and head.',
    );
    return;
  }
  exec('gh', ['api', `${path}/reviews`, '--method', 'POST', '--input', '-'], {
    input: JSON.stringify({
      commit_id: env.HEAD_SHA,
      event: open ? 'REQUEST_CHANGES' : 'APPROVE',
      body: open ? 'Muse found unresolved problems.' : 'Muse found no problems.',
    }),
  });
}

export function runReview({ env, platform, arch, exec, target, cwd = process.cwd() }) {
  if (!env.META_API_KEY) throw new Error('META_API_KEY is required to run the muse provider');
  const timeoutMinutes = Number(env.MUSE_TIMEOUT_MINUTES || 30);
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) {
    throw new Error('MUSE_TIMEOUT_MINUTES must be a positive number');
  }
  const bin = installMuse({ env, platform, arch, exec, target });
  const diff = exec('gh', ['pr', 'diff', env.PR_NUMBER]);
  removeSymlinks(cwd);
  // Container runs as 1000:1000 while host temp dirs default to 0700 under runner UID.
  const promptDir = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), 'muse-prompt-'));
  const promptPath = join(promptDir, 'prompt.txt');
  const schemaPath = join(promptDir, 'schema.json');
  writeFileSync(promptPath, buildPrompt(diff, env.INSTRUCTIONS));
  writeFileSync(schemaPath, MUSE_OUTPUT_SCHEMA);
  chmodSync(promptDir, 0o755);
  chmodSync(promptPath, 0o644);
  chmodSync(schemaPath, 0o644);
  // Shadow .git with an empty dir: no checkout credential config or history
  // is readable inside, and the workspace mount stays read-only.
  const gitShadow = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), 'muse-git-'));
  chmodSync(gitShadow, 0o755);
  const name = `ai-review-muse-${randomUUID()}`;
  // Ember 1.1 is the default and runs at max effort. Other models, for example
  // muse-spark-1.3, need an explicit muse_model and get no effort argument.
  const model = env.MUSE_MODEL || 'muse-ember-1.1';
  const museArgs = [
    'exec',
    '--json',
    '--disable-write',
    '--disable-shell',
    '--disable-web-tools',
    '--approval-judge',
    'off',
    '--disable-reminders',
    '--disable-request-user-input',
    '--no-foreign-personal-context',
    '--no-session-log',
    '--contributor-mode',
    'off',
    '--api-key-stdin',
    '--prompt-file',
    '/prompt/prompt.txt',
    '--output-schema',
    '/prompt/schema.json',
    '--model',
    model,
  ];
  if (model === 'muse-ember-1.1') museArgs.push('--reasoning-effort', 'max');
  if (env.MAX_TURNS) museArgs.push('--max-model-steps', env.MAX_TURNS);
  // Only the binary, the read-only workspace, the prompt/schema dir, the
  // empty .git shadow and the CA bundle are mounted. Posting with gh stays
  // on the host. There is no unconfined fallback: if docker cannot start
  // the container, this step fails.
  const args = [
    'run',
    '--rm',
    '-i',
    '--name',
    name,
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges:true',
    '--user',
    '1000:1000',
    '--workdir',
    '/workspace',
    '--env',
    `HOME=${CONTAINER_HOME}`,
    '--env',
    'TBH_CREDENTIAL_BACKEND=file',
    '--env',
    `SSL_CERT_FILE=${CA_CERTS}`,
    '--volume',
    `${bin}:/usr/local/bin/muse:ro`,
    '--volume',
    `${cwd}:/workspace:ro`,
    '--volume',
    `${gitShadow}:/workspace/.git:ro`,
    '--volume',
    `${promptDir}:/prompt:ro`,
    '--volume',
    `${CA_CERTS}:${CA_CERTS}:ro`,
    MUSE_IMAGE,
    '/usr/local/bin/muse',
    ...museArgs,
  ];
  let output;
  try {
    output = exec('docker', args, {
      input: `${env.META_API_KEY}\n`,
      timeout: timeoutMinutes * 60_000,
      killSignal: 'SIGKILL',
    });
  } catch (error) {
    // Killing the docker client on timeout does not stop its container, so
    // force-remove it to make the timeout really end the run.
    try {
      exec('docker', ['rm', '-f', name]);
    } catch {
      // The container is already gone.
    }
    throw error;
  }
  const review = parseReview(output);
  try {
    postReview({ env, exec, review, provider: 'muse' });
  } catch (error) {
    // Valid findings still request changes when they could not all be posted.
    if (splitFindings(review.findings).valid.length) submitVerdict({ env, exec, review });
    throw error;
  }
  submitVerdict({ env, exec, review });
}
