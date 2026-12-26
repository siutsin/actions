import { readFileSync } from 'node:fs';
import { isConventional } from './title.js';

const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));

if (!isConventional(event.pull_request?.title ?? '', process.env.INPUT_TYPES)) {
  console.log("::error::PR title must follow Conventional Commits, for example 'ci: add test workflow'");
  process.exitCode = 1;
}
