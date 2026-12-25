# AGENTS instructions

## Scope

- This repository holds reusable GitHub Actions. Other repositories run them, so keep changes backward compatible.
- Do not revert unrelated local changes.

## Actions

- Each action lives in `<name>/` with an `action.yaml`. Put branching logic in a script with a `test.sh` next to it.
- Pass event data and inputs to scripts through `env`. Never put `${{ }}` inside `run`.
- Prefer shell to a new dependency.
- Document each action in its own `README.md`. In the root `README.md`, add only a row to the table, in alphabetical order.
- Release with a `vX.Y.Z` tag. One version covers all actions.

## Workflows

- A workflow here only calls an action from this repository, with `uses: $/<name>`. Put the logic in the action, so that other repositories can use it.
- Do not assume the name of the default branch. Triggers cannot read it, so use `branches: [main, master]` for `push` and no branch filter for `pull_request`.

## Commits

- Follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for every commit and PR title, for example `ci: add test workflow`. The `conventional-pr-title` check fails a PR title that does not.
- Do not add an agent as co-author.

## Commands

- Install the tools: `mise install`
- Validate: `make test`

Run `make test` after changes. If local tooling needs a path override, state that in the final response.

## Quality

- Any lint ignore or suppression must include an inline explanation for why it is necessary.

## Privacy

- This repository is public. Never put personal details or secrets in files, commits, PRs or logs.
