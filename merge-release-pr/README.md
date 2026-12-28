# Merge release PR

The action selects the newest open PR with the `autorelease: pending` label. If none exists, it exits successfully. Only the repository owner or `github-actions[bot]` can author the PR.

The PR must add or modify `CHANGELOG.md`. It can also add or modify `.release-please-manifest.json`. The action reads the head commit before it lists files, reads the PR again and asks GitHub to squash only that commit. GitHub enforces the commit at merge time. The label can still change after the last read.

Use a runner with `gh`. No checkout is necessary.

```yaml
permissions:
  contents: write
  pull-requests: write
steps:
  - uses: siutsin/actions/merge-release-pr@<commit sha>
```

The `github_token` input defaults to `${{ github.token }}`. If a push workflow must run after the merge, supply a GitHub App token with the same permissions.

## Auto-merge

By default, the action merges at once and fails if a check is missing or pending. With `auto_merge: true`, it turns on the auto-merge of GitHub instead, so GitHub merges the PR as soon as all requirements are met. The repository must allow auto-merge. GitHub only waits for the checks that branch protection or a ruleset requires. If the PR changes before the merge, GitHub waits for the checks of the new commit, but the action does not check its files again.

A commit that lands between the last update of the release PR and its merge is in the release, but not in the changelog. To keep that time short, update the release PR on each push and again directly before the merge:

```yaml
on:
  push:
    branches: [main, master]
  schedule:
    - cron: '0 9 * * 1'

jobs:
  release:
    # The job that runs release-pr or release-please.
  merge:
    needs: release
    if: github.event_name == 'schedule'
    runs-on: ubuntu-latest
    steps:
      - uses: siutsin/actions/merge-release-pr@<commit sha>
        with:
          auto_merge: true
          github_token: ${{ secrets.RELEASE_TOKEN }}
```

A commit can still land while GitHub waits for the checks. If the repository requires branches to be up to date before merging, that cannot happen, but a release PR that is behind then waits for its next update. `release-pr` only updates it when the text of the PR changes. If a check fails, auto-merge stays on, so GitHub merges the PR after a later update passes.

The token must not be the default one, because the merge must start the workflow that creates the release.
