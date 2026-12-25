import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

// Downloads a file of a GitHub release into the temp folder of the runner.
// It throws if the file was not built by that repository for that version.
export function downloadRelease(repo, version, file, env = process.env) {
  const dir = process.env.RUNNER_TEMP;
  const path = join(dir, file);
  const gh = (...args) => execFileSync('gh', [...args, '--repo', repo], { env, stdio: 'inherit' });
  gh('release', 'download', `v${version}`, '--pattern', file, '--dir', dir, '--clobber');
  gh('attestation', 'verify', path, '--source-ref', `refs/tags/v${version}`);
  return path;
}
