import { isAllowedBotUser, pullRequestSkipReason } from '../lib/review-gate.js';

export { reporting } from '../lib/review-gate.js';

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
  const mentionReason = (item) => {
    const allowed = allowedRoles.includes(item.author_association) || isAllowedBotUser(item.user, allowedBots);
    if (!allowed) return 'the author is not allowed';
    return /@claude/i.test(`${item.title} ${item.body}`) ? null : 'the text does not mention @claude';
  };

  const { sender } = event;
  if (sender.type === 'Bot' && !isAllowedBotUser(sender, allowedBots))
    return `the bot ${sender.login} started this run`;

  switch (eventName) {
    case 'pull_request':
      return pullRequestSkipReason({
        pr: event.pull_request,
        repository,
        workflowPath,
        allowedRoles,
        allowedBots,
        reviewDrafts,
        skipIfChanged,
        changedFiles,
      });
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
