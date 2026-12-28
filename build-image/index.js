import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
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
// The e_machine values of the ELF header.
const machines = { 386: 3, amd64: 62, arm: 40, arm64: 183 };
const binary = env.INPUT_VERIFY_BINARY?.replace(/^\//, '');
if (binary)
  for (const platform of platforms)
    if (!machines[platform.split('/')[1]]) throw new Error(`verify_binary does not support ${platform}`);
const report = ['--severity', env.INPUT_REPORT_SEVERITY, ...(flag('REPORT_UNFIXED') ? [] : ['--ignore-unfixed'])];
const fail = ['--severity', env.INPUT_FAIL_SEVERITY, ...(flag('FAIL_UNFIXED') ? [] : ['--ignore-unfixed'])];

// Entries that hide the file in the layers below: a whiteout, which marks a deleted path, a parent
// that is not a directory any more, or a directory in place of the file.
const hiddenBy = (file) => {
  const parts = file.split('/');
  const entries = parts.flatMap((name, index) => {
    const parent = parts.slice(0, index);
    return [`.wh.${name}`, '.wh..wh..opq', name].map((entry) => [...parent, entry].join('/'));
  });
  return [...entries, `${file}/`];
};

// Returns the file from the last layer that has it.
const readFromImage = (layout, file) => {
  const blob = (digest) => join(layout, 'blobs', digest.replace(':', '/'));
  const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const tar = (...args) => execFileSync('tar', args, { maxBuffer: Infinity });
  const { layers } = json(blob(json(join(layout, 'index.json')).manifests[0].digest));
  for (const { digest } of layers.reverse()) {
    const names = tar('-tf', blob(digest)).toString().split('\n');
    if (names.includes(file)) return tar('-xOf', blob(digest), '--', file);
    if (hiddenBy(file).some((name) => names.includes(name))) break;
  }
  throw new Error(`The image does not have the file ${file}`);
};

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
  if (binary) {
    const header = readFromImage(layout, binary);
    if (header.toString('latin1', 0, 4) !== '\x7fELF' || header.readUInt16LE(18) !== machines[arch])
      throw new Error(`${binary} is not a regular ELF file for ${platform}`);
    console.log(`${binary} is built for ${platform}`);
  }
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
