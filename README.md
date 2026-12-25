# actions

Reusable GitHub Actions.

| Action                                           | Description                                                |
|--------------------------------------------------|------------------------------------------------------------|
| [`claude-review`](claude-review)                 | Reviews PRs with Claude and answers `@claude`              |
| [`conventional-pr-title`](conventional-pr-title) | Fails if the PR title does not follow Conventional Commits |
| [`setup-mise`](setup-mise)                       | Installs mise and the tools of the repository              |
| [`zizmor-scan`](zizmor-scan)                     | Scans workflows and actions for security problems          |

## Third-party actions

This action is not from GitHub. The goal is to keep this list short.

| Action                                                                              | Used by                  | Reason                             |
|-------------------------------------------------------------------------------------|--------------------------|------------------------------------|
| [`anthropics/claude-code-action`](https://github.com/anthropics/claude-code-action) | `claude-review`          | Runs Claude and posts its comments |

## Development

Install [mise](https://mise.jdx.dev), then run:

```bash
mise install
make test
```

## Licence

MIT
