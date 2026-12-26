import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { parseBots, parseList, parseRoles, reporting, skipReason } from './skip-reason.js';

const { env } = process;
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));

const changedFiles = () =>
  execFileSync(
    'gh',
    ['api', `${event.pull_request.url}/files`, '--paginate', '--jq', '.[] | .filename, (.previous_filename // empty)'],
    {
      encoding: 'utf8',
    },
  )
    .trim()
    .split('\n');

const report = reporting(env.SUMMARY, env.INLINE_COMMENTS);
const allowedBots = parseBots(env.ALLOWED_BOTS);
const reason = skipReason({
  eventName: env.GITHUB_EVENT_NAME,
  event,
  repository: env.GITHUB_REPOSITORY,
  // For example me/repo/.github/workflows/claude.yaml@refs/pull/1/merge
  workflowPath: env.GITHUB_WORKFLOW_REF.replace(`${env.GITHUB_REPOSITORY}/`, '').split('@')[0],
  allowedRoles: parseRoles(env.ALLOWED_ROLES),
  allowedBots,
  reviewDrafts: env.REVIEW_DRAFTS === 'true',
  skipIfChanged: parseList(env.SKIP_IF_CHANGED),
  changedFiles,
});

if (reason) console.log(`::notice title=Claude skipped::Claude did not run, because ${reason}.`);
appendFileSync(env.GITHUB_OUTPUT, `should-run=${!reason}\nallowed-bots=${allowedBots}\nreporting=${report}\n`);
