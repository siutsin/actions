import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { addNotes, buildNotes, compareVersions, nextVersion, parseCommit, parseSections, readNotes } from './notes.js';

const { env } = process;
const repo = env.GITHUB_REPOSITORY;
const { INPUT_BRANCH: branch, INPUT_CHANGELOG: path, INPUT_TAG_PREFIX: prefix } = env;
const { INPUT_PENDING_LABEL: pending, INPUT_TAGGED_LABEL: tagged } = env;
const sections = parseSections(env.INPUT_SECTIONS);

const gh = (args, body) =>
  execFileSync('gh', ['api', ...args, ...(body ? ['--input', '-'] : [])], {
    encoding: 'utf8',
    env: { ...env, GH_TOKEN: env.INPUT_GITHUB_TOKEN },
    input: body && JSON.stringify(body),
    maxBuffer: Infinity,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
const api = (method, url, body) => JSON.parse(gh(['--method', method, `repos/${repo}${url}`], body));
const list = (url) => JSON.parse(gh(['--paginate', '--slurp', `repos/${repo}${url}`])).flat();
const readChangelog = (ref) =>
  gh(['--header', 'Accept: application/vnd.github.raw+json', `repos/${repo}/contents/${path}?ref=${ref}`]);
const output = (name, value) => appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`);
const fill = (template, version) => template.replaceAll('{tag}', prefix + version).replaceAll('{version}', version);
const hasLabel = (pr, name) => pr.labels.some((label) => label.name === name);

const base = api('GET', '').default_branch;
if (branch === base) throw new Error('branch must differ from the default branch');
const findPrs = (query) => {
  const search = new URLSearchParams({ base, head: `${repo.split('/')[0]}:${branch}`, ...query });
  return api('GET', `/pulls?${search}`).filter((pr) => pr.head.repo?.full_name === repo);
};

const tags = new Map(
  list(`/git/matching-refs/tags/${encodeURIComponent(prefix)}?per_page=100`).flatMap(({ ref, object }) => {
    const version = ref.slice(`refs/tags/${prefix}`.length);
    return /^\d+\.\d+\.\d+$/.test(version) ? [[version, object.sha]] : [];
  }),
);
const latest = () => [...tags.keys()].sort(compareVersions).at(-1);
if (!tags.size) throw new Error(`Create the first tag by hand, for example ${prefix}0.1.0`);

// The label stays on a merged PR until its release is complete, so a new run continues after an error.
function release({ number, merge_commit_sha: sha }) {
  const { version, notes } = readNotes(readChangelog(sha));
  const tag = prefix + version;
  if (!tags.has(version)) {
    if (compareVersions(version, latest()) < 0) throw new Error(`${tag} is older than ${prefix}${latest()}`);
    const name = fill(env.INPUT_RELEASE_NAME, version);
    api('POST', '/releases', { tag_name: tag, target_commitish: sha, name, body: notes });
    tags.set(version, sha);
  } else if (tags.get(version) !== sha) throw new Error(`${tag} already exists for another commit than #${number}`);
  api('POST', `/issues/${number}/labels`, { labels: [tagged] });
  api('DELETE', `/issues/${number}/labels/${encodeURIComponent(pending)}`);
  output('release_created', true);
  output('tag_name', tag);
  output('version', version);
  console.log(`Released ${tag} from #${number}`);
}

function updatePr() {
  const { sha: head, commit } = api('GET', `/commits/${encodeURIComponent(base)}`);
  const previousTag = prefix + latest();
  const commits = list(`/compare/${encodeURIComponent(previousTag)}...${head}?per_page=100`)
    .flatMap((page) => page.commits)
    .reverse()
    .flatMap(({ sha, commit: { message } }) => parseCommit({ sha, message }));
  const version = nextVersion(latest(), commits);
  const tag = prefix + version;
  const date = new Date().toISOString().slice(0, 10);
  const server = env.GITHUB_SERVER_URL;
  const notes = buildNotes({ commits, sections, server, repo, version, previousTag, tag, date });
  if (!notes) {
    console.log(`Nothing to release since ${previousTag}`);
    return;
  }
  if (compareVersions(version, latest()) <= 0) throw new Error(`${tag} is not newer than ${previousTag}`);

  const title = fill(env.INPUT_TITLE, version);
  const body = `${notes}\n\n---\nMerge this PR to release \`${tag}\`.`;
  const [open] = findPrs({ state: 'open' });
  let number = open?.number;
  if (open?.body !== body) {
    const tree = api('POST', '/git/trees', {
      base_tree: commit.tree.sha,
      tree: [{ path, mode: '100644', type: 'blob', content: addNotes(readChangelog(head), notes) }],
    });
    const { sha } = api('POST', '/git/commits', { message: title, tree: tree.sha, parents: [head] });
    const ref = `refs/heads/${branch}`;
    const exists = list(`/git/matching-refs/heads/${branch}`).some((item) => item.ref === ref);
    if (exists) api('PATCH', `/git/${ref}`, { sha, force: true });
    else api('POST', '/git/refs', { ref, sha });
    if (open) api('PATCH', `/pulls/${number}`, { title, body });
    else ({ number } = api('POST', '/pulls', { title, body, base, head: branch }));
  }
  if (!open || !hasLabel(open, pending)) api('POST', `/issues/${number}/labels`, { labels: [pending] });
  output('pr_number', number);
  console.log(`#${number} releases ${tag}`);
}

const merged = findPrs({ state: 'closed', sort: 'updated', direction: 'desc', per_page: '100' });
const waiting = merged.filter((item) => item.merged_at && hasLabel(item, pending)).reverse();
waiting.forEach(release);
try {
  updatePr();
} catch (error) {
  // A failed step would stop the jobs that publish the new release, and no later run starts them again.
  if (!waiting.length) throw error;
  console.log(`::warning::The release is complete, but the next PR failed: ${error.message.split('\n')[0]}`);
}
