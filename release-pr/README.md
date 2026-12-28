# release-pr

Keeps a PR open with the next version and its changelog. After somebody merges that PR, the next run creates the tag and the GitHub release. It replaces `googleapis/release-please-action` for a repository with one version and a changelog.

## Usage

```yaml
on:
  push:
    branches: [main, master]
  workflow_dispatch:

concurrency:
  group: release

jobs:
  release:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      issues: write
      pull-requests: write
    outputs:
      tag: ${{ steps.release.outputs.tag_name }}
    steps:
      - uses: siutsin/actions/release-pr@<commit sha> # release-pr/v1.0.0
        id: release
```

No checkout is necessary. The runner needs `gh`, which GitHub-hosted runners have. The action always works on the default branch, whatever branch starts the run.

Run it on each push, so that the PR is always complete. A commit that arrives between the last run and the merge of the PR is in the new tag, but in no changelog, and it does not count for the version.

The default token can only create PRs if the repository setting **Allow GitHub Actions to create and approve pull requests** is on. PRs and tags by this token start no other workflows. Use the token of a GitHub App with the same permissions if they must, or if the setting is off.

To merge the PR on a schedule, use [`merge-release-pr`](../merge-release-pr). It needs the default `changelog` and `pending_label`, and only accepts PRs by the repository owner or `github-actions[bot]`, so not by another GitHub App.

## What a run does

1. It looks for merged PRs of its branch that still have the pending label. For each one, it reads the version and the text from the changelog in the merge commit, creates the tag and the release on that commit, and changes the label.
2. It reads the commits since the last tag. If at least one is worth a release, it creates the PR or updates the open one.

If a run stops between the release and the change of the label, the next run completes the work and sets the outputs again. If the release is complete but the PR for the next version fails, the action only warns, so that the jobs that publish the release still run.

## Next version

The action reads [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/). It expects squash merges, so only the first line and the footers of a commit count.

| Commit                                                          | Version 1.2.3 becomes |
|-----------------------------------------------------------------|-----------------------|
| `feat!: x`, or any type with a `BREAKING CHANGE:` footer        | `2.0.0`               |
| `feat: x`                                                       | `1.3.0`               |
| Another type                                                    | `1.2.4`               |
| Any type with a `Release-As: 3.0.0` footer. The newest one wins | `3.0.0`               |

A commit is worth a release if `sections` has its type, if it is a breaking change, or if it has a `Release-As` footer. The last version is the highest `X.Y.Z` tag with the prefix. Create the first tag by hand.

## Inputs

| Input           | Default                            | Description                                                                 |
|-----------------|------------------------------------|-----------------------------------------------------------------------------|
| `tag_prefix`    | `v`                                | Text before the version in a tag                                            |
| `release_name`  | `{tag}`                            | Name of the GitHub release                                                  |
| `title`         | `chore: release {tag}`             | Title of the PR and its commit                                              |
| `branch`        | `automated/release`                | Branch for the PR. The action owns it and replaces its content              |
| `changelog`     | `CHANGELOG.md`                     | Path of the changelog. It must exist                                        |
| `sections`      | `feat`, `fix`, `perf` and `revert` | Types that start a release, as `type=Title`, one per line, in display order |
| `pending_label` | `autorelease: pending`             | Label of a PR without a release                                             |
| `tagged_label`  | `autorelease: tagged`              | Label of a PR with a release                                                |
| `github_token`  | `github.token`                     | Token that can write contents, issues and PRs                               |

In `release_name` and `title`, `{tag}` and `{version}` stand for the new tag and version.

## Outputs

| Output            | Description                                           |
|-------------------|-------------------------------------------------------|
| `release_created` | `true` if this run created a release. Empty otherwise |
| `tag_name`        | Tag of the new release                                |
| `version`         | Version of the new release, without the prefix        |
| `pr_number`       | Number of the open release PR                         |

## Differences from release-please

- The tags hold the last version, so there is no manifest file.
- Text such as `fix: x` in the body of a commit is not a second change.
- The changelog does not repeat issues from footers such as `Closes #1`.
- The action does not comment on the merged PR.
- It supports one version per repository.
