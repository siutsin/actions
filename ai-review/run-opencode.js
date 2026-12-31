import { execFileSync } from 'node:child_process';
import { runReview } from './opencode.js';

const exec = (file, args, options = {}) =>
  execFileSync(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });

try {
  runReview({ env: process.env, platform: process.platform, arch: process.arch, exec });
} catch (error) {
  console.error(`::error::OpenCode review failed: ${error.message}`);
  process.exit(1);
}
