import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPrompt, parseReview, postReview, removeSymlinks, verifyChecksum } from './opencode.js';

export const MUSE_VERSION = '1.5.5-R11585.1';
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

export function runReview({ env, platform, arch, exec, target, cwd = process.cwd() }) {
  if (!env.META_API_KEY) throw new Error('META_API_KEY is required to run the muse provider');
  const timeoutMinutes = Number(env.MUSE_TIMEOUT_MINUTES || 15);
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) {
    throw new Error('MUSE_TIMEOUT_MINUTES must be a positive number');
  }
  const bin = installMuse({ env, platform, arch, exec, target });
  const diff = exec('gh', ['pr', 'diff', env.PR_NUMBER]);
  removeSymlinks(cwd);
  const home = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), 'muse-home-'));
  const promptFile = join(home, 'prompt.txt');
  const schemaFile = join(home, 'schema.json');
  writeFileSync(promptFile, buildPrompt(diff, env.INSTRUCTIONS));
  writeFileSync(schemaFile, MUSE_OUTPUT_SCHEMA);
  const childEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !/(^|_)(TOKEN|KEY)$/.test(name)));
  const args = [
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
    promptFile,
    '--output-schema',
    schemaFile,
    '--model',
    env.MUSE_MODEL || 'muse-spark-1.1',
  ];
  if (env.MAX_TURNS) args.push('--max-model-steps', env.MAX_TURNS);
  const output = exec(bin, args, {
    cwd,
    env: { ...childEnv, HOME: home, TBH_CREDENTIAL_BACKEND: 'file' },
    input: `${env.META_API_KEY}\n`,
    timeout: timeoutMinutes * 60_000,
  });
  postReview({ env, exec, review: parseReview(output), provider: 'muse' });
}
