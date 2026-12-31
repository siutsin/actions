# ai-review

Gates a PR on the review verdict for its current head commit. The check is always named `ai-review`, so branch protection can require it once and never change when the enabled providers change.

By default the enabled set is `codex` only. Codex mode runs no AI and needs no token. The [ChatGPT Codex Connector](https://learn.chatgpt.com/docs/code-review) reviews the PR on GitHub. This action polls GitHub with the job token until the Connector verdict for the exact head commit appears, then passes or fails.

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

## Prerequisites

### Shared: the providers set

The `providers` input enables a set of providers, as a comma-separated list. Enabled values are `codex`, `claude`, or both. Unset means `codex` only. `none` disables all providers, and the check passes with a notice.

With more than one provider, the check waits until every enabled provider has finished within the timeout rules. It then sets the single `ai-review` check once, on the combined result: pass only if every enabled provider is clean or resolved for the head commit. Any provider with unresolved findings or an error fails the check. A provider that times out fails the check when `fail_on_timeout` is `true` (the default). With `fail_on_timeout: false`, a timeout alone passes with a warning, and findings and errors still fail. A provider that fails never stops the others from running, and no provider step fails the job early.

Results for an older commit never count. A fix push invalidates the previous verdict of every provider.

To add a future provider, register it in `PROVIDERS` in `ai-review/providers.js` with a `skipReason` and a `round` that returns the one normalised result shape (`{ provider, state, findings, detail }`), and add its name to `parseProviders`. Aggregation and the check phase need no change. A provider that needs its own step, like Claude, also adds that step to `action.yaml`, gated on the gate outputs.

### Codex prerequisites

Codex mode runs no AI in the job and needs no API key or token secret. The job token only polls GitHub.

1. Open [chatgpt.com/settings/code-review](https://chatgpt.com/settings/code-review).
2. Connect the `chatgpt-codex-connector` GitHub App for the repository.
3. Turn on **Automatic review** under **Review code** / **Personal preferences**.
4. Set the **Review trigger** to **On every push**.
5. Scope the Connector to all PRs of the repository.

This is a one-time manual step per repository. It needs no secret in GitHub.

The job permissions for Codex mode are `contents: read` and `pull-requests: read`, as in the usage example. The job token reads the PR comments and review threads. Nothing else is needed.

Add `ai-review` to the required checks in branch protection. The check name comes from the caller job name in the usage example.

Timeout behaviour fails closed by default. Codex mode waits `wait_minutes` (default 15) for a verdict for the current head. With no verdict it fails, unless `fail_on_timeout` is `false`. If only verdicts for older commits exist, the error says so. A repository without the Connector therefore fails this check at the timeout. That is on purpose: a required check must not pass when the reviewer never ran.

### Claude prerequisites

Claude runs only on explicit opt-in. It runs only when `providers` includes `claude`. The default, `codex`, never runs Claude and never spends its token.

1. Install the [Claude GitHub App](https://github.com/apps/claude).
2. Store the OAuth token as the secret `CLAUDE_CODE_OAUTH_TOKEN` in the environment `automation`, as in [`claude-review`](../claude-review). Pass it with the `claude_code_oauth_token` input. A missing token is an error for the Claude provider and fails the combined check at the end. It never stops the other providers.
3. Give the job the environment `automation` and these permissions: `contents: read`, `pull-requests: write` and `id-token: write`.

```yaml
    environment: automation
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    steps:
      - uses: siutsin/actions/ai-review@<commit sha> # ai-review/v1.0.0
        with:
          providers: claude
          claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

Claude mode uses the defaults of `claude-review` for the summary, inline comments and skipped files. There are no inputs for them.

The exact limits of the Claude findings signal, as implemented:

- The prompt makes Claude start every inline comment with `[ai-review-claude]` and its summary with `[ai-review-claude-summary]`. Visible text is the marker because the inline comment tool strips HTML comments.
- A thread counts as a Claude finding only when its first comment is by `claude[bot]` (the author under the default Claude App token; `github-actions[bot]` is also accepted), carries the inline marker, belongs to the head commit, was created at or after this run started, and is still unresolved.
- The marked summary, from the same authors inside the run window, ends the Claude wait. Without it, Claude stays pending until the deadline and ends as a timeout. If the Claude step itself fails, Claude ends as an error at once instead of waiting for a summary that cannot arrive.
- Findings that Claude puts only in summary text, without a marked inline thread, do not fail the check. Unmarked inline comments do not count, even from those authors. Resolved threads do not count. Threads from before this run do not count, even for the same head commit.

## Inputs

| Input                     | Default                   | Description                                                                                                            |
|---------------------------|---------------------------|------------------------------------------------------------------------------------------------------------------------|
| `providers`               | `codex`                   | Providers to enable, as a comma-separated set: `codex`, `claude`, or both. `none` disables all. Unset means `codex`    |
| `claude_code_oauth_token` | Empty                     | Claude Code OAuth token. Required when `claude` is enabled. Missing is a provider error and fails the check at the end |
| `codex_bot_login`         | `chatgpt-codex-connector` | Connector bot author to match. The suffix `[bot]` and the case do not matter                                           |
| `wait_minutes`            | `15`                      | Minutes to wait for every enabled provider to finish                                                                   |
| `fail_on_timeout`         | `true`                    | Set to `false` to pass with a warning when a provider has not finished within `wait_minutes`                           |
| `review_drafts`           | `false`                   | Whether to review draft PRs                                                                                            |
| `allowed_roles`           | `OWNER`                   | Whose PRs Claude accepts: a comma-separated list of `OWNER`, `MEMBER` and `COLLABORATOR`                               |
| `allowed_bots`            | None                      | Comma-separated list of bots that Claude accepts, such as `renovate`                                                   |
| `model`                   | `claude-sonnet-5-6`       | Claude model. Only when `claude` is enabled                                                                            |
| `effort`                  | `high`                    | Effort level. Empty uses the default of the model. Only when `claude` is enabled                                       |
| `max_turns`               | `30`                      | Most turns per run. Empty sets no limit. Only when `claude` is enabled                                                 |
| `instructions`            | None                      | Extra review instructions for Claude. Only when `claude` is enabled                                                    |

The poll interval is 30 seconds. Set the job env var `AI_REVIEW_POLL_SECONDS` to change it.

## How providers pass and fail

Each round reads all PR comments (REST, paginated) and all review threads (GraphQL, paginated). Only verdicts and threads bound to the current head commit count. A verdict for an older commit never counts, because a fix push invalidates it.

- Clean verdict for the head and no unresolved Connector threads for the head: pass.
- Findings verdict for the head with unresolved threads: fail at once. Each unresolved thread becomes an error annotation with its file and line. Fix and push, or resolve the threads in the UI and re-run the check. A re-run passes only when at least one thread for the head exists and none is unresolved. A findings verdict with no thread for the head yet keeps polling, because "none found" and "all resolved" must not look the same.
- No verdict for the head yet: keep polling until `wait_minutes` elapses. Then fail, or pass with a warning when `fail_on_timeout` is `false`. If only verdicts for older commits exist, the error says so. Open threads at the deadline end as a timeout result that keeps its findings. When the timeout fails the check, the findings get the same annotations as a findings verdict. One failed API call does not end the wait; the round is retried until the deadline. If the last read before the deadline failed, the provider ends as an error and fails the check, whatever `fail_on_timeout` says. `fail_on_timeout: false` covers only a successful read with no verdict and no findings. A timeout that carries findings fails whatever `fail_on_timeout` says. A timeout that passes prints a warning with its detail.

Claude attribution: Claude posts as `claude[bot]` under the default App token, so the prompt makes Claude mark every inline comment with `[ai-review-claude]` and its summary with `[ai-review-claude-summary]`. A Claude finding counts only when the thread has the inline marker, belongs to the head commit, and was created inside this run. The marked summary ends the Claude wait. Findings that Claude puts only in a summary, without a marked inline thread, do not fail the check.

Repolling is billed as runner minutes while the job waits. A review takes about 3 to 5 minutes. The default wait of 15 minutes caps the cost per push.

## When it skips a PR

The check passes and a notice gives the reason if:

- `providers` is `none`.
- The event is not `pull_request`. The required check name only exists on `pull_request` runs.
- The PR comes from a fork, or is a draft and `review_drafts` is not `true`.

Codex skips nothing else. Every other PR must get a verdict, or the check fails at the timeout. A skipped provider does not fail a combined check.

Claude also skips if:

- A bot that is not in `allowed_bots` started the run, for example with a push.
- The PR author does not have an allowed role and is not an allowed bot.
- The PR changes the workflow that calls this action.

A missing `claude_code_oauth_token` is an error for the Claude provider. It fails the combined check at the end and never stops the other providers.
