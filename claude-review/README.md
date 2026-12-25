# claude-review

Reviews PRs by the repository owner with Claude, and answers `@claude` from the owner in reviews, review comments and new issues.

## Usage

```yaml
name: Claude Code

on:
  pull_request:
    types: [opened, synchronize, reopened]
  pull_request_review:
    types: [submitted]
  pull_request_review_comment:
    types: [created]
  issues:
    types: [opened, assigned]

permissions: {}

# A new push cancels the review of the old one. Comments never cancel a run.
concurrency:
  group: >-
    ${{ github.workflow }}-${{ github.event_name }}-${{
    github.event.comment.id || github.event.review.id ||
    github.event.pull_request.number || github.event.issue.number }}
  cancel-in-progress: true

jobs:
  claude-review:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    environment: automation
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    steps:
      - uses: siutsin/actions/claude-review@<commit sha> # v1.0.0
        with:
          claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

It needs the [Claude GitHub App](https://github.com/apps/claude) and the secret `CLAUDE_CODE_OAUTH_TOKEN`. In this example, the secret is in the environment `automation`.

The runner needs Node.js and `gh`, which GitHub-hosted runners have.

It passes without a review for a PR by another author, from a fork or by Renovate. Claude also skips a PR that changes the calling workflow, until that workflow is on the default branch.
