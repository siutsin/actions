import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { runOnFakeRunner } from '../lib/fake-runner.js';

// An OCI layout for each architecture. The first layer has app/manager and the last one has the entry `last`.
function writeLayouts(path, binaries, last) {
  for (const [arch, content] of Object.entries(binaries)) {
    const dir = path(`layouts/${arch}`);
    mkdirSync(join(dir, 'blobs/sha256'), { recursive: true });
    const layers = [
      ['app/manager', content],
      [last, ''],
    ].map(([name, data], index) => {
      const root = join(dir, `root-${index}`);
      mkdirSync(join(root, name.endsWith('/') ? name : dirname(name)), { recursive: true });
      if (!name.endsWith('/')) writeFileSync(join(root, name), data);
      execFileSync('tar', ['-czf', join(dir, `blobs/sha256/layer-${index}`), '-C', root, name]);
      return { digest: `sha256:layer-${index}` };
    });
    writeFileSync(join(dir, 'blobs/sha256/manifest'), JSON.stringify({ layers }));
    writeFileSync(join(dir, 'index.json'), JSON.stringify({ manifests: [{ digest: 'sha256:manifest' }] }));
  }
}

function elf(machine) {
  const header = Buffer.alloc(64);
  header.write('\x7fELF', 'latin1');
  header.writeUInt16LE(machine, 18);
  return header;
}

function run(env = {}, binaries = {}, last = 'app/other') {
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
      writeLayouts(path, binaries, last);
      for (const tool of ['docker', 'skopeo', 'trivy']) {
        writeFileSync(
          path(`bin/${tool}`),
          `#!${process.execPath}
const command = ['${tool}', ...process.argv.slice(2)].join(' ');
require('node:fs').appendFileSync('${path('log')}', command + '\\n');
if (process.env.ACTIONS_RUNTIME_TOKEN) process.exit(2);
if (command.startsWith('docker buildx create')) console.log('builder');
const { cpSync, existsSync } = require('node:fs');
const layout = '${path('layouts')}/' + process.argv[3];
if ('${tool}' === 'skopeo' && existsSync(layout)) cpSync(layout, command.split(' oci:')[1], { recursive: true });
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
  { INPUT_PLATFORMS: 'linux/s390x', INPUT_VERIFY_BINARY: 'manager' },
]) {
  test(`rejects ${JSON.stringify(env)} before the build`, () => {
    const { status, log } = run(env);
    assert.equal(status, 1);
    assert.deepEqual(log, ['']);
  });
}

test('accepts a binary that is built for each platform', () => {
  const { status, read } = run({ INPUT_VERIFY_BINARY: '/app/manager' }, { amd64: elf(62), arm64: elf(183) });
  assert.equal(status, 0);
  assert.match(read('output'), /^archive=/);
});

for (const [name, file, content, message] of [
  ['a binary for another architecture', 'app/manager', elf(62), /manager is not a regular ELF file for linux\/arm64/],
  ['a file that is not a binary', 'app/manager', 'script', /manager is not a regular ELF file for linux\/arm64/],
  ['a file that is not in the image', 'missing', elf(183), /does not have the file missing/],
]) {
  test(`withholds the archive for ${name}`, () => {
    const { status, stderr, read } = run({ INPUT_VERIFY_BINARY: file }, { amd64: elf(62), arm64: content });
    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.equal(read('output'), null);
  });
}

for (const last of ['app/.wh.manager', '.wh.app', 'app/.wh..wh..opq', '.wh..wh..opq', 'app', 'app/manager/']) {
  test(`does not accept a binary that the entry ${last} hides`, () => {
    const binaries = { amd64: elf(62), arm64: elf(183) };
    const { status, stderr, read } = run({ INPUT_VERIFY_BINARY: 'app/manager' }, binaries, last);
    assert.equal(status, 1);
    assert.match(stderr, /does not have the file app\/manager/);
    assert.equal(read('output'), null);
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
