import { botName } from '../lib/review-gate.js';

// Claude posts as github-actions[bot], so a thread alone does not prove this
// run found it. The prompt makes Claude mark every inline comment and its
// summary. Attribution needs the marker, this head, and the run window.
export const INLINE_MARKER = '<!-- ai-review-claude -->';
export const SUMMARY_MARKER = '<!-- ai-review-claude-summary -->';

// GraphQL review thread nodes whose first comment is a marked Claude finding
// for headSha, created at or after windowStart (an ISO timestamp).
export function attributedFindings(threads, headSha, windowStart) {
  const findings = [];
  for (const thread of threads) {
    const first = thread.comments.nodes[0];
    if (!first?.author || thread.isResolved) continue;
    if (botName(first.author.login) !== 'github-actions') continue;
    if (!first.body.includes(INLINE_MARKER)) continue;
    if (first.originalCommit?.oid !== headSha) continue;
    if (first.createdAt < windowStart) continue;
    findings.push({ path: first.path, line: first.line });
  }
  return findings;
}

// True when a marked Claude summary comment exists at or after windowStart.
// REST issue comments as { user, body, createdAt }.
export function summarySeen(comments, windowStart) {
  return comments.some(
    (comment) =>
      comment.user &&
      botName(comment.user.login) === 'github-actions' &&
      comment.body.includes(SUMMARY_MARKER) &&
      comment.createdAt >= windowStart,
  );
}
