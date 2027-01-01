# actions

Reusable GitHub Actions.

| Action                                           | Description                                                 |
|--------------------------------------------------|-------------------------------------------------------------|
| [`ai-review`](ai-review)                         | Gates PRs on AI reviews, with an optional quota fallback    |
| [`build-image`](build-image)                     | Builds and scans an OCI archive for amd64 and arm64         |
| [`changed-files`](changed-files)                 | Checks if a push or PR changes files that match a pattern   |
| [`claude-review`](claude-review)                 | Reviews PRs with Claude and answers `@claude`               |
| [`conventional-pr-title`](conventional-pr-title) | Fails if the PR title does not follow Conventional Commits  |
| [`create-pull-request`](create-pull-request)     | Commits changed files to a branch and opens or updates a PR |
| [`delete-old-images`](delete-old-images)         | Deletes old GHCR images by age, count and tag               |
| [`merge-release-pr`](merge-release-pr)           | Squashes a pending release PR after safety checks           |
| [`publish-image`](publish-image)                 | Pushes, signs and tags an OCI archive in GHCR               |
| [`release-pr`](release-pr)                       | Opens a PR with the next version, then releases it          |
| [`setup-mise`](setup-mise)                       | Installs mise and the tools of the repository               |
| [`zizmor-scan`](zizmor-scan)                     | Scans workflows and actions for security problems           |

## Versions

Each action has its own version and tags, for example `setup-mise/v1.0.0`. Pin the commit of the tag, and put the tag in a comment:

```yaml
- uses: siutsin/actions/setup-mise@<commit sha> # setup-mise/v1.0.0
```

[Renovate](https://docs.renovatebot.com) cannot read these tags as versions by default. To get updates, add this rule to the `packageRules` in its configuration. One rule covers all actions:

```json
{
  "description": "Each action has its own tags, such as setup-mise/v1.0.0.",
  "matchPackageNames": ["siutsin/actions"],
  "versioning": "regex:^(?<compatibility>.+)/v(?<major>\\d+)\\.(?<minor>\\d+)\\.(?<patch>\\d+)$"
}
```

## Third-party actions and tools

These dependencies are not from GitHub. The goal is to keep this list short.

| Action or tool                                                                      | Used by                      | Reason                                 |
|-------------------------------------------------------------------------------------|------------------------------|----------------------------------------|
| [`anthropics/claude-code-action`](https://github.com/anthropics/claude-code-action) | `ai-review`, `claude-review` | Runs Claude and posts its comments     |
| [Muse Code](https://dev.meta.ai/docs/muse-code)                                     | `ai-review`                  | Runs Muse reviews with read-only tools |

## Development

Install [mise](https://mise.jdx.dev), then run:

```bash
mise install
make test
```

## Licence

MIT
