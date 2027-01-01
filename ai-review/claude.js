import { botName } from '../lib/review-gate.js';

// The shipped step passes no github_token, so claude-code-action posts as
// claude[bot]. Either way a thread alone does not prove this run found it. The
// prompt makes Claude mark every inline comment and its summary with
// visible text. An HTML comment marker would not work: the inline comment
// tool strips HTML comments before posting. Thread attribution needs the
// marker and this head. The run window gates only the summary.
// The author must be a bot. A human account named claude is a different
// account from claude[bot], and its comments must never count.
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
    if (first.author.__typename !== 'Bot') continue;
    if (botName(first.author.login) !== 'claude') continue;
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
      comment.user?.type === 'Bot' &&
      botName(comment.user.login) === 'claude' &&
      comment.body.includes(SUMMARY_MARKER) &&
      comment.createdAt >= windowStart,
  );
}

// claude-code-action writes every SDK message, including on failure. A 429 or
// rate_limit assistant error alone is transient; only the rejected event is a
// quota signal, and the caller also requires a failed step.
export function quotaInExecution(text) {
  let messages;
  try {
    messages = JSON.parse(text);
  } catch {
    return false;
  }
  return (
    Array.isArray(messages) &&
    messages.some((message) => message.type === 'rate_limit_event' && message.rate_limit_info?.status === 'rejected')
  );
}
