# changed-files

Tells later jobs if a push or PR changes files that match a pattern. Use it to skip slow jobs, while a required check still reports.

## Usage

```yaml
jobs:
  changes:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: read
    outputs:
      code: ${{ steps.code.outputs.matched }}
    steps:
      - uses: siutsin/actions/changed-files@<commit sha> # changed-files/v1.0.0
        id: code
        with:
          files: |
            **/*.go
            go.mod

  test:
    needs: changes
    if: needs.changes.outputs.code == 'true'
```

It needs no checkout. For several groups of files, use one step for each group.

## Inputs

| Input          | Default        | Description                                                                                     |
|----------------|----------------|-------------------------------------------------------------------------------------------------|
| `files`        | Required       | Patterns, one per line. `*` matches inside a folder, and `**` across folders, with hidden files |
| `github_token` | `github.token` | Token that can read the repository and its PRs                                                  |

## Output

`matched` is `true` if a changed file matches. A renamed file matches with its old or new name.

It is also `true` if the changes are unknown, so that a job runs once too often instead of not at all. This is the case for a new branch, a force push, events other than a push or PR, and if GitHub cannot list all files. GitHub lists up to 300 files for a push and 3,000 for a PR.
