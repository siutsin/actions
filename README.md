# actions

Reusable GitHub Actions and workflows.

| Name                                                        | Type     | Description                                                |
|-------------------------------------------------------------|----------|------------------------------------------------------------|
| [`claude.yaml`](.github/workflows/README.md)                | Workflow | Reviews PRs with Claude and answers `@claude`              |
| [`conventional-pr-title`](conventional-pr-title)            | Action   | Fails if the PR title does not follow Conventional Commits |
| [`conventional-pr-title.yaml`](.github/workflows/README.md) | Workflow | Runs the `conventional-pr-title` action                    |
| [`test.yaml`](.github/workflows/README.md)                  | Workflow | Installs the mise tools and runs `make test`               |
| [`zizmor.yaml`](.github/workflows/README.md)                | Workflow | Scans workflows for security problems                      |

Follow a link for usage. Pin to the full commit SHA of a release, so that Renovate can update it.

## Development

Install [mise](https://mise.jdx.dev), then run:

```bash
mise install
make test
```

## Licence

MIT
