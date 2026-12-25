const ownerMentionsClaude = (item, text) => item.author_association === 'OWNER' && /@claude/i.test(text);

// True for a PR by the repository owner, or for @claude written by the owner.
// changedFiles is a function, because only a PR needs that request.
export function shouldRun({ eventName, event, actor, owner, repository, workflowPath, changedFiles }) {
  switch (eventName) {
    case 'pull_request': {
      const { user, head } = event.pull_request;
      return (
        actor !== 'renovate[bot]' &&
        user.login === owner &&
        head.repo?.full_name === repository &&
        // Claude refuses a changed calling workflow, so skip a PR with only that file.
        changedFiles().some((file) => file !== workflowPath)
      );
    }
    case 'pull_request_review_comment':
      return ownerMentionsClaude(event.comment, event.comment.body);
    case 'pull_request_review':
      return ownerMentionsClaude(event.review, event.review.body);
    case 'issues':
      return ownerMentionsClaude(event.issue, `${event.issue.title} ${event.issue.body}`);
    default:
      return false;
  }
}
