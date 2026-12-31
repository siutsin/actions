import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import {
  botName,
  changedFiles,
  isAllowedBotUser,
  parseBots,
  parseList,
  parseRoles,
  pullRequestSkipReason,
  reporting,
} from '../lib/review-gate.js';
import { boundUnresolved, decide, verdictFor } from './codex.js';

const { env } = process;
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
const finish = (text, code) => {
  appendFileSync(env.GITHUB_OUTPUT, text);
  process.exit(code);
};
const summary = (text) => {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
};

const provider = env.AI_REVIEW_PROVIDER || 'codex';
if (!['codex', 'claude', 'none'].includes(provider)) {
  console.log(`::error::provider must be codex, claude or none, but it is ${JSON.stringify(provider)}`);
  process.exit(1);
}
if (provider === 'none') {
  console.log('::notice title=AI review disabled::AI review did not run, because provider is none.');
  finish('provider=none\nshould-run=false\n', 0);
}
if (env.GITHUB_EVENT_NAME !== 'pull_request') {
  console.log(
    `::notice title=AI review skipped::AI review did not run, because the event ${env.GITHUB_EVENT_NAME} is not supported.`,
  );
  finish(`provider=${provider}\nshould-run=false\n`, 0);
}

const allowedBots = parseBots(env.ALLOWED_BOTS);
const pr = event.pull_request;
const { sender } = event;
let reason = null;
if (provider === 'claude') {
  // The full gate protects the Claude token and its cost.
  reason =
    sender.type === 'Bot' && !isAllowedBotUser(sender, allowedBots)
      ? `the bot ${sender.login} started this run`
      : pullRequestSkipReason({
          pr,
          repository: env.GITHUB_REPOSITORY,
          // For example me/repo/.github/workflows/ai-review.yaml@refs/pull/1/merge
          workflowPath: env.GITHUB_WORKFLOW_REF.replace(`${env.GITHUB_REPOSITORY}/`, '').split('@')[0],
          allowedRoles: parseRoles(env.ALLOWED_ROLES),
          allowedBots,
          reviewDrafts: env.REVIEW_DRAFTS === 'true',
          skipIfChanged: parseList(env.SKIP_IF_CHANGED),
          changedFiles: () => changedFiles(pr.url),
        });
} else if (pr.head.repo?.full_name !== env.GITHUB_REPOSITORY) {
  // Codex mode skips only forks and drafts. Every other PR must get a verdict.
  reason = 'the PR comes from a fork';
} else if (pr.draft && env.REVIEW_DRAFTS !== 'true') {
  reason = 'the PR is a draft';
}
if (reason) {
  console.log(`::notice title=AI review skipped::AI review did not run, because ${reason}.`);
  finish(`provider=${provider}\nshould-run=false\n`, 0);
}

if (provider === 'claude') {
  if (!env.CLAUDE_CODE_OAUTH_TOKEN) {
    console.log('::error::claude_code_oauth_token is required when provider is claude.');
    finish('provider=claude\nshould-run=false\n', 1);
  }
  finish(
    `provider=claude\nshould-run=true\nallowed-bots=${allowedBots}\nreporting=${reporting(env.SUMMARY, env.INLINE_COMMENTS)}\n`,
    0,
  );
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
const waitMinutes = num('wait_minutes', env.WAIT_MINUTES, 15);
// Callers can set the poll interval with the AI_REVIEW_POLL_SECONDS job env var.
const pollSeconds = num('AI_REVIEW_POLL_SECONDS', env.AI_REVIEW_POLL_SECONDS, 30);
const failOnTimeout = env.FAIL_ON_TIMEOUT !== 'false';
const botLogin = botName(env.CODEX_BOT_LOGIN);
const headSha = pr.head.sha;
const ghJson = (args) => JSON.parse(execFileSync('gh', args, { encoding: 'utf8' }));

function fetchComments() {
  const comments = [];
  let page = 1;
  for (;;) {
    const batch = ghJson([
      'api',
      `repos/${env.GITHUB_REPOSITORY}/issues/${pr.number}/comments?per_page=100&page=${page}`,
    ]);
    comments.push(...batch.map((comment) => ({ user: comment.user, body: comment.body })));
    if (batch.length < 100) return comments;
    page++;
  }
}

const QUERY =
  'query($owner:String!,$name:String!,$number:Int!,$cursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$cursor){pageInfo{hasNextPage endCursor}nodes{isResolved path line comments(first:1){nodes{author{login} path line commit{oid}}}}}}}}';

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
    if (cursor) args.push('-F', `cursor=${cursor}`);
    const connection = ghJson(args).data.repository.pullRequest.reviewThreads;
    threads.push(...connection.nodes);
    if (!connection.pageInfo.hasNextPage) return threads;
    cursor = connection.pageInfo.endCursor;
  }
}

const sleep = (seconds) => {
  if (seconds > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
};

const failWithThreads = (threads) => {
  for (const thread of threads) {
    console.log(
      thread.line === null
        ? `::error file=${thread.path}::Unresolved Codex finding`
        : `::error file=${thread.path},line=${thread.line}::Unresolved Codex finding`,
    );
  }
  console.log(`::error::Codex review found unresolved issues for ${headSha}.`);
  summary(`Codex review found unresolved issues for ${headSha}.\n`);
  finish('provider=codex\nshould-run=false\nresult=failed\n', 1);
};

const deadline = Date.now() + waitMinutes * 60_000;
for (;;) {
  let verdict = null;
  let older = 0;
  let threads = [];
  try {
    ({ verdict, older } = verdictFor(fetchComments(), botLogin, headSha));
    threads = boundUnresolved(fetchThreads(), botLogin, headSha);
  } catch (error) {
    // One failed API call must not end a wait of up to wait_minutes.
    verdict = null;
    older = 0;
    threads = [];
    console.log(`::warning::Could not read the Codex review yet: ${error.message}`);
  }
  const decision = decide(verdict, threads);
  if (decision === 'pass') {
    console.log(`Codex review passed for ${headSha}.`);
    summary(`Codex review passed for ${headSha}.\n`);
    finish('provider=codex\nshould-run=false\nresult=passed\n', 0);
  }
  if (decision === 'fail') failWithThreads(threads);
  if (Date.now() >= deadline) {
    // Open threads at the deadline are a fail, not a missing verdict.
    if (threads.length) failWithThreads(threads);
    const olderNote = older ? ' Only verdicts for older commits exist.' : '';
    const message = `Codex review did not arrive for ${headSha} within ${waitMinutes} min — check Automatic review is on with trigger On every push for this repo.${olderNote}`;
    summary(`${message}\n`);
    if (failOnTimeout) {
      console.log(`::error::${message}`);
      finish('provider=codex\nshould-run=false\nresult=failed\n', 1);
    }
    console.log(`::warning::${message}`);
    finish('provider=codex\nshould-run=false\nresult=passed\n', 0);
  }
  console.log(`Codex review for ${headSha} has not arrived yet.`);
  sleep(pollSeconds);
}
