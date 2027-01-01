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
      - uses: siutsin/actions/ai-review@<commit sha> # ai-review/v1.2.0
```

Do not add a `paths` filter or a `types` filter that misses `opened`, `synchronize`, `reopened` or `ready_for_review`. Without `ready_for_review`, the green check of a draft stays valid when the PR is marked ready. A workflow that does not start blocks the PR, because the required check `ai-review` never reports. Add `ai-review` to the required checks in branch protection.

## Prerequisites

### Shared: the providers set

The `providers` input enables a set of providers, as a comma-separated list. Enabled values are `codex`, `claude`, `opencode`, `muse`, or a mix of them. Unset means `codex` only. `none` disables all providers, and the check passes with a notice.

With more than one provider, the check waits until every enabled provider has finished within the timeout rules. It then sets the single `ai-review` check once, on the combined result: pass only if every enabled provider is clean or resolved for the head commit. Any provider with unresolved findings or an error fails the check. A provider that times out fails the check when `fail_on_timeout` is `true` (the default). With `fail_on_timeout: false`, a timeout alone passes with a warning, and findings and errors still fail. A provider that fails never stops the others from running, and no provider step fails the job early.

Results for an older commit never count. A fix push invalidates the previous verdict of every provider.

To add a future provider, register it in `PROVIDERS` in `ai-review/providers.js` with a `skipReason` and a `round` that returns the one normalised result shape (`{ provider, state, findings, detail }`), and add its name to `parseProviders`. Aggregation and the check phase need no change. A provider that needs its own step, like Claude, also adds that step to `action.yaml`, gated on the gate outputs.

### Optional quota fallback

`fallback_provider` selects one backup: `codex`, `claude`, `opencode`, or `muse`. Empty is the default and preserves the original behaviour. There is no fixed primary/backup pairing. Configure the backup's key, prerequisites, and permissions as if it were enabled, even when it is not in `providers`.

Only an exhausted quota replaces a primary slot with the backup result. Findings, timeouts, authentication failures, transport errors, and other infrastructure errors never trigger it. A completed review with findings keeps that verdict. The action detects only these structured signals, never a bare HTTP 429:

- **Codex:** a Connector usage-limit comment within one minute of a `code_review.status: failed` summary for the same head. The summary's update time is used because the Connector edits one summary across reviews.
- **Claude:** a failed Claude step whose execution file contains `rate_limit_info.status: rejected`.
- **OpenCode:** a terminal JSON event with `error.type: provider.go-limit`. Ordinary `provider.rate-limit` retries do not count.
- **Muse:** a lifecycle facet with `error_kind: tier_limit`, or a terminal 402 labelled `billing_error`. `rate_limited`, 401, and 5xx do not count.

The backup runs at most once, after a primary quota failure. If it is already in `providers`, its result is reused and it does not run again. Multiple quota-failed primaries share that one result. A backup that also exhausts quota, is skipped by its own gate or missing key, did not run, or has another error fails closed with a message naming both providers, even when `fail_on_timeout` is `false`. Backup findings still fail. A backup that ran but sent no summary by the deadline stays a timeout and follows the normal `fail_on_timeout` rule. No second fallback is attempted.

The existing aggregation rule is unchanged: after those substitutions, every slot must be clean or resolved, subject to the same timeout rule. The action still sets the single `ai-review` check once. Selecting Codex as backup does not trigger the Connector; it starts polling after the quota failure, so the Codex prerequisites must already be configured. Claude uses a second Claude Code run only when selected as backup and not already enabled.

```yaml
- uses: siutsin/actions/ai-review@<commit sha> # ai-review/v1.3.0
  with:
    providers: codex
    fallback_provider: opencode
    opencode_api_key: ${{ secrets.OPENCODE_API_KEY }}
