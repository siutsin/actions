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
