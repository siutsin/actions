const ownerMentionsClaude = ({ author_association, title, body }) =>
  author_association === 'OWNER' && /@claude/i.test(`${title} ${body}`);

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
      return ownerMentionsClaude(event.comment);
    case 'pull_request_review':
      return ownerMentionsClaude(event.review);
    case 'issues':
      return ownerMentionsClaude(event.issue);
    default:
      return false;
  }
}
