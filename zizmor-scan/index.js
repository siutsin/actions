import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { downloadRelease } from '../lib/download-release.js';

const { env } = process;

const configs = ['zizmor.yml', 'zizmor.yaml', '.github/zizmor.yml', '.github/zizmor.yaml'];
if (!configs.some((file) => existsSync(file))) {
  copyFileSync(join(import.meta.dirname, 'zizmor.yaml'), '.github/zizmor.yaml');
}

const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch];
const file = downloadRelease('zizmorcore/zizmor', env.ZIZMOR_VERSION, `zizmor-${arch}-unknown-linux-gnu.tar.gz`);
execFileSync('tar', ['-xzf', file, '-C', env.RUNNER_TEMP, 'zizmor']);

// Code scanning is not available on a private personal repository, so fail there instead of writing a report.
const isPrivate = env.PRIVATE === 'true';
const report = isPrivate ? 'inherit' : openSync(join(env.RUNNER_TEMP, 'zizmor.sarif'), 'w');
const args = isPrivate ? ['--min-severity', 'high'] : ['--format=sarif'];
const { status } = spawnSync(join(env.RUNNER_TEMP, 'zizmor'), ['--strict-collection', ...args, '.'], {
  stdio: ['ignore', report, 'inherit'],
});
// The status is null if zizmor was killed.
if (status !== 0) process.exitCode = 1;
