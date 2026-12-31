import { botName } from '../lib/review-gate.js';

// With no github_token passed, claude-code-action posts as claude[bot].
// github-actions[bot] is accepted too, in case a caller token is passed
// later. Either way a thread alone does not prove this run found it. The
// prompt makes Claude mark every inline comment and its summary with
// visible text. An HTML comment marker would not work: the inline comment
// tool strips HTML comments before posting. Attribution needs the marker,
// this head, and the run window.
export const INLINE_MARKER = '[ai-review-claude]';
export const SUMMARY_MARKER = '[ai-review-claude-summary]';

// GraphQL review thread nodes whose first comment is a marked Claude finding
// for headSha. The run window does not apply here: a re-run posts a new
// window, and findings from an earlier attempt on the same head must still
// count until somebody resolves them. The window gates only the summary.
export function attributedFindings(threads, headSha) {
  const findings = [];
  for (const thread of threads) {
    const first = thread.comments.nodes[0];
    if (!first?.author || thread.isResolved) continue;
    if (!['claude', 'github-actions'].includes(botName(first.author.login))) continue;
    if (!first.body.includes(INLINE_MARKER)) continue;
    if (first.originalCommit?.oid !== headSha) continue;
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
      ['claude', 'github-actions'].includes(botName(comment.user.login)) &&
      comment.body.includes(SUMMARY_MARKER) &&
      comment.createdAt >= windowStart,
  );
}
