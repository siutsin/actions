import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';

const { env } = process;
delete env.ACTIONS_RUNTIME_TOKEN; // The build and scan tools do not need write access to the Actions cache.
const dir = mkdtempSync(join(env.RUNNER_TEMP, 'image-'));
const archive = join(dir, 'image.tar');
const run = (command, ...args) => execFileSync(command, args, { stdio: 'inherit' });

const args = [];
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
    'linux/amd64,linux/arm64',
    '--sbom=true',
    '--provenance=mode=max',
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

for (const arch of ['amd64', 'arm64']) {
  console.log(`Scanning linux/${arch}`);
  const layout = join(dir, arch);
  run('skopeo', '--override-arch', arch, 'copy', `oci-archive:${archive}`, `oci:${layout}`);
  const scan = ['image', '--input', layout, '--scanners', 'vuln', '--severity'];
  run('trivy', ...scan, 'HIGH,CRITICAL');
  try {
    run('trivy', ...scan, 'CRITICAL', '--ignore-unfixed', '--exit-code', '42');
  } catch (error) {
    if (error.status !== 42) throw error;
    console.error(`::error::Trivy found fixable critical vulnerabilities on linux/${arch}`);
    process.exitCode = 1;
  }
}

if (!process.exitCode) appendFileSync(env.GITHUB_OUTPUT, `archive=${archive}\n`);
