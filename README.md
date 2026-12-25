# actions

Reusable GitHub Actions.

| Action                                           | Description                                                |
|--------------------------------------------------|------------------------------------------------------------|
| [`claude-review`](claude-review)                 | Reviews PRs with Claude and answers `@claude`              |
| [`conventional-pr-title`](conventional-pr-title) | Fails if the PR title does not follow Conventional Commits |
| [`zizmor-scan`](zizmor-scan)                     | Scans workflows and actions for security problems          |

Each action has its own README. Pin an action to the full commit SHA of a release, so that Renovate can update it.

## Third-party actions

These actions are not from GitHub. The goal is to keep this list short.

| Action                                                                              | Used by                  | Reason                             |
|-------------------------------------------------------------------------------------|--------------------------|------------------------------------|
| [`anthropics/claude-code-action`](https://github.com/anthropics/claude-code-action) | `claude-review`          | Runs Claude and posts its comments |
| [`jdx/mise-action`](https://github.com/jdx/mise-action)                             | Tests of this repository | Installs the tools for `make test` |

## Development

Install [mise](https://mise.jdx.dev), then run:

```bash
mise install
make test
```

## Licence

MIT
