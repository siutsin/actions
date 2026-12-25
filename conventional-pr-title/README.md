# conventional-pr-title

Fails if the PR title does not follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/).

## Usage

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
      - uses: siutsin/actions/conventional-pr-title@<commit sha> # conventional-pr-title/v1.0.0
```

It needs no checkout, token or input.

## Accepted titles

- Types: `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style` and `test`
- Scope: optional, for example `fix(api): handle empty input`
- Breaking change: `!` before the colon, for example `feat!: drop old input`
