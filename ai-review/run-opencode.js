import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runReview } from './opencode.js';

export function main({ env = process.env, platform = process.platform, arch = process.arch, target } = {}) {
  const exec = (file, args, options = {}) =>
    execFileSync(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  runReview({ env, platform, arch, exec, target });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`::error::OpenCode review failed: ${error.message}`);
    process.exit(1);
  }
}
