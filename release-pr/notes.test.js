import assert from 'node:assert/strict';
import test from 'node:test';
import { addNotes, buildNotes, compareVersions, nextVersion, parseCommit, parseSections, readNotes } from './notes.js';

const sections = parseSections('feat=Features\nfix=Bug Fixes\n');
const parse = (...messages) =>
  messages.flatMap((message, index) => parseCommit({ sha: String(index).repeat(40), message }));
const build = (...messages) =>
  buildNotes({
    commits: parse(...messages),
    sections,
    server: 'https://github.com',
    repo: 'me/repo',
    version: '1.0.1',
    previousTag: 'v1.0.0',
    tag: 'v1.0.1',
    date: '2026-01-02',
  });
const link = (index) => `([${`${index}`.repeat(7)}](https://github.com/me/repo/commit/${`${index}`.repeat(40)}))`;
const title = '## [1.0.1](https://github.com/me/repo/compare/v1.0.0...v1.0.1) (2026-01-02)';

for (const [messages, version] of [
  [['fix: a', 'chore: b'], '1.2.4'],
  [['fix: a', 'feat: b'], '1.3.0'],
  [['Feat: a'], '1.3.0'],
  [['fix(api)!: a', 'feat: b'], '2.0.0'],
  [['fix: a\n\nBREAKING CHANGE: b'], '2.0.0'],
  [['fix: a\n\nBREAKING-CHANGE: b'], '2.0.0'],
  [['chore: a\n\nRelease-As: 3.1.0', 'chore: b\n\nRelease-As: 3.0.0', 'feat!: c'], '3.1.0'],
]) {
  test(`moves 1.2.3 to ${version} for ${JSON.stringify(messages)}`, () => {
    assert.equal(nextVersion('1.2.3', parse(...messages)), version);
  });
}

test('groups the commits by section and sorts them by scope and subject', () => {
  assert.equal(
    build('fix: b (#12)', 'chore: hidden', 'feat(ui): d', 'fix(api): c', 'fix: a', 'Not conventional'),
    [
      title,
      `### Features\n\n* **ui:** d ${link(2)}`,
      `### Bug Fixes\n\n* a ${link(4)}\n* b ([#12](https://github.com/me/repo/issues/12)) ${link(0)}\n* **api:** c ${link(3)}`,
    ].join('\n\n\n'),
  );
});

test('lists a breaking change of any type', () => {
  assert.equal(
    build('chore(ci)!: drop x', 'fix: a\n\nBREAKING CHANGE: two\nlines\n\nMore.'),
    [
      title,
      '### ⚠ BREAKING CHANGES\n\n* two lines\n* **ci:** drop x',
      `### Bug Fixes\n\n* a ${link(1)}`,
      `### Miscellaneous\n\n* **ci:** drop x ${link(0)}`,
    ].join('\n\n\n'),
  );
});

test('keeps the footers after a breaking change out of the text', () => {
  const footers = 'Co-authored-by: A <a@example.com>\nSigned-off-by: B <b@example.com>\nRefs #1\nRelease-As: 2.0.0';
  const [commit] = parse(`fix: a\n\nBREAKING CHANGE: two\nlines\n${footers}`);
  assert.equal(commit.breaking, 'two lines');
  assert.equal(commit.releaseAs, '2.0.0');
});

test('accepts a breaking change with its text on the next line or without text', () => {
  const texts = ['BREAKING CHANGE:\ntwo\nlines', 'BREAKING CHANGE:', 'BREAKING CHANGE:\nRefs #1'];
  const commits = parse(...texts.map((text) => `fix: a\n\n${text}`));
  assert.deepEqual(
    commits.map(({ breaking }) => breaking),
    ['two lines', 'a', 'a'],
  );
  assert.equal(nextVersion('1.2.3', commits.slice(1)), '2.0.0');
});

test('lists a commit that sets the version', () => {
  assert.match(build('chore: a\n\nRelease-As: v2.0.0'), /### Miscellaneous\n\n\* a /);
});

test('has no notes without a commit to list', () => {
  assert.equal(build('chore: a', 'Not conventional', 'chore: b\n\nfix: only a line of the body'), null);
  assert.equal(build(), null);
});

test('escapes HTML and links users, but not in code', () => {
  assert.match(
    build('fix: <a> `<b> #1 @x` @me @org/team a@b.co'),
    /\* &lt;a&gt; `<b> #1 @x` \[@me\]\(https:\/\/github\.com\/me\) @org\/team a@b\.co /,
  );
});

test('compares versions as numbers', () => {
  assert.deepEqual(['1.10.0', '2.0.0', '1.9.10', '1.9.9'].sort(compareVersions), [
    '1.9.9',
    '1.9.10',
    '1.10.0',
    '2.0.0',
  ]);
});

test('rejects a wrong section', () => {
  for (const text of ['feat', 'feat=', 'Feat=Features']) assert.throws(() => parseSections(text), /Expected a section/);
});

test('adds the notes above the last release and reads them back', () => {
  const notes = build('fix: a');
  for (const [before, after] of [
    ['# Changelog\n\n## [1.0.0](x) (y)\n\nOld.\n', `# Changelog\n\n${notes}\n\n## [1.0.0](x) (y)\n\nOld.\n`],
    ['# Changelog\n\nIntro.\n', `# Changelog\n\nIntro.\n\n${notes}\n`],
    ['', `# Changelog\n\n${notes}\n`],
    ['# Log\n\n### [1.0.0](x) (y)\n', `# Log\n\n${notes}\n\n### [1.0.0](x) (y)\n`],
    ['## [1.0.0](x) (y)\n', `# Changelog\n\n${notes}\n\n## [1.0.0](x) (y)\n`],
  ]) {
    assert.equal(addNotes(before, notes), after);
    assert.deepEqual(readNotes(after), { version: '1.0.1', notes });
  }
  assert.equal(readNotes(`${notes}\n\n## [1.0.0](x) (y)\n`).notes, notes);
  assert.throws(() => readNotes('# Changelog\n'), /no release/);
});
