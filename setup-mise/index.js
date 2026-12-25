import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { downloadRelease } from '../lib/download-release.js';

const { env } = process;
const version = env.MISE_VERSION;
const bin = join(env.HOME, '.local/bin');
const shims = join(env.HOME, '.local/share/mise/shims');
const mise = join(bin, 'mise');

const file = downloadRelease('jdx/mise', version, `mise-v${version}-linux-${process.arch}`);
mkdirSync(bin, { recursive: true });
rmSync(mise, { force: true }); // A copy would write through a symlink.
copyFileSync(file, mise);
chmodSync(mise, 0o755);
appendFileSync(env.GITHUB_PATH, `${bin}\n${shims}\n`);
// GITHUB_PATH only affects later steps, but install hooks can call mise and the tools too.
env.PATH = `${shims}:${bin}:${env.PATH}`;

const args = env.INSTALL_ARGS.split(/\s+/).filter(Boolean);
execFileSync(mise, ['install', ...args], { stdio: 'inherit' });
