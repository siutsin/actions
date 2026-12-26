# claude-review

Reviews PRs with Claude, and answers `@claude` in reviews, review comments and new issues.

## Usage

```yaml
name: Claude Code

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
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
    # Only a PR run gets the name of the required check. A comment cannot replace its result.
    name: ${{ github.event_name == 'pull_request' && 'claude-review' || 'claude-reply' }}
    runs-on: ubuntu-latest
    timeout-minutes: 15
    environment: automation
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    steps:
      - uses: siutsin/actions/claude-review@<commit sha> # claude-review/v1.2.1
        with:
          claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

It needs the [Claude GitHub App](https://github.com/apps/claude) and the secret `CLAUDE_CODE_OAUTH_TOKEN`. In this example, the secret is in the environment `automation`. Run this action in its own job, because it uses the Node.js version of the job. The runner needs Node.js and `gh`, which GitHub-hosted runners have.

For PR reviews only, remove the other events.

## Inputs

| Input                     | Default                       | Description                                                                                                     |
|---------------------------|-------------------------------|-----------------------------------------------------------------------------------------------------------------|
| `claude_code_oauth_token` | Required                      | Claude Code OAuth token                                                                                         |
| `allowed_roles`           | `OWNER`                       | Whose PRs and `@claude` comments Claude accepts: a comma-separated list of `OWNER`, `MEMBER` and `COLLABORATOR` |
| `allowed_bots`            | None                          | Comma-separated list of bots that Claude accepts, such as `renovate`                                            |
| `model`                   | `claude-sonnet-5-6`           | Claude model                                                                                                    |
| `effort`                  | `high`                        | Effort level. Empty uses the default of the model                                                               |
| `max_turns`               | `30`                          | Most turns per run. Empty sets no limit, so only the timeout of the job applies                                 |
| `review_drafts`           | `false`                       | Whether to review draft PRs                                                                                     |
| `skip_files`              | `lock files, generated files` | Files that Claude does not review                                                                               |
| `skip_if_changed`         | None                          | Skip a PR that changes one of these files: a comma-separated list of names, for any folder, or paths            |
| `inline_comments`         | `true`                        | Whether to post each issue as an inline comment. With `false`, the summary has all issues                       |
| `summary`                 | `always`                      | When to post a summary: `always`, `issues` (only if there are issues) or `never`                                |
| `instructions`            | None                          | Extra review instructions for this repository                                                                   |

In a repository of an organisation, nobody has the role `OWNER`. Use `MEMBER` there.

```yaml
        with:
          claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
          allowed_roles: OWNER, COLLABORATOR
          allowed_bots: renovate
          instructions: |
            - Check Kubernetes YAML and RBAC.
            - Skip generated CRD YAML.
```

## When it skips a PR

The check passes and a notice gives the reason if:

- The author does not have an allowed role and is not an allowed bot.
- A bot that is not allowed started the run, for example with a push.
- The PR comes from a fork, or is a draft and `review_drafts` is not `true`.
- The PR changes the workflow that calls this action. Claude refuses to run until that workflow is on the default branch.
- The PR changes a file in `skip_if_changed`. A renamed file counts with both names.

To skip more, add an `if:` to the step and not to the job. To make the check required, use the name `claude-review` and do not add a `paths` filter, because a workflow that does not start blocks the PR.