```

Primary polling finishes before backup execution and polling. A fallback can therefore add another full `wait_minutes`, in addition to the backup's own execution time. Increase the job `timeout-minutes` to cover both waits and every enabled provider step. The 20-minute usage example fits Codex without fallback only.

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

Timeout behaviour fails closed by default. Codex mode waits `wait_minutes` (default 15) for a verdict for the current head. With no verdict it fails, unless `fail_on_timeout` is `false`. A repository without the Connector therefore fails this check at the timeout. That is on purpose: a required check must not pass when the reviewer never ran.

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
      - uses: siutsin/actions/ai-review@<commit sha> # ai-review/v1.2.0
        with:
          providers: claude
          claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

Claude mode uses the defaults of `claude-review` for the summary, inline comments and skipped files. There are no inputs for them. Raise the job `timeout-minutes` when `claude` is enabled, for example to 35. The wait for the providers starts after the Claude step, so Claude time comes on top of `wait_minutes`. The 20 minutes in the usage example fits Codex mode only.

The exact limits of the Claude findings signal, as implemented:

- The prompt makes Claude start every inline comment with `[ai-review-claude]` and its summary with `[ai-review-claude-summary]`. Visible text is the marker because the inline comment tool strips HTML comments.
- A thread counts as a Claude finding only when its first comment is by `claude[bot]` (the author under the default Claude App token), carries the inline marker, belongs to the head commit, and is still unresolved. The run window does not apply to threads.
- The marked summary, from the same authors inside the run window, ends the Claude wait. Without it, Claude stays pending until the deadline and ends as a timeout. If the Claude step itself fails, Claude ends as an error at once instead of waiting for a summary that cannot arrive.
- Findings that Claude puts only in summary text, without a marked inline thread, do not fail the check. Unmarked inline comments do not count, even from those authors. Resolved threads do not count. Threads from an earlier run for the same head still count until somebody resolves them, so a re-run cannot go green with findings open.

### OpenCode prerequisites

OpenCode runs only on explicit opt-in. It runs only when `providers` includes `opencode`. The default, `codex`, never runs OpenCode and never spends its key.

1. Open the OpenCode Console and make sure that Go is active for the account.
2. Turn **Use balance** off in the Console, then copy the API key.
3. Store the key as the secret `OPENCODE_API_KEY` in the environment `automation`. Pass it with the `opencode_api_key` input. A missing key is an error for the OpenCode provider and fails the combined check at the end. It never stops the other providers.
4. Give the job the environment `automation` and these permissions: `contents: read` and `pull-requests: write`. OpenCode needs no GitHub App and no `id-token: write` permission.

```yaml
    environment: automation
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: siutsin/actions/ai-review@<commit sha> # ai-review/v1.2.0
        with:
          providers: opencode
          opencode_api_key: ${{ secrets.OPENCODE_API_KEY }}
```

The `opencode_model` input selects the model. The default is `opencode-go/kimi-k3.1-pro`. Privacy: use a model that the publisher hosts in the EU or the US, with 0-day retention and zero data retention (ZDR). The default is such a model. `opencode-go/minimax-m4` and `opencode-go/glm-5.4` are also EU/US 0-day ZDR models. Do not pick a model with longer retention, and do not pick a model that trains on your code.

Raise the job `timeout-minutes` when `opencode` is enabled, for example to 35. The OpenCode step downloads a pinned release, checks its SHA-256 checksum, and runs the review. The wait for the providers starts after the OpenCode step, so OpenCode time comes on top of `wait_minutes`. The 20 minutes in the usage example fits Codex mode only.

The exact limits of the OpenCode findings signal, as implemented:

- The runner posts with the job token, so OpenCode comments come from `github-actions[bot]`. The runner starts every inline comment with `[ai-review-opencode]` and its summary with `[ai-review-opencode-summary]`.
- A thread counts as an OpenCode finding only when its first comment is by that bot, carries the inline marker, belongs to the head commit, and is still unresolved. The run window does not apply to threads.
- The marked summary, from the same bot inside the run window, ends the OpenCode wait. Without it, OpenCode stays pending until the deadline and ends as a timeout. If the OpenCode step itself fails, OpenCode ends as an error at once instead of waiting for a summary that cannot arrive.
- A finding with an invalid `path` or `line`, or a finding whose inline post the API rejects, is listed in the summary text and fails the OpenCode step so the check fails closed. Unmarked inline comments do not count. Resolved threads do not count. Threads from an earlier run for the same head still count until somebody resolves them, so a re-run cannot go green with findings open.

### Muse prerequisites

Muse runs only on explicit opt-in as a primary or after a quota failure as the selected backup. The default `codex` provider with no fallback never runs Muse and never spends its key.

1. Create a Meta API key for CI. A self-created key is pay-per-use. Subscription billing and unattended CI terms for an onboarding key are not established by this action; confirm the account's billing and terms before use.
2. Store the key as `META_API_KEY` in the environment `automation`, then pass it with `meta_api_key`. A missing key is an error when Muse runs or is needed as backup and fails the combined check without stopping other primaries.
3. Give the job the environment `automation` and these permissions: `contents: read` and `pull-requests: write`. Muse needs no GitHub App or `id-token: write` permission.

```yaml
    environment: automation
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: siutsin/actions/ai-review@<commit sha> # ai-review/v1.3.0
        with:
          providers: muse
          meta_api_key: ${{ secrets.META_API_KEY }}
