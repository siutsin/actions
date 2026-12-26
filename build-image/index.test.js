import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

function run(env = {}) {
  const inputs = {
    INPUT_CONTEXT: '.',
    INPUT_PLATFORMS: 'linux/amd64,linux/arm64',
    INPUT_SBOM: 'true',
    INPUT_PROVENANCE: 'mode=max',
    INPUT_SCANNERS: 'vuln',
    INPUT_REPORT_SEVERITY: 'HIGH,CRITICAL',
    INPUT_REPORT_UNFIXED: 'true',
    INPUT_FAIL_SEVERITY: 'CRITICAL',
    INPUT_FAIL_UNFIXED: 'false',
    ACTIONS_RUNTIME_TOKEN: 'test',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: 'owner/repo',
    ...env,
  };
  return runOnFakeRunner(join(import.meta.dirname, 'index.js'), {
    env: inputs,
    setup(path) {
      writeFileSync(path('log'), '');
      for (const tool of ['docker', 'skopeo', 'trivy']) {
        writeFileSync(
          path(`bin/${tool}`),
          `#!${process.execPath}
const command = ['${tool}', ...process.argv.slice(2)].join(' ');
require('node:fs').appendFileSync('${path('log')}', command + '\\n');
if (process.env.ACTIONS_RUNTIME_TOKEN) process.exit(2);
if (command.startsWith('docker buildx create')) console.log('builder');
if (command.includes(process.env.FAIL)) process.exit(Number(process.env.CODE));
`,
          { mode: 0o755 },
        );
      }
      inputs.GITHUB_OUTPUT = path('output');
    },
  });
}

test('scans both platforms from the same archive before returning it', () => {
  const { status, log, read } = run();
  assert.equal(status, 0);
  const output = read('output');
  assert.match(output, /^archive=\/temp\/image-\w+\/image.tar\n$/);
  const dir = dirname(output.split('=')[1]);
  assert.deepEqual(log, [
    'docker buildx create --driver docker-container',
    `docker buildx build --builder builder --platform linux/amd64,linux/arm64 --sbom=true --provenance=mode=max --label org.opencontainers.image.source=https://github.com/owner/repo --output type=oci,dest=${dir}/image.tar -- .`,
    'docker buildx rm builder',
    ...['amd64', 'arm64'].flatMap((arch) => [
      `skopeo --override-arch ${arch} copy oci-archive:${dir}/image.tar oci:${dir}/${arch}`,
      `trivy image --input ${dir}/${arch} --scanners vuln --severity HIGH,CRITICAL`,
      `trivy image --input ${dir}/${arch} --scanners vuln --severity CRITICAL --ignore-unfixed --exit-code 42`,
    ]),
  ]);
});

test('passes the upstream arguments and context and removes the builder on failure', () => {
  const { status, log, read } = run({
    INPUT_CONTEXT: 'images/app',
    INPUT_UPSTREAM_REF: 'v1',
    INPUT_UPSTREAM_SHA: 'abc',
    FAIL: 'buildx build',
    CODE: '1',
  });
  assert.equal(status, 1);
  assert.match(log[1], /--build-arg UPSTREAM_REF=v1 --build-arg UPSTREAM_SHA=abc .* -- images\/app$/);
  assert.equal(log.at(-1), 'docker buildx rm builder');
  assert.equal(read('output'), null);
});

test('uses all other settings', () => {
  const { status, log, read } = run({
    INPUT_DOCKERFILE: 'app/Dockerfile',
    INPUT_PLATFORMS: 'linux/arm/v7',
    INPUT_BUILD_ARGS: 'A=1\n\nB=two words\n',
    INPUT_LABELS: 'org.opencontainers.image.title=App\n',
    INPUT_SBOM: 'false',
    INPUT_PROVENANCE: 'false',
    INPUT_SCANNERS: 'vuln,secret',
    INPUT_REPORT_SEVERITY: 'LOW',
    INPUT_REPORT_UNFIXED: 'false',
    INPUT_FAIL_SEVERITY: 'HIGH',
    INPUT_FAIL_UNFIXED: 'true',
  });
  assert.equal(status, 0);
  const dir = dirname(read('output').split('=')[1]);
  assert.match(
    log[1],
    /--platform linux\/arm\/v7 --sbom=false --provenance=false --label org\.opencontainers\.image\.source=\S+ --file app\/Dockerfile --label org\.opencontainers\.image\.title=App --build-arg A=1 --build-arg B=two words --output/,
  );
  assert.deepEqual(log.slice(3), [
    `skopeo --override-arch arm --override-variant v7 copy oci-archive:${dir}/image.tar oci:${dir}/arm-v7`,
    `trivy image --input ${dir}/arm-v7 --scanners vuln,secret --severity LOW --ignore-unfixed`,
    `trivy image --input ${dir}/arm-v7 --scanners vuln,secret --severity HIGH --exit-code 42`,
  ]);
});

test('only reports with fail_severity none', () => {
  const { status, log } = run({ INPUT_FAIL_SEVERITY: 'none' });
  assert.equal(status, 0);
  assert(!log.some((line) => line.includes('--exit-code')));
});

for (const env of [
  { INPUT_PLATFORMS: 'windows/amd64' },
  { INPUT_PLATFORMS: 'linux/amd64, linux/arm64' },
  { INPUT_REPORT_UNFIXED: '' },
  { INPUT_FAIL_UNFIXED: 'yes' },
]) {
  test(`rejects ${JSON.stringify(env)} before the build`, () => {
    const { status, log } = run(env);
    assert.equal(status, 1);
    assert.deepEqual(log, ['']);
  });
}

for (const code of [1, 42]) {
  test(`withholds the archive on Trivy exit ${code} and only continues for findings`, () => {
    const { status, log, read } = run({ FAIL: '--exit-code', CODE: String(code) });
    assert.equal(status, 1);
    assert.equal(read('output'), null);
    assert.equal(
      log.some((line) => line.includes('override-arch arm64')),
      code === 42,
    );
  });
}
