import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { changedFiles, parseBots, parseRoles, reporting } from '../lib/review-gate.js';
import { aggregate, makeResult, PROVIDERS, parseProviders } from './providers.js';

const { env } = process;
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
const pr = event.pull_request;
const enabled = parseProviders(env.AI_REVIEW_PROVIDERS);
const allowedBots = parseBots(env.ALLOWED_BOTS);

// The gate context both phases rebuild from the same env.
const context = () => ({
  pr,
  sender: event.sender,
  repository: env.GITHUB_REPOSITORY,
  // For example me/repo/.github/workflows/ai-review.yaml@refs/pull/1/merge
  workflowPath: env.GITHUB_WORKFLOW_REF.replace(`${env.GITHUB_REPOSITORY}/`, '').split('@')[0],
  allowedRoles: enabled.includes('claude') || enabled.includes('opencode') ? parseRoles(env.ALLOWED_ROLES) : [],
  allowedBots,
  reviewDrafts: env.REVIEW_DRAFTS === 'true',
  skipIfChanged: [],
  changedFiles: () => changedFiles(pr.url),
});
const tokenError = (name) => {
  if (!PROVIDERS[name].requiresToken) return null;
  if (name === 'claude')
    return env.CLAUDE_CODE_OAUTH_TOKEN ? null : 'claude_code_oauth_token is required when provider is claude';
  return env.OPENCODE_API_KEY ? null : 'opencode_api_key is required when provider is opencode';
};

// Phase 1: decide which providers run. Never fails the job here, so a later
// provider is never skipped by an earlier one's failure. The check phase
// recomputes the same states and sets the one ai-review result.
function gate() {
  const finish = (claudeShouldRun, opencodeShouldRun) =>
    appendFileSync(
      env.GITHUB_OUTPUT,
      `claude-should-run=${claudeShouldRun}\nopencode-should-run=${opencodeShouldRun}\nwindow-start=${new Date().toISOString()}\nreporting=${reporting('always', 'true')}\nallowed-bots=${allowedBots}\n`,
    );
  if (!enabled.length) {
    console.log('::notice title=AI review disabled::AI review did not run, because providers is none.');
    finish(false, false);
    return;
  }
  if (env.GITHUB_EVENT_NAME !== 'pull_request') {
    console.log(
      `::notice title=AI review skipped::AI review did not run, because the event ${env.GITHUB_EVENT_NAME} is not supported.`,
    );
    finish(false, false);
    return;
  }
  const ctx = context();
  let claudeShouldRun = false;
  let opencodeShouldRun = false;
  for (const name of enabled) {
    const reason = PROVIDERS[name].skipReason(ctx);
    if (reason) console.log(`::notice title=AI review skipped::${name} did not run, because ${reason}.`);
    else if (tokenError(name)) console.log(`::error::${tokenError(name)}.`);
    else if (name === 'claude') claudeShouldRun = true;
    else if (name === 'opencode') opencodeShouldRun = true;
  }
  finish(claudeShouldRun, opencodeShouldRun);
}

const num = (name, value, fallback) => {
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    console.log(`::error::${name} must be a non-negative number, but it is ${JSON.stringify(value)}.`);
    process.exit(1);
  }
  return number;
};

