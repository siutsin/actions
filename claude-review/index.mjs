import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { shouldRun } from './should-run.mjs';

const { env } = process;
const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));

const changedFiles = () =>
  execFileSync('gh', ['api', `${event.pull_request.url}/files`, '--paginate', '--jq', '.[].filename'], {
    encoding: 'utf8',
  })
    .trim()
    .split('\n');

const result = shouldRun({
  eventName: env.GITHUB_EVENT_NAME,
  event,
  actor: env.GITHUB_ACTOR,
  owner: env.GITHUB_REPOSITORY_OWNER,
  repository: env.GITHUB_REPOSITORY,
  // For example me/repo/.github/workflows/claude.yaml@refs/pull/1/merge
  workflowPath: env.GITHUB_WORKFLOW_REF.replace(`${env.GITHUB_REPOSITORY}/`, '').split('@')[0],
  changedFiles,
});

console.log(`should-run=${result}`);
appendFileSync(env.GITHUB_OUTPUT, `should-run=${result}\n`);
