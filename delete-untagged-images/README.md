# Delete untagged images

The action lists each GHCR version and explains why it keeps it or proposes to delete it. It supports packages under the personal account that owns the repository.

```yaml
permissions:
  packages: read
steps:
  - uses: siutsin/actions/delete-untagged-images@<commit sha>
    with:
      packages: images/one,images/two
```

Pass exact package names without the owner in `packages`. Separate names with commas and no spaces. The `github_token` input defaults to `${{ github.token }}`. Give the repository access to each package.

Review the dry run first. For deletion, set `delete: "true"`, grant `packages: write` and give the repository admin access to the packages. The default is `delete: "false"`.

Prevent concurrent writes. Use the same concurrency group for publication and cleanup with cancellation disabled. Other publishers must also stop during cleanup. The action reads all packages twice and compares the full version list again before each deletion. GitHub can still accept a publication between the last read and a deletion. If a deletion fails, the action stops. Earlier deletions remain in effect.

## Retention

Only untagged versions whose last update was more than 93 days ago qualify. Each run selects at most 50 versions across all packages to limit API use. Large packages can still exhaust the API quota. The action reads every manifest by digest before it deletes anything. It compares the page sizes and links with the package version count. It stops on missing index children, inconsistent data or failed requests.

Every index protects its children, including nested indexes, platform images, SBOMs and provenance. If cleanup deletes an index, its children can qualify on a later run. The action keeps both ends of OCI subject references and protects digests named by `sha256-<digest>` tags and their suffixes. An orphaned signature or attestation stays even if its target is absent.

Unlike the previous action, this policy can keep an untagged image indefinitely if a signature or attestation refers to it. This includes images with provenance from `publish-image`.

## Changes from [ghcr-cleanup-action v1.3.0](https://github.com/dataaxiom/ghcr-cleanup-action/blob/v1.3.0/README.md)

- `delete-untagged` is the only policy. The fixed 93 days cover the callers' `older-than: 3 months` even for long months.
- The action omits `keep-n-tagged` because it can delete older tagged images beyond the count. All tags stay.
- The action omits `delete-ghost-images` because missing children can indicate an incomplete scan. It stops instead.
- The action replaces optional post-run `validate` with mandatory inspection before deletion. It omits other filters and selectors because the callers use exact package names.
