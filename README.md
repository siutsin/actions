# actions

Reusable GitHub Actions.

| Action                                           | Description                                                |
|--------------------------------------------------|------------------------------------------------------------|
| [`claude-review`](claude-review)                 | Reviews PRs with Claude and answers `@claude`              |
| [`conventional-pr-title`](conventional-pr-title) | Fails if the PR title does not follow Conventional Commits |
| [`make-test`](make-test)                         | Installs the mise tools and runs `make test`               |
| [`zizmor-scan`](zizmor-scan)                     | Scans workflows and actions for security problems          |

Each action has its own README. Pin an action to the full commit SHA of a release, so that Renovate can update it.

## Development

Install [mise](https://mise.jdx.dev), then run:

```bash
mise install
make test
```

## Licence

MIT
