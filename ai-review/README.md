# ai-review

Gates a PR on the review verdict for its current head commit. The check is always named `ai-review`, so branch protection can require it once and never change when the provider changes.

By default (`provider: codex`) the action runs no AI and needs no token. The [ChatGPT Codex Connector](https://learn.chatgpt.com/docs/code-review) reviews the PR on GitHub. This action polls GitHub with the job token until the Connector verdict for the exact head commit appears, then passes or fails.

## Usage

```yaml
name: AI Review

on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]

permissions: {}

jobs:
  ai-review:
    name: ai-review
    runs-on: ubuntu-latest
    timeout-minutes: 20
    permissions:
      contents: read
      pull-requests: read
    concurrency:
      group: ai-review-${{ github.event.pull_request.number }}
      cancel-in-progress: true
    steps:
      - uses: siutsin/actions/ai-review@<commit sha> # ai-review/v1.0.0
```

Do not add a `paths` filter or a `types` filter that misses `opened`, `synchronize`, `reopened` or `ready_for_review`. Without `ready_for_review`, the green check of a draft stays valid when the PR is marked ready. A workflow that does not start blocks the PR, because the required check `ai-review` never reports. Add `ai-review` to the required checks in branch protection.

### Connect the Connector

This is a one-time manual step per repository. It needs no token in GitHub.

1. Open [chatgpt.com/settings/code-review](https://chatgpt.com/settings/code-review).
2. Connect the repository.
3. Turn on **Automatic review** under **Review code** / **Personal preferences**.
4. Set the **Review trigger** to **On every push**.
5. Scope the Connector to all PRs of the repository.

A repository without the Connector fails this check at the timeout. That is on purpose: a required check must not pass when the reviewer never ran.

### Claude mode

Set `provider: claude` to run Claude instead of waiting for the Connector. The check then passes when Claude completes. It does not fail on findings, because Claude comments are not bound to this run. Use the extra permissions and the secret, in the environment `automation` as in [`claude-review`](../claude-review):

```yaml
    environment: automation
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    steps:
      - uses: siutsin/actions/ai-review@<commit sha> # ai-review/v1.0.0
        with:
          provider: claude
          claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

### Provider none

With `provider: none` the check passes with a notice. Use it to keep the required check name stable while reviews are off.

## Inputs

| Input                     | Default                       | Description                                                                                                                       |
|---------------------------|-------------------------------|-----------------------------------------------------------------------------------------------------------------------------------|
| `provider`                | `codex`                       | `codex`, `claude` or `none`. The default lives here. A repository overrides it with this input in its workflow                    |
| `claude_code_oauth_token` | Empty                         | Claude Code OAuth token. Required only for `provider: claude`. The gate fails with a clear error if it is missing                 |
| `codex_bot_login`         | `chatgpt-codex-connector`     | Connector bot author to match. The suffix `[bot]` and the case do not matter                                                      |
| `wait_minutes`            | `15`                          | Minutes Codex mode polls for the verdict for the current head commit                                                              |
| `fail_on_timeout`         | `true`                        | Set to `false` to pass with a warning when no verdict arrives within `wait_minutes`                                               |
| `review_drafts`           | `false`                       | Whether to review draft PRs                                                                                                       |
| `allowed_roles`           | `OWNER`                       | Whose PRs Claude accepts in Claude mode: a comma-separated list of `OWNER`, `MEMBER` and `COLLABORATOR`                           |
| `allowed_bots`            | None                          | Comma-separated list of bots that Claude accepts in Claude mode, such as `renovate`                                               |
| `model`                   | `claude-sonnet-5-6`           | Claude model. Only for `provider: claude`                                                                                         |
| `effort`                  | `high`                        | Effort level. Empty uses the default of the model. Only for `provider: claude`                                                    |
| `max_turns`               | `30`                          | Most turns per run. Empty sets no limit. Only for `provider: claude`                                                              |
| `skip_files`              | `lock files, generated files` | Files that Claude does not review. Only for `provider: claude`                                                                    |
| `skip_if_changed`         | None                          | Skip a PR that changes one of these files: a comma-separated list of names, for any folder, or paths. Only for `provider: claude` |
| `inline_comments`         | `true`                        | Whether Claude posts each issue as an inline comment. Only for `provider: claude`                                                 |
| `summary`                 | `always`                      | When Claude posts a summary: `always`, `issues` or `never`. Only for `provider: claude`                                           |
| `instructions`            | None                          | Extra review instructions for Claude. Only for `provider: claude`                                                                 |

The poll interval is 30 seconds. Set the job env var `AI_REVIEW_POLL_SECONDS` to change it.

## How Codex mode passes and fails

Each round reads all PR comments (REST, paginated) and all review threads (GraphQL, paginated). Only verdicts and threads bound to the current head commit count. A verdict for an older commit never counts, because a fix push invalidates it.

- Clean verdict for the head and no unresolved Connector threads for the head: pass.
- Findings verdict for the head with unresolved threads: fail at once. Each unresolved thread becomes an error annotation with its file and line. Fix and push, or resolve the threads in the UI and re-run the check. A re-run with no unresolved threads passes.
- No verdict for the head yet: keep polling until `wait_minutes` elapses. Then fail, or pass with a warning when `fail_on_timeout` is `false`. If only verdicts for older commits exist, the error says so. Open threads at the deadline fail with the same annotations as a findings verdict, even when `fail_on_timeout` is `false`. One failed API call does not end the wait; the round is retried until the deadline.

Repolling is billed as runner minutes while the job waits. A review takes about 3 to 5 minutes. The default wait of 15 minutes caps the cost per push.

## When it skips a PR

The check passes and a notice gives the reason if:

- `provider` is `none`.
- The event is not `pull_request`. The required check name only exists on `pull_request` runs.
- The PR comes from a fork, or is a draft and `review_drafts` is not `true`.

Codex mode skips nothing else. Every other PR must get a verdict, or the check fails at the timeout.

Claude mode also skips if:

- A bot that is not in `allowed_bots` started the run, for example with a push.
- The PR author does not have an allowed role and is not an allowed bot.
- The PR changes the workflow that calls this action, or a file in `skip_if_changed`. A renamed file counts with both names.

In Claude mode, a missing `claude_code_oauth_token` fails the check instead of skipping.
