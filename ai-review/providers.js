import { isAllowedBotUser, pullRequestSkipReason } from '../lib/review-gate.js';
import { attributedFindings, summarySeen } from './claude.js';
import { boundThreads, decide, verdictFor } from './codex.js';

// The one result shape every provider returns. state is one of clean,
// findings, pending, timeout, error or skipped. findings are { path, line }.
export const makeResult = (provider, state, findings = [], detail = '') => ({ provider, state, findings, detail });

// The caller enables a set of providers. Unset means codex. none disables all.
export function parseProviders(text) {
  const list = [...new Set((text || '').split(/[\s,]+/).filter(Boolean))];
  if (!list.length) return ['codex'];
  for (const name of list) {
    if (!['codex', 'claude', 'none'].includes(name)) {
      throw new Error(
        `providers must be a comma-separated list of codex, claude or none, but it includes ${JSON.stringify(name)}`,
      );
    }
  }
  if (list.includes('none')) {
    if (list.length > 1) throw new Error('providers cannot combine none with codex or claude');
    return [];
  }
  return list;
}

// The single check passes only when no provider has findings or an error.
// A timeout fails when failOnTimeout is set, or when it carries findings.
export function aggregate(results, failOnTimeout) {
  const failed = results.filter(
    (result) =>
      result.state === 'findings' ||
      result.state === 'error' ||
      (result.state === 'timeout' && (failOnTimeout || result.findings.length > 0)),
  );
  return { passed: failed.length === 0, failed };
}

// The Connector login is a known constant. REST shows it with a [bot]
// suffix, GraphQL without. Both normalise here. No caller knob: a wrong
// guess fails closed at the timeout, never silently passes.
const CODEX_BOT_LOGIN = 'chatgpt-codex-connector';

const codex = {
  requiresToken: false,
  // Codex mode skips only bot authors, forks and drafts. Every other PR must get a verdict.
  skipReason({ pr, repository, reviewDrafts }) {
    if (pr.user.type === 'Bot') return 'the PR author is a bot';
    if (pr.head.repo?.full_name !== repository) return 'the PR comes from a fork';
    if (pr.draft && !reviewDrafts) return 'the PR is a draft';
    return null;
  },
  round({ comments, threads }, { headSha }) {
    const verdict = verdictFor(comments, CODEX_BOT_LOGIN, headSha);
    const bound = boundThreads(threads, CODEX_BOT_LOGIN, headSha);
    const findings = bound.filter((thread) => !thread.isResolved).map(({ path, line }) => ({ path, line }));
    const decision = decide(verdict, findings);
    // A findings verdict with no thread for this head yet is not resolved
    // evidence. Keep waiting. It ends as a timeout at the deadline.
    const unreachable = verdict?.hasUnresolvedFindings && !bound.length;
    const state = unreachable
      ? 'pending'
      : decision === 'pass'
        ? 'clean'
        : decision === 'fail'
          ? 'findings'
          : 'pending';
    // While pending, detail says why there is no verdict yet. The check
    // phase builds its timeout message from it.
    let detail = '';
    if (state === 'pending') {
      if (unreachable) detail = 'findings-no-threads';
      else if (verdict && findings.length) detail = 'open-threads';
    }
    return makeResult('codex', state, findings, detail);
  },
};

const claude = {
  requiresToken: true,
  // The full gate protects the Claude token and its cost.
  skipReason({ sender, allowedBots, pr, ...prContext }) {
    if (pr.user.type === 'Bot') return 'the PR author is a bot';
    return sender.type === 'Bot' && !isAllowedBotUser(sender, allowedBots)
      ? `the bot ${sender.login} started this run`
      : pullRequestSkipReason({ pr, ...prContext });
  },
  // Pending until the marked summary arrives inside the run window. The marked
  // unresolved threads for this head, from any run, are the findings.
  round({ comments, threads }, { headSha, windowStart }) {
    const findings = attributedFindings(threads, headSha);
    if (!summarySeen(comments, windowStart)) return makeResult('claude', 'pending', findings);
    return makeResult('claude', findings.length ? 'findings' : 'clean', findings);
  },
};

// Register a provider here. Adding one needs no change to aggregation.
export const PROVIDERS = { codex, claude };
