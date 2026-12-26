# create-pull-request

Commits the files that a job changed to a branch, and creates or updates the PR of that branch.

## Usage

```yaml
    permissions:
      contents: write
      pull-requests: write
    steps:
      - uses: actions/checkout@<commit sha> # v7.0.1
        with:
          persist-credentials: false
      - run: make update
      - uses: siutsin/actions/create-pull-request@<commit sha> # create-pull-request/v1.0.0
        id: pr
        with:
          branch: automated/update
          add_paths: charts
          commit_message: "chore: update charts"
          title: "chore: update charts"
          labels: |
            automated
            dependencies
```

Check out the repository first. The branch of the run is the base of the PR. A run on a tag or PR fails. The runner needs `git` and `gh`, which GitHub-hosted runners have.

A PR by the default token starts no other workflows, so required checks do not run. Use the token of a GitHub App with write access to contents and PRs if they must.

## Inputs

| Input            | Default        | Description                                                        |
|------------------|----------------|--------------------------------------------------------------------|
| `branch`         | Required       | Branch for the commit. The action owns it and replaces its content |
| `add_paths`      | All changes    | Files and folders to commit, one per line                          |
| `commit_message` | Required       | Commit message                                                     |
| `title`          | Required       | PR title                                                           |
| `body`           | Empty          | PR text                                                            |
| `labels`         | None           | Labels to add, one per line. GitHub creates missing labels         |
| `github_token`   | `github.token` | Token that can write contents and PRs                              |

## Outputs

| Output      | Description                                           |
|-------------|-------------------------------------------------------|
| `number`    | Number of the PR. Empty without changes               |
| `operation` | `created`, `updated`, `unchanged`, `closed` or `none` |

- `created`: the action opened a new PR.
- `updated`: a PR was open, and its branch got a new commit.
- `unchanged`: a PR was open, and its branch already had the same files. The action only sets the title, text and labels again.
- `closed`: the job changed none of the given files, but the branch was there from an earlier run. The action deleted it, and GitHub closes its PR.
- `none`: the job changed none of the given files, and there was no such branch.

The commit has the user who started the run as its author, and `github-actions[bot]` as its committer. It is not signed. The action leaves the files, index and branch of the job as they are.
