// Reads one squashed commit. Only the first line and the footers count, not other lines of the body.
export function parseCommit({ sha, message }) {
  const [header, ...rest] = message.split(/\r?\n/);
  const match = /^([\w-]+)(?:\(([^()]+)\))?(!)?: *(\S.*)$/.exec(header.trim());
  if (!match) return [];
  const [, type, scope = '', bang, subject] = match;
  const body = rest.join('\n');
  // The text ends at an empty line or the next footer, which can hold an email address.
  const note = /^BREAKING[ -]CHANGE:(.*(?:\n(?![\w-]+(?:: | #)).+)*)/m.exec(body);
  const breaking = note ? note[1].trim().replaceAll('\n', ' ') || subject : bang && subject;
  const [, releaseAs] = /^Release-As: *v?(\d+\.\d+\.\d+)\s*$/im.exec(body) ?? [];
  return [{ sha, type: type.toLowerCase(), scope, subject, breaking, releaseAs }];
}

export function compareVersions(a, b) {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

// The commits are in order from new to old.
export function nextVersion(version, commits) {
  const forced = commits.find((commit) => commit.releaseAs);
  if (forced) return forced.releaseAs;
  const [major, minor, patch] = version.split('.').map(Number);
  if (commits.some((commit) => commit.breaking)) return `${major + 1}.0.0`;
  if (commits.some((commit) => commit.type === 'feat')) return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

export function parseSections(text) {
  const sections = text.split('\n').flatMap((line) => (line.trim() ? [line.trim()] : []));
  return new Map(
    sections.map((line) => {
      const [, type, title] = /^([a-z]+)=(\S.*)$/.exec(line) ?? [];
      if (!type) throw new Error(`Expected a section such as feat=Features, not ${line}`);
      return [type, title];
    }),
  );
}

// Escapes HTML and links issues and users, but not in code.
function format(text, server, repo) {
  return text.replace(/`[^`]*`|<|>|#(\d+)|\B@([a-z\d](?:-?[a-z\d/]){0,38})/gi, (match, issue, user) => {
    if (match === '<') return '&lt;';
    if (match === '>') return '&gt;';
    if (issue) return `[${match}](${server}/${repo}/issues/${issue})`;
    return user && !user.includes('/') ? `[${match}](${server}/${user})` : match;
  });
}

// Returns the text of the release, or null if no commit is worth a release.
export function buildNotes({ commits, sections, server, repo, version, previousTag, tag, date }) {
  const listed = commits.filter(({ type, breaking, releaseAs }) => sections.has(type) || breaking || releaseAs);
  if (!listed.length) return null;
  const byScope = (a, b) => a.scope.localeCompare(b.scope) || a.subject.localeCompare(b.subject);
  const group = (title, items, line) =>
    items.length ? [`### ${title}\n\n${items.sort(byScope).map(line).join('\n')}`] : [];
  const line = (text) => (commit) =>
    `* ${commit.scope && `**${commit.scope}:** `}${format(text(commit), server, repo)}`;
  const change = (commit) =>
    `${line(({ subject }) => subject)(commit)} ([${commit.sha.slice(0, 7)}](${server}/${repo}/commit/${commit.sha}))`;
  const titles = new Set([...sections.values(), 'Miscellaneous']);
  const title = ({ type }) => sections.get(type) ?? 'Miscellaneous';
  return [
    `## [${version}](${server}/${repo}/compare/${previousTag}...${tag}) (${date})`,
    ...group(
      '⚠ BREAKING CHANGES',
      listed.filter(({ breaking }) => breaking),
      line(({ breaking }) => breaking),
    ),
    ...[...titles].flatMap((name) =>
      group(
        name,
        listed.filter((commit) => title(commit) === name),
        change,
      ),
    ),
  ].join('\n\n\n');
}

const heading = /\n(?=###? \[?v?\d+\.\d+\.\d+)/;

export function addNotes(changelog, notes) {
  const text = /^(##|$)/.test(changelog) ? `# Changelog\n\n${changelog}` : changelog;
  const index = text.search(heading);
  if (index < 0) return `${text.trim()}\n\n${notes}\n`;
  return `${text.slice(0, index)}\n${notes}\n${text.slice(index)}`;
}

// Returns the first release in the changelog.
export function readNotes(changelog) {
  const [, notes] = `\n${changelog}`.split(heading);
  if (!notes) throw new Error('The changelog has no release');
  return { version: /\d+\.\d+\.\d+/.exec(notes)[0], notes: notes.trim() };
}