// Phase 2: wait for every enabled provider, then set the check once.
function check() {
  // The gate already reported the skip. Without a pull request event there
  // is no head to poll, and this step must pass, not crash.
  if (enabled.length && env.GITHUB_EVENT_NAME !== 'pull_request') return;
  const ctx = context();
  const results = enabled.map((name) => {
    const reason = PROVIDERS[name].skipReason(ctx);
    if (reason) return makeResult(name, 'skipped', [], reason);
    const error = tokenError(name);
    if (error) return makeResult(name, 'error', [], error);
    if (name === 'claude' && env.CLAUDE_STEP_OUTCOME === 'failure')
      return makeResult(name, 'error', [], 'Claude step failed before its marked summary arrived.');
    if (name === 'opencode' && env.OPENCODE_STEP_OUTCOME === 'failure')
      return makeResult(
        name,
        'error',
        [],
        'OpenCode step failed. See its log and, if posted, the summary comment on the PR.',
      );
    return makeResult(name, 'pending');
  });
  const failOnTimeout = env.FAIL_ON_TIMEOUT !== 'false';
  const finish = () => {
    const { passed, failed } = aggregate(results, failOnTimeout);
    for (const result of failed) {
      for (const finding of result.findings) {
        console.log(
          finding.line === null
            ? `::error file=${finding.path}::Unresolved ${result.provider} finding`
            : `::error file=${finding.path},line=${finding.line}::Unresolved ${result.provider} finding`,
        );
      }
      if (result.detail) console.log(`::error::${result.detail}`);
    }
    for (const result of results) {
      if (result.state === 'timeout' && !failed.includes(result)) console.log(`::warning::${result.detail}`);
    }
    console.log(
      passed
        ? 'AI review passed. Every enabled provider is clean or resolved for this head.'
        : 'AI review failed. See the annotations above.',
    );
    process.exit(passed ? 0 : 1);
  };
  if (results.every((result) => result.state !== 'pending')) return finish();

  const waitMinutes = num('wait_minutes', env.WAIT_MINUTES, 15);
  const pollSeconds = 30;
  const headSha = pr.head.sha;
  const roundCtx = { headSha, windowStart: env.WINDOW_START };
  const timeoutDetail = (result) => {
    if (result.provider === 'claude')
      return `Claude review did not finish for ${headSha} within ${waitMinutes} min — the marked summary never arrived.`;
    if (result.provider === 'opencode')
      return `OpenCode review did not finish for ${headSha} within ${waitMinutes} min — the marked summary never arrived.`;
    if (result.detail === 'open-threads')
      return `Codex review for ${headSha} is clean but its threads are still unresolved after ${waitMinutes} min.`;
    if (result.detail === 'findings-no-threads')
      return `Codex review reported findings for ${headSha} but no thread for this head arrived within ${waitMinutes} min.`;
    return `Codex review did not arrive for ${headSha} within ${waitMinutes} min — check Automatic review is on with trigger On every push for this repo.`;
  };
  const ghJson = (args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));

  function fetchComments() {
    const comments = [];
    let page = 1;
    for (;;) {
      const batch = ghJson([
        'api',
        `repos/${env.GITHUB_REPOSITORY}/issues/${pr.number}/comments?per_page=100&page=${page}`,
      ]);
      comments.push(
        ...batch.map((comment) => ({ user: comment.user, body: comment.body, createdAt: comment.created_at })),
      );
      if (batch.length < 100) return comments;
      page++;
    }
  }

  const QUERY =
    'query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$cursor){pageInfo{hasNextPage endCursor}nodes{isResolved comments(first:1){nodes{author{__typename login} body path line createdAt originalCommit{oid}}}}}}}}';

  function fetchThreads() {
    const [owner, name] = env.GITHUB_REPOSITORY.split('/');
    const threads = [];
    let cursor = null;
    for (;;) {
      const args = [
        'api',
        'graphql',
        '-f',
        `query=${QUERY}`,
        '-F',
        `owner=${owner}`,
        '-F',
        `name=${name}`,
        '-F',
        `number=${pr.number}`,
      ];
      if (cursor) args.push('-f', `cursor=${cursor}`);
      const connection = ghJson(args).data.repository.pullRequest.reviewThreads;
      threads.push(...connection.nodes);
      if (!connection.pageInfo.hasNextPage) return threads;
      cursor = connection.pageInfo.endCursor;
    }
  }

  const sleep = (seconds) => {
    if (seconds > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
  };

  const deadline = Date.now() + waitMinutes * 60_000;
  for (;;) {
    let data = null;
    let lastReadOk = true;
    try {
      data = { comments: fetchComments(), threads: fetchThreads() };
    } catch (error) {
      lastReadOk = false;
      // One failed API call must not end a wait of up to wait_minutes.
      console.log(`::warning::Could not read provider results yet: ${error.message}`);
    }
    if (data) {
      for (const [index, result] of results.entries()) {
        if (result.state === 'pending') results[index] = PROVIDERS[result.provider].round(data, roundCtx);
      }
    }
    if (results.every((result) => result.state !== 'pending')) return finish();
    if (Date.now() >= deadline) {
      for (const [index, result] of results.entries()) {
        if (result.state === 'pending')
          results[index] = lastReadOk
            ? makeResult(result.provider, 'timeout', result.findings, timeoutDetail(result))
            : makeResult(
                result.provider,
                'error',
                result.findings,
                `Could not read provider results for ${headSha} before the deadline.`,
              );
      }
      return finish();
    }
    console.log(
      `Waiting for ${results
        .filter((result) => result.state === 'pending')
        .map((result) => result.provider)
        .join(', ')}.`,
    );
    sleep(pollSeconds);
  }
}

if (process.argv[2] === 'check') check();
else gate();
