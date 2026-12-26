import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';

const { env } = process;
delete env.ACTIONS_RUNTIME_TOKEN; // The build and scan tools do not need write access to the Actions cache.
const dir = mkdtempSync(join(env.RUNNER_TEMP, 'image-'));
const archive = join(dir, 'image.tar');
const run = (command, ...args) => execFileSync(command, args, { stdio: 'inherit' });

const flag = (name) => {
  const value = env[`INPUT_${name}`];
  if (!['true', 'false'].includes(value)) throw new Error(`${name.toLowerCase()} must be true or false`);
  return value === 'true';
};
const lines = (name) => (env[`INPUT_${name}`] ?? '').split('\n').flatMap((line) => line.trim() || []);
const platforms = env.INPUT_PLATFORMS.split(',');
for (const platform of platforms)
  if (!/^linux\/\w+(\/\w+)?$/.test(platform))
    throw new Error('platforms must be a list such as linux/amd64,linux/arm64');
const report = ['--severity', env.INPUT_REPORT_SEVERITY, ...(flag('REPORT_UNFIXED') ? [] : ['--ignore-unfixed'])];
const fail = ['--severity', env.INPUT_FAIL_SEVERITY, ...(flag('FAIL_UNFIXED') ? [] : ['--ignore-unfixed'])];

const args = [];
if (env.INPUT_DOCKERFILE) args.push('--file', env.INPUT_DOCKERFILE);
for (const label of lines('LABELS')) args.push('--label', label);
for (const value of lines('BUILD_ARGS')) args.push('--build-arg', value);
for (const key of ['REF', 'SHA']) {
  const value = env[`INPUT_UPSTREAM_${key}`];
  if (value) args.push('--build-arg', `UPSTREAM_${key}=${value}`);
}

const builder = execFileSync('docker', ['buildx', 'create', '--driver', 'docker-container'], {
  encoding: 'utf8',
}).trim();
try {
  run(
    'docker',
    'buildx',
    'build',
    '--builder',
    builder,
    '--platform',
    env.INPUT_PLATFORMS,
    `--sbom=${env.INPUT_SBOM}`,
    `--provenance=${env.INPUT_PROVENANCE}`,
    '--label',
    `org.opencontainers.image.source=${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}`,
    ...args,
    '--output',
    `type=oci,dest=${archive}`,
    '--',
    env.INPUT_CONTEXT,
  );
} finally {
  run('docker', 'buildx', 'rm', builder);
}

for (const platform of platforms) {
  console.log(`Scanning ${platform}`);
  const [, arch, variant] = platform.split('/');
  const layout = join(dir, platform.slice('linux/'.length).replace('/', '-'));
  const override = ['--override-arch', arch, ...(variant ? ['--override-variant', variant] : [])];
  run('skopeo', ...override, 'copy', `oci-archive:${archive}`, `oci:${layout}`);
  const scan = ['image', '--input', layout, '--scanners', env.INPUT_SCANNERS];
  run('trivy', ...scan, ...report);
  if (env.INPUT_FAIL_SEVERITY === 'none') continue;
  try {
    run('trivy', ...scan, ...fail, '--exit-code', '42');
  } catch (error) {
    if (error.status !== 42) throw error;
    console.error(`::error::Trivy found problems of severity ${env.INPUT_FAIL_SEVERITY} on ${platform}`);
    process.exitCode = 1;
  }
}

if (!process.exitCode) appendFileSync(env.GITHUB_OUTPUT, `archive=${archive}\n`);
