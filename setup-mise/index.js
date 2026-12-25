import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { downloadRelease } from '../lib/download-release.js';

// renovate: jdx/mise
const MISE_VERSION = '2026.12.18';

const { env } = process;
const bin = join(env.HOME, '.local/bin');
const shims = join(env.HOME, '.local/share/mise/shims');
const mise = join(bin, 'mise');

// mise reads GITHUB_TOKEN. Only the download gets GH_TOKEN, so that install hooks keep the one of the job.
env.GITHUB_TOKEN = env.INPUT_GITHUB_TOKEN;
const downloadEnv = { ...env, GH_TOKEN: env.INPUT_GITHUB_TOKEN };

const file = downloadRelease('jdx/mise', MISE_VERSION, `mise-v${MISE_VERSION}-linux-${process.arch}`, downloadEnv);
mkdirSync(bin, { recursive: true });
rmSync(mise, { force: true }); // A copy would write through a symlink.
copyFileSync(file, mise);
chmodSync(mise, 0o755);
appendFileSync(env.GITHUB_PATH, `${bin}\n${shims}\n`);
// GITHUB_PATH only affects later steps, but install hooks can call mise and the tools too.
env.PATH = `${shims}:${bin}:${env.PATH}`;
// Only JavaScript actions get this token. Install scripts could use it to change the Actions cache.
delete env.ACTIONS_RUNTIME_TOKEN;

const args = env.INPUT_INSTALL_ARGS.split(/\s+/).filter(Boolean);
execFileSync(mise, ['install', ...args], { stdio: 'inherit' });
