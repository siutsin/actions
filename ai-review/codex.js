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

// The last verdict for headSha in the bot's comments, and how many verdicts
// exist for other commits. Comments are { user, body }.
export function verdictFor(comments, botLogin, headSha) {
  let verdict = null;
  let older = 0;
  for (const comment of comments) {
    if (botName(comment.user.login) !== botLogin) continue;
    const state = parseState(comment.body);
    if (!state) continue;
    const sha = state.code_review?.commit_sha;
    if (sha === headSha && typeof state.has_unresolved_findings === 'boolean')
      verdict = { hasUnresolvedFindings: state.has_unresolved_findings };
    else if (sha && sha !== headSha) older++;
  }
  return { verdict, older };
}

// Every thread of the bot that belongs to a review of headSha, resolved or
// not. originalCommit stays fixed when GitHub moves commit to a newer head.
// Each thread is a GraphQL reviewThreads node. Returns { path, line, isResolved }.
export function boundThreads(threads, botLogin, headSha) {
  const bound = [];
  for (const thread of threads) {
    const first = thread.comments.nodes[0];
    if (!first?.author || botName(first.author.login) !== botLogin) continue;
    if (first.originalCommit?.oid !== headSha) continue;
    bound.push({ path: first.path, line: first.line, isResolved: thread.isResolved });
  }
  return bound;
}

// The unresolved threads of the bot that belong to a review of headSha.
export function boundUnresolved(threads, botLogin, headSha) {
  return boundThreads(threads, botLogin, headSha)
    .filter((thread) => !thread.isResolved)
    .map(({ path, line }) => ({ path, line }));
}

// 'pass', 'fail', or 'wait' for more rounds. A pass needs no unresolved
// threads, so a findings verdict passes once the author resolves them.
export function decide(verdict, threads) {
  if (!verdict) return 'wait';
  if (verdict.hasUnresolvedFindings && threads.length) return 'fail';
  if (threads.length) return 'wait';
  return 'pass';
}
