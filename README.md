# actions

Reusable GitHub Actions.

| Action                                           | Description                                                |
|--------------------------------------------------|------------------------------------------------------------|
| [`conventional-pr-title`](conventional-pr-title) | Fails if the PR title does not follow Conventional Commits |

## Usage

Pin each action to the full commit SHA of a release. Renovate can then update it.

```yaml
name: Conventional PR Title

on:
  pull_request:
    types: [opened, edited, synchronize, reopened]

permissions: {}

jobs:
  conventional-pr-title:
    runs-on: ubuntu-latest
    steps:
      - uses: siutsin/actions/conventional-pr-title@<commit sha> # v1.0.0
```

`conventional-pr-title` needs no checkout, token or input. It accepts the types `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style` and `test`, with any scope.

## Development

Install [mise](https://mise.jdx.dev), then run:

```bash
mise install
make test
```

## Licence

MIT
