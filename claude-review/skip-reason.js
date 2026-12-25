const ROLES = ['OWNER', 'MEMBER', 'COLLABORATOR'];

// Turns "OWNER, MEMBER" into ['OWNER', 'MEMBER'].
export function parseRoles(text) {
  const roles = text.split(',').map((role) => role.trim());
  if (!roles.every((role) => ROLES.includes(role))) {
    throw new Error(`allowed_roles must be a comma list of ${ROLES.join(', ')}, but it is "${text}"`);
  }
  return roles;
}

// GitHub shows an app as "name[bot]". The suffix and the case do not matter here.
const botName = (login) => login.trim().toLowerCase().replace(/\[bot\]$/, '');

export const parseBots = (text) => text.split(',').map(botName).filter(Boolean);

// Returns why Claude must not run, or null if it must run.
// changedFiles is a function, because only a PR needs that request.
export function skipReason({ eventName, event, repository, workflowPath, allowedRoles, allowedBots, changedFiles }) {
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
      if (pr.draft) return 'the PR is a draft';
      // Claude refuses to run if the calling workflow differs from the default branch.
      if (changedFiles().includes(workflowPath)) return `the PR changes ${workflowPath}`;
      return null;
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
