import { botName } from '../lib/review-gate.js';

// The Connector puts its verdict in a comment as
// <!-- codex-review-state:v1 {"code_review":{"commit_sha":"..."},...} -->
// The JSON has nested objects, so the match runs to the closing marker.
export function parseState(body) {
  const match = /codex-review-state:v1\s*(\{.*\})\s*-->/.exec(body);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

// The last verdict for headSha in the bot's comments, or null. Comments are
// { user, body }.
export function verdictFor(comments, botLogin, headSha) {
  let verdict = null;
  for (const comment of comments) {
    if (comment.user?.type !== 'Bot' || botName(comment.user.login) !== botLogin) continue;
    const state = parseState(comment.body);
    if (!state) continue;
    // The verdict fields live inside code_review, next to status. Only a
    // completed review counts. A failed review never is a verdict.
    const review = state.code_review;
    if (
      review?.commit_sha === headSha &&
      review?.status === 'completed' &&
      typeof review.has_unresolved_findings === 'boolean'
    )
      verdict = { hasUnresolvedFindings: review.has_unresolved_findings };
  }
  return verdict;
}

const LIMIT_TEXT = [
  'You have reached your Codex usage limits for code reviews.',
  'Codex usage limits have been reached for code reviews.',
  'the paying account has exhausted its Codex allowance',
];

// Limit comments have no SHA and can predate this action. Bind one to a failed
// code_review for this head by the summary's update time, never by a bare 429
// or by the run window. The real Connector examples are two to three seconds
// apart; one minute leaves margin without joining unrelated reviews.
export function quotaFailure(comments, botLogin, headSha) {
  const botComments = comments.filter(
    (comment) => comment.user?.type === 'Bot' && botName(comment.user.login) === botLogin,
  );
  const limits = botComments.filter((comment) => LIMIT_TEXT.some((text) => comment.body.includes(text)));
  return botComments.some((comment) => {
    const review = parseState(comment.body)?.code_review;
    if (review?.commit_sha !== headSha || review.status !== 'failed') return false;
    const failedAt = Date.parse(comment.updatedAt || comment.createdAt);
    return limits.some((limit) => Math.abs(Date.parse(limit.createdAt) - failedAt) <= 60_000);
  });
}

// Every thread of the bot that belongs to a review of headSha, resolved or
// not. originalCommit stays fixed when GitHub moves commit to a newer head.
// Each thread is a GraphQL reviewThreads node. Returns { path, line, isResolved }.
export function boundThreads(threads, botLogin, headSha) {
  const bound = [];
  for (const thread of threads) {
    const first = thread.comments.nodes[0];
    if (first?.author?.__typename !== 'Bot') continue;
    if (botName(first.author.login) !== botLogin) continue;
    if (first.originalCommit?.oid !== headSha) continue;
    bound.push({ path: first.path, line: first.line, isResolved: thread.isResolved });
  }
  return bound;
}

// 'pass', 'fail', or 'wait' for more rounds. A pass needs no unresolved
// threads, so a findings verdict passes once the author resolves them.
export function decide(verdict, threads) {
  if (!verdict) return 'wait';
  if (verdict.hasUnresolvedFindings && threads.length) return 'fail';
  if (threads.length) return 'wait';
  return 'pass';
}
