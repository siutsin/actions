import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isQuotaFailure as museQuota, runReview as runMuseReview } from './muse.js';
import { isQuotaFailure as opencodeQuota, runReview } from './opencode.js';

const config = (env) =>
  env.AI_REVIEW_PROVIDER === 'muse'
    ? { label: 'Muse', quota: museQuota, review: runMuseReview }
    : { label: 'OpenCode', quota: opencodeQuota, review: runReview };

export function main({ env = process.env, platform = process.platform, arch = process.arch, target, cwd } = {}) {
  const exec = (file, args, options = {}) =>
    execFileSync(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  const { quota, review } = config(env);
  try {
    review({ env, platform, arch, exec, target, cwd });
  } catch (error) {
    // execFileSync throws with the JSONL on stdout. Preserve the structured
    // signal for the check phase instead of reducing it to a generic exit 1.
    if (env.GITHUB_OUTPUT && quota(error.stdout)) appendFileSync(env.GITHUB_OUTPUT, 'quota=true\n');
    throw error;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`::error::${config(process.env).label} review failed: ${error.message}`);
    process.exit(1);
  }
}
