import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { downloadRelease } from '../lib/download-release.js';

const { env } = process;
const version = env.MISE_VERSION;
const bin = join(env.HOME, '.local/bin');
const mise = join(bin, 'mise');

const file = downloadRelease('jdx/mise', version, `mise-v${version}-linux-${process.arch}`);
mkdirSync(bin, { recursive: true });
copyFileSync(file, mise);
chmodSync(mise, 0o755);
appendFileSync(env.GITHUB_PATH, `${bin}\n${join(env.HOME, '.local/share/mise/shims')}\n`);

const args = env.INSTALL_ARGS.split(/\s+/).filter(Boolean);
execFileSync(mise, ['install', ...args], { stdio: 'inherit' });
