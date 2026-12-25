# Reusable workflows

Call a workflow from a job. The calling file sets the triggers and the permissions. Replace `<commit sha>` with the full commit SHA of a release.

A check from a called workflow is named `<calling job> / <job>`, for example `test / test`. Use that name for required checks.

## claude.yaml

Reviews PRs from the repository owner and answers `@claude`. Put the secret `CLAUDE_CODE_OAUTH_TOKEN` in the environment `automation` of the calling repository. Without `secrets: inherit`, the token is empty. Name the calling file `claude.yaml`, because a PR that changes only that file is not reviewed.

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

jobs:
  review:
    permissions:
      contents: read
      pull-requests: write
      id-token: write
    uses: siutsin/actions/.github/workflows/claude.yaml@<commit sha> # v1.0.0
    secrets: inherit
```

## conventional-pr-title.yaml

Runs the [`conventional-pr-title`](../../conventional-pr-title) action.

```yaml
name: Conventional PR Title

on:
  pull_request:
    types: [opened, edited, synchronize, reopened]

permissions: {}

jobs:
  title:
    uses: siutsin/actions/.github/workflows/conventional-pr-title.yaml@<commit sha> # v1.0.0
```

## test.yaml

Installs the tools from `mise.toml` and runs `make test`.

```yaml
name: Test

on:
  push:
    branches: [main, master]
  pull_request:

permissions: {}

jobs:
  test:
    permissions:
      contents: read
    uses: siutsin/actions/.github/workflows/test.yaml@<commit sha> # v1.0.0
```

## zizmor.yaml

Scans workflows and actions with zizmor and uploads the result to code scanning. A private repository skips the upload.

```yaml
name: GitHub Actions Security Analysis

on:
  push:
    branches: [main, master]
  pull_request:

permissions: {}

jobs:
  zizmor:
    permissions:
      contents: read
      security-events: write
    uses: siutsin/actions/.github/workflows/zizmor.yaml@<commit sha> # v1.0.0
```
