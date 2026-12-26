# delete-old-images

Deletes old GHCR images by age, count and tag. It works for packages under the personal account that owns the repository. By default, it only lists what it would delete.

> **Warning:** A deleted version breaks everybody who pinned its digest or uses one of its tags. The action cannot see who uses an image. Read the list of a dry run before you set `delete: "true"`.

## Usage

This example lists old untagged versions and keeps every tagged image:

```yaml
permissions:
  packages: read
steps:
  - uses: siutsin/actions/delete-old-images@<commit sha> # delete-old-images/v1.0.0
    with:
      packages: images/one,images/two
```

This example deletes everything older than 180 days, apart from the 10 newest tagged images, `latest` and all `v1` tags:

```yaml
permissions:
  packages: write
steps:
  - uses: siutsin/actions/delete-old-images@<commit sha> # delete-old-images/v1.0.0
    with:
      packages: my-app
      delete: "true"
      older_than_days: "180"
      keep_tagged: "10"
      keep_tags: latest,v1,v1.*
```

The repository needs access to each package, and the admin role to delete versions.

To keep the behaviour of `dataaxiom/ghcr-cleanup-action` with `delete-untagged`, `delete-ghost-images`, `older-than: 3 months` and `keep-n-tagged: 100`, use these inputs:

```yaml
    with:
      packages: my-app
      delete: "true"
      older_than_days: "90"
      keep_tagged: "100"
      keep_tagged_from: old
      keep_tags: none
      delete_orphaned: "false"
      missing_parts: delete
      max_deletions: none
```

## Inputs

| Input              | Default        | Description                                                                                                                                             |
|--------------------|----------------|---------------------------------------------------------------------------------------------------------------------------------------------------------|
| `packages`         | Required       | Comma-separated package names, without the owner                                                                                                        |
| `delete`           | `false`        | `true` deletes the listed versions. `false` is a dry run                                                                                                |
| `older_than_days`  | `90`           | Only versions created and last updated longer ago than this qualify                                                                                     |
| `keep_tagged`      | Empty          | Number of newest tagged images to keep per package. Empty keeps all of them                                                                             |
| `keep_tagged_from` | `all`          | `all` counts every tagged image, by creation date. `old` counts only images past `older_than_days`, by update date                                      |
| `keep_tags`        | `latest`       | Comma-separated tags that always stay, with `*` as wildcard for any text. `none` protects no tag                                                        |
| `delete_untagged`  | `true`         | Whether untagged versions qualify. With `false`, only the parts of a deleted tagged image go with it                                                    |
| `delete_orphaned`  | `true`         | Whether signatures and attestations qualify if their image no longer exists                                                                             |
| `missing_parts`    | `stop`         | What to do if an index lacks parts. `stop` fails the run, `ignore` warns and applies the other rules, `delete` also deletes old images without any part |
| `max_deletions`    | `50`           | Upper limit per run, across all packages. `none` sets no limit. Large packages can use up the API quota, so raise it with care                          |
| `github_token`     | `github.token` | Token for the Packages API and GHCR                                                                                                                     |

An invalid value stops the run. Numbers start at 1, and lists have no spaces, empty items or duplicates.

## What it keeps

The action deletes a version only if no reason to keep it is left. It keeps a version that:

- Is not older than `older_than_days`. A tag that moves counts as an update, so an image stays for this time after it loses a tag.
- Has a tag from `keep_tags`.
- Is one of the `keep_tagged` newest tagged images. An image counts once, however many tags it or its platform images have. Images that stay for another reason count too, unless `keep_tagged_from` is `old`.
- Is untagged, if `delete_untagged` is `false`.
- Is a signature or attestation without an image, if `delete_orphaned` is `false`.
- Belongs to an image that stays. This covers platform images, SBOMs, provenance, signatures and attestations.

With `missing_parts: delete`, the action still deletes an old image without any part, unless `keep_tags` protects it or an image that stays needs it.

Signatures and attestations follow their image, and do not keep it. Tags such as `sha256-<digest>` mark them, so they do not count as image tags. If their image no longer exists, they count as untagged, unless `delete_orphaned` is `false`.

## Safety

- The action reads all versions and manifests of all packages before it deletes anything. It stops if a request fails, the list is incomplete, an index lacks a child and `missing_parts` is `stop`, or something is unexpected.
- It logs every version with the reason, and a summary per package.
- It deletes the oldest images first, and each image before its parts. If a run stops early, the remaining images are complete. With `delete_untagged: "false"`, leftover parts of a deleted image stay.
- `max_deletions` does not split an image between two runs, unless the image alone is larger than the limit.
- It compares the full version list again before each deletion. GitHub can still accept a publication between that check and the deletion, so use the same concurrency group for publishing and cleaning, without cancellation.
