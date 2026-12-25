import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'actions-'));
process.on('exit', () => rmSync(root, { recursive: true }));

// For tests only. Runs a script in an empty repository with a fake gh, which logs its arguments and token.
// "gh release download" copies the file `release`. "gh attestation verify" fails if `verified` is false.
export function runOnFakeRunner(script, { setup, env, verified = true }) {
  const dir = mkdtempSync(join(root, 'run-'));
  const path = (name) => join(dir, name);
  for (const name of ['bin', 'home', 'repo/.github', 'temp']) mkdirSync(path(name), { recursive: true });
  const gh = `#!/bin/sh
echo "gh $*" >> '${path('log')}'
echo "$GH_TOKEN" > '${path('gh-token')}'
if [ "$1" = release ]; then cp '${path('release')}' "$7/$5"; else ${verified}; fi
`;
  writeFileSync(path('bin/gh'), gh, { mode: 0o755 });
  setup(path);

  const { status, stderr } = spawnSync(process.execPath, [script], {
    encoding: 'utf8',
    cwd: path('repo'),
    env: {
      PATH: `${path('bin')}:${process.env.PATH}`,
      HOME: path('home'),
      GITHUB_PATH: path('github-path'),
      RUNNER_TEMP: path('temp'),
      ...env,
    },
  });
  const read = (name) => (existsSync(path(name)) ? readFileSync(path(name), 'utf8').replaceAll(dir, '') : null);
  return { status, stderr, log: read('log').trim().split('\n'), read };
}
