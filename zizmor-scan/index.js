import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { downloadRelease } from '../lib/download-release.js';

const { env } = process;
if (!['true', 'false'].includes(env.STRICT_COLLECTION)) throw new Error('strict_collection must be true or false');
const strict = env.STRICT_COLLECTION === 'true' ? ['--strict-collection'] : [];

const configs = ['zizmor.yml', 'zizmor.yaml', '.github/zizmor.yml', '.github/zizmor.yaml'];
if (!configs.some((file) => existsSync(file))) {
  copyFileSync(join(import.meta.dirname, 'zizmor.yaml'), '.github/zizmor.yaml');
}

const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch];
const file = downloadRelease(
  'zizmorcore/zizmor',
  env.VERSION || env.ZIZMOR_VERSION,
  `zizmor-${arch}-unknown-linux-gnu.tar.gz`,
);
execFileSync('tar', ['-xzf', file, '-C', env.RUNNER_TEMP, 'zizmor']);

// Code scanning is not available on a private personal repository, so fail there instead of writing a report.
const isPrivate = env.PRIVATE === 'true';
const report = isPrivate ? 'inherit' : openSync(join(env.RUNNER_TEMP, 'zizmor.sarif'), 'w');
const args = isPrivate ? ['--min-severity', env.MIN_SEVERITY] : ['--format=sarif'];
execFileSync(join(env.RUNNER_TEMP, 'zizmor'), [...strict, ...args, '.'], {
  stdio: ['ignore', report, 'inherit'],
});
