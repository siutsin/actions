# AGENTS instructions

## Scope

- This repository holds reusable GitHub Actions. Other repositories run them, so keep changes backward compatible.
- The goal is to depend on fewer third-party actions. First use the tools on the runner, such as `gh` and Node.js, and the actions of GitHub. Add a third-party action only if our own code would be much larger, and list it with the reason in the root `README.md`.
- Actions made by GitHub (`actions/*` and `github/*`) are trusted and do not count as third-party. Use them directly, and do not write our own version.
- Do not revert unrelated local changes.

## Actions

- Each action lives in `<name>/` with an `action.yaml`.
- Write all logic in plain JavaScript without npm packages, with a `*.test.js` next to it. Tests must cover all lines, branches and functions.
- Do not write logic in shell. A `run` step may only start the script, for example `node "$GITHUB_ACTION_PATH/index.js"`.
- Use `using: node24` for an action, so that it does not depend on the Node.js version of the job. Use `using: composite` only if the action calls other actions.
- Put code that several actions share in `lib/`. GitHub downloads the whole repository, so an action can import it.
- Pass event data and inputs to scripts through `env`. Never put `${{ }}` inside `run`.
- Document each action in its own `README.md`. In the root `README.md`, add only a row to the tables, in alphabetical order.
- Each action has its own version. Release it with an annotated `<name>/vX.Y.Z` tag, for example `setup-mise/v1.0.0`. Do not create a plain `vX.Y.Z` tag or a moving tag such as `v1`.
- A change in `lib/` needs a new version of each action that uses it.

## Workflows

- Put logic that other repositories can use in an action, and call it here with `uses: $/<name>`.
- Do not assume the name of the default branch. Triggers cannot read it, so use `branches: [main, master]` for `push` and no branch filter for `pull_request`.

## Commits

- Follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for every commit and PR title, for example `ci: add test workflow`. The `conventional-pr-title` check fails a PR title that does not.
- Do not add an agent as co-author.

## Commands

- Install the tools: `mise install`
- Validate: `make test`
- Fix JavaScript format and safe lint problems: `biome check --write`

Run `make test` after changes. If local tooling needs a path override, state that in the final response.

## Quality

- Any lint ignore or suppression must include an inline explanation for why it is necessary.

## Privacy

- This repository is public. Never put personal details or secrets in files, commits, PRs or logs.
