import { basename } from 'node:path/posix';

// What Claude is told about its comments, for each value of summary, with and without inline comments.
const REPORTS = {
  always: {
    true: 'Post each issue with the tool `mcp__github_inline_comment__create_inline_comment`, with `confirmed: true`. Then post one summary with `gh pr comment`, even if you found no issue.',
    false: 'Post all issues, with file and line, in one `gh pr comment`, even if you found no issue.',
  },
  issues: {
    true: 'Post each issue with the tool `mcp__github_inline_comment__create_inline_comment`, with `confirmed: true`. Then post one summary with `gh pr comment`. If you found no issue, post nothing.',
    false: 'Post all issues, with file and line, in one `gh pr comment`. If you found no issue, post nothing.',
  },
  never: {
    true: 'Post each issue with the tool `mcp__github_inline_comment__create_inline_comment`, with `confirmed: true`. Do not post a summary. If you found no issue, post nothing.',
  },
};

export function reporting(summary, inlineComments) {
  const report = Object.hasOwn(REPORTS, summary) && REPORTS[summary][inlineComments];
  if (!report) {
    throw new Error(
      'summary must be always, issues or never, and inline_comments true or false, but not both never and false',
    );
  }
  return report;
}

const ROLES = ['OWNER', 'MEMBER', 'COLLABORATOR'];

// GitHub passes inputs only as text, so a list is separated by commas. New lines also work.
export const parseList = (text) => text.split(/[\s,]+/).filter(Boolean);

export function parseRoles(text) {
  const roles = parseList(text);
  if (!roles.length || !roles.every((role) => ROLES.includes(role))) {
    throw new Error(
      `allowed_roles must be a comma-separated list of ${ROLES.join(', ')}, but it is ${JSON.stringify(text)}`,
    );
  }
  return roles;
}

// GitHub shows an app as "name[bot]". The suffix and the case do not matter here.
const botName = (login) => login.toLowerCase().replace(/\[bot\]$/, '');

export const parseBots = (text) => parseList(text).map(botName);

// Returns why Claude must not run, or null if it must run.
// changedFiles is a function, because only a PR needs that request.
export function skipReason({
  eventName,
  event,
  repository,
  workflowPath,
  allowedRoles,
  allowedBots,
  reviewDrafts,
  skipIfChanged,
  changedFiles,
}) {
  const isAllowedBot = ({ type, login }) => type === 'Bot' && allowedBots.includes(botName(login));
  const isAllowed = (item) => allowedRoles.includes(item.author_association) || isAllowedBot(item.user);
  const mentionReason = (item) => {
    if (!isAllowed(item)) return 'the author is not allowed';
    return /@claude/i.test(`${item.title} ${item.body}`) ? null : 'the text does not mention @claude';
  };

  const { sender } = event;
  if (sender.type === 'Bot' && !isAllowedBot(sender)) return `the bot ${sender.login} started this run`;

  switch (eventName) {
    case 'pull_request': {
      const pr = event.pull_request;
      if (!isAllowed(pr)) return 'the PR author is not allowed';
      if (pr.head.repo?.full_name !== repository) return 'the PR comes from a fork';
      if (pr.draft && !reviewDrafts) return 'the PR is a draft';
      // Claude refuses to run if the calling workflow differs from the default branch.
      const stop = [workflowPath, ...skipIfChanged];
      const changed = changedFiles().find((file) => stop.includes(file) || stop.includes(basename(file)));
      return changed ? `the PR changes ${changed}` : null;
    }
    case 'pull_request_review_comment':
      return mentionReason(event.comment);
    case 'pull_request_review':
      return mentionReason(event.review);
    case 'issues':
      return mentionReason(event.issue);
    default:
      return `the event ${eventName} is not supported`;
  }
}
