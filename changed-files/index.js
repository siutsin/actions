import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const { env } = process;
const patterns = env.INPUT_FILES.split('\n').flatMap((line) => line.trim() || []);
if (!patterns.length || patterns.some((pattern) => !/^[\w./*@+ -]+$/.test(pattern)))
  throw new Error('files must list patterns made of names, / and *, one per line');
const glob = { '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '.': '\\.', '+': '\\+' };
const matcher = new RegExp(`^(?:${patterns.map((p) => p.replace(/\*\*\/|\*\*|[*.+]/g, (c) => glob[c])).join('|')})$`);

const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
const list = (path, jq) =>
  execFileSync('gh', ['api', `repos/${env.GITHUB_REPOSITORY}/${path}`, '--paginate', '--jq', jq], {
    encoding: 'utf8',
    env: { ...env, GH_TOKEN: env.INPUT_GITHUB_TOKEN },
    maxBuffer: 1e8,
  })
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const row = '[.filename, .previous_filename]';

// GitHub lists at most this number of files. A full list can lack files, so it counts as unknown.
let limit;
let files;
if (event.pull_request) {
  limit = 3000;
  files = list(`pulls/${event.pull_request.number}/files?per_page=100`, `.[] | ${row}`);
} else if (!event.forced && /[^0]/.test(event.before ?? '')) {
  // GitHub compares with the merge base, which hides files that a force push took back.
  limit = 300;
  files = list(`compare/${event.before}...${event.after}`, `.files[]? | ${row}`);
}
const known = files && files.length < limit;
const match = known && files.flat().find((file) => file && matcher.test(file));
console.log(known ? `${files.length} changed files, first match: ${match ?? 'none'}` : 'The changes are unknown.');
appendFileSync(env.GITHUB_OUTPUT, `matched=${!known || match !== undefined}\n`);