```

The `muse_model` input defaults to `muse-ember-1.1`, which runs at max reasoning effort. An explicit `muse_model` overrides the model, and the action passes no effort argument unless the model is `muse-ember-1.1`. Muse supports only Linux x64 and arm64 here. The action downloads Muse `1.5.5-R11585.1` from Meta and verifies its pinned SHA-256 before execution. It removes workspace symlinks, disables write, shell, and web tools, and never enables `--yolo` or `--trust-workspace`. The prompt tells Muse to read `AGENTS.md` because an untrusted workspace does not load it automatically.

Muse runs only inside a pinned `debian:trixie-slim` container (`docker run --rm -i` with `--cap-drop ALL`, `--security-opt no-new-privileges:true`, and `--user 1000:1000`). Only five read-only mounts are attached: the pinned Muse binary, the workspace at `/workspace`, an empty directory shadowing `/workspace/.git` so checkout credentials and git history are unreadable, the prompt and schema directory, and the host CA bundle. The container environment carries no secrets: the Meta API key goes only on stdin to `--api-key-stdin`, and GitHub tokens stay on the host where `gh` posts the review. There is no unconfined fallback; if Docker cannot start the container, the Muse step fails.

The container keeps default network egress so Muse can reach the Meta API. Confinement stops local host file and process reads, but it does not stop Muse from sending workspace content it read to Meta.

`muse_timeout_minutes` defaults to 30 and stops the Muse run and removes its container at that limit, independently of `wait_minutes` and the job timeout. `max_turns` sets Muse's `--max-model-steps`; empty omits that limit. The job `timeout-minutes` must cover the Muse process at this default, the download, and any subsequent primary or backup polling. Raise the job `timeout-minutes` when `muse` is enabled, for example to 40 for `providers: muse`, and higher with other providers or a fallback. If you raise the Muse limit or the waits, raise the job timeout to match.

Muse posts as `github-actions[bot]` with `[ai-review-muse]` inline markers and `[ai-review-muse-summary]` on its summary. Attribution, head binding, invalid findings, and unresolved-thread rules are the same as for OpenCode.

#### Optional muse review verdict

Set `muse_review_verdict: "true"` to let Muse approve a PR or request changes. The default is off, and it applies to Muse only, as primary or backup. Keep the `pull-requests: write` permission.

Before you turn it on, a repository admin must enable **Settings** → **Actions** → **General** → **Allow GitHub Actions to create and approve pull requests**. Without it, the API rejects the approval with HTTP 422 and the Muse step fails.

- Muse requests changes when the run has valid findings or the head has unresolved Muse threads. It approves when there are no findings and no such threads.
- A verdict is bound to the exact reviewed head SHA. Muse sends none when the PR head moved, the PR is a draft, or the review failed.
- Muse sends no verdict, neither approval nor request for changes, when the root `AGENTS.md` differs between the merge base and the head commit. The review prompt follows that file, so a PR must not steer its own verdict by editing it. The check result still applies.
- That guard covers only changes to the root `AGENTS.md`. Muse also reads the diff and the checked-out PR files, including files that `AGENTS.md` references and code comments, so PR content can still steer a verdict.
- Do not make a Muse verdict the only required approval, especially when `allowed_roles` includes more than `OWNER`. The `ai-review` check and human review remain the governing signals.
- All workflows share the `github-actions[bot]` identity. Its request for changes stays until that identity approves or a person dismisses it.
- A later push does not dismiss an approval unless the repository dismisses stale approvals.

## Inputs

| Input                     | Default                     | Description                                                                                                |
|---------------------------|-----------------------------|------------------------------------------------------------------------------------------------------------|
| `providers`               | `codex`                     | Comma-separated set of `codex`, `claude`, `opencode`, and `muse`. `none` disables all. Unset means `codex` |
| `fallback_provider`       | Empty                       | One backup provider used only after a primary quota failure. Empty disables fallback                       |
| `claude_code_oauth_token` | Empty                       | Claude Code OAuth token. Required when Claude is enabled or needed as backup                               |
| `opencode_api_key`        | Empty                       | OpenCode API key. Required when OpenCode is enabled or needed as backup                                    |
| `opencode_model`          | `opencode-go/kimi-k3.1-pro` | OpenCode model                                                                                             |
| `meta_api_key`            | Empty                       | Meta API key. Required when Muse is enabled or needed as backup                                            |
| `muse_model`              | `muse-ember-1.1`            | Muse model. The default runs at max reasoning effort                                                       |
| `muse_timeout_minutes`    | `30`                        | Maximum minutes for one Muse process, separate from polling and the job timeout                            |
| `muse_review_verdict`     | `false`                     | Set to `true` to let Muse approve or request changes. Needs a repository setting, see Muse prerequisites   |
| `wait_minutes`            | `15`                        | Minutes to wait for each primary or backup result                                                          |
| `fail_on_timeout`         | `true`                      | Set to `false` to pass a timeout alone with a warning. Findings and errors still fail                      |
| `review_drafts`           | `false`                     | Whether to review draft PRs                                                                                |
| `allowed_roles`           | `OWNER`                     | Whose PRs hosted providers accept: `OWNER`, `MEMBER`, and `COLLABORATOR`                                   |
| `allowed_bots`            | None                        | Bots hosted providers accept as sender on a human PR. Bot-authored PRs always skip review                  |
| `model`                   | `claude-sonnet-5-6`         | Claude model                                                                                               |
| `effort`                  | `high`                      | Claude effort level. Empty uses the model default                                                          |
| `max_turns`               | `30`                        | Most Claude turns or Muse model steps per run. Empty omits the limit                                       |
| `instructions`            | None                        | Extra review instructions for Claude, OpenCode, and Muse                                                   |

## How providers pass and fail

Each round reads all PR comments (REST, paginated) and all review threads (GraphQL, paginated). Only verdicts and threads bound to the current head commit count. A verdict for an older commit never counts, because a fix push invalidates it.

- Clean verdict for the head and no unresolved Connector threads for the head: pass.
- Findings verdict for the head with unresolved threads: fail at once. Each unresolved thread becomes an error annotation with its file and line. Fix and push, or resolve the threads in the UI and re-run the check. A re-run passes only when at least one thread for the head exists and none is unresolved. A findings verdict with no thread for the head yet keeps polling, because "none found" and "all resolved" must not look the same.
- No verdict for the head yet: keep polling until `wait_minutes` elapses. Then fail, or pass with a warning when `fail_on_timeout` is `false`. Open threads at the deadline end as a timeout result that keeps its findings. When the timeout fails the check, the findings get the same annotations as a findings verdict. One failed API call does not end the wait; the round is retried until the deadline. If the last read before the deadline failed, the provider ends as an error and fails the check, whatever `fail_on_timeout` says. `fail_on_timeout: false` covers only a successful read with no unresolved thread for the head, including a findings verdict whose threads never appeared. A timeout that carries findings fails whatever `fail_on_timeout` says. A timeout that passes prints a warning with its detail.

Claude attribution: Claude posts as `claude[bot]` under the default App token, so the prompt makes Claude mark every inline comment with `[ai-review-claude]` and its summary with `[ai-review-claude-summary]`. A Claude finding counts only when the thread has the inline marker and belongs to the head commit. The run window gates only the summary, never the threads. The marked summary ends the Claude wait. Findings that Claude puts only in a summary, without a marked inline thread, do not fail the check.

OpenCode attribution: the runner posts with the job token as `github-actions[bot]`, so it marks every inline comment with `[ai-review-opencode]` and its summary with `[ai-review-opencode-summary]`. An OpenCode finding counts only when the thread has the inline marker and belongs to the head commit. The run window gates only the summary, never the threads. The marked summary ends the OpenCode wait. A finding that cannot be posted as an inline thread is listed in the summary and fails the check.

Muse attribution uses the same bot and rules with `[ai-review-muse]` and `[ai-review-muse-summary]`.

Repolling is billed as runner minutes while the job waits. A review takes about 3 to 5 minutes. The default 15-minute wait caps each polling phase; a backup adds another phase. Provider execution and Muse's separate process timeout come on top of polling.

## When it skips a PR

The check passes and a notice gives the reason if:

- `providers` is `none`.
- The event is not `pull_request`. The required check name only exists on `pull_request` runs.
- The PR author is a bot. Detection uses `pull_request.user.type`, and the check is `user.type === 'Bot'`. The login string does not matter. Every enabled provider skips the PR and the check passes. `allowed_bots` does not re-enable review for a bot-authored PR.
- The PR comes from a fork, or is a draft and `review_drafts` is not `true`.

Codex skips only bot authors, forks and drafts. Every other PR must get a verdict, or the check fails at the timeout. A skipped provider does not fail a combined check.

Claude, OpenCode, and Muse also skip if:

- A bot that is not in `allowed_bots` started the run, for example with a push.
- The PR author does not have an allowed role and is not an allowed bot.
- The PR changes the workflow that calls this action.

A missing `claude_code_oauth_token`, `opencode_api_key`, or `meta_api_key` is an error for that provider. It fails the combined check at the end and never stops the other primaries. A keyless backup is used only after a primary quota failure and then fails closed with a message naming both providers.
