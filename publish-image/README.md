# Publish image

Publish the scanned OCI archive from [build-image](../build-image) to GitHub Container Registry (GHCR). The action copies both platforms and their attestations by digest. GitHub signs the digest before the action sets any tags.

The push first rewrites the archive with Skopeo on the runner. Skopeo changes the index when it writes it. For example, it adds a zstd annotation for entries with zstd layers. So the action publishes the rewritten index by digest. If the rewrite changes a child digest, the action publishes the original archive.

After GitHub signs the digest, the action sets each tag through the registry API. It reads the signed manifest by digest and uploads the same bytes under each tag name. It copies no layers and uploads no child manifests again, so each tag resolves to the signed digest.

Use a hosted Ubuntu runner with Node.js and Skopeo. Give only the publish job write access. Download the archive from the same trusted run. Serialise all publishers for each image because the registry check and tag update are separate operations.

## Example

Pin Trivy as described in [build-image](../build-image). Replace `<commit sha>` with the commit for the publish action. Protect release tags so that only trusted commits can publish.

```yaml
name: Image

on:
  pull_request:
  push:
    tags: ['v*']

permissions: {}

jobs:
  build:
    if: github.event.deleted != true
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: siutsin/actions/setup-mise@c9835afcb5408558075a38acfb0900dfa5f522d990681e7d384871f29801e036 # setup-mise/v1.0.0
        with:
          install_args: aqua:aquasecurity/trivy
      - uses: siutsin/actions/build-image@33ab99cd63ce838a4af13e2707ae61871faf916b653bcf3e59db47fe5ddc454a
        id: build
      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        if: github.event_name == 'push'
        with:
          name: image
          path: ${{ steps.build.outputs.archive }}
          if-no-files-found: error
          retention-days: 1

  publish:
    if: github.event_name == 'push'
    needs: build
    runs-on: ubuntu-latest
    concurrency:
      group: publish-image
      queue: max
    permissions:
      contents: read
      packages: write
      id-token: write
      attestations: write
    steps:
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          name: image
          path: ${{ runner.temp }}/release
      - uses: siutsin/actions/publish-image@<commit sha>
        with:
          archive: ${{ runner.temp }}/release/image.tar
          version: ${{ github.ref_name }}
```

## Inputs

| Name             | Default                            | Purpose                                                                                                      |
|------------------|------------------------------------|--------------------------------------------------------------------------------------------------------------|
| `archive`        | Required                           | Path to the downloaded OCI archive                                                                           |
| `image`          | `ghcr.io/${{ github.repository }}` | Lowercase GHCR path without a tag                                                                            |
| `version`        | Required                           | Exact tag to set last                                                                                        |
| `overwrite`      | `false`                            | Set to `true` only for an intentional rebuild                                                                |
| `latest`         | `auto`                             | When to move `latest`: `auto` follows the rules below, `always` moves it on every publish, `never` leaves it |
| `latest_for_sha` | `false`                            | Update `latest` for a pinned upstream commit                                                                 |
| `build_tag`      | Omitted                            | Use `version-run-attempt` with an optional seven-digit hex suffix, e.g. `v1.2.3-123-1-abcdef0`               |

The action refuses an existing version unless you enable `overwrite`. A registry error stops the publish. The action applies `build_tag` first and `version` last so you can retry an interrupted release.

Use one version prefix per image. With `latest: auto`, the action updates `latest` only for the highest stable `X.Y.Z` in that series. It treats `v1.2.3` and `1.2.3` as the same version and compares `jung2bot-v1.2.3` with other `jung2bot-` versions. Prereleases leave `latest` unchanged.

By default, commit IDs also leave `latest` unchanged. If the default branch pins an upstream commit, keep `latest: auto`, set `latest_for_sha: true` and pass the full 40-character lowercase commit ID as `version`. Read the pin from the run commit. Serialise publishes per image as in the example. Before tagging, the action uses `gh` to compare the run commit with the current default branch tip. If the lookup fails or the branch moved, the action stops before setting any tags. Start a fresh run at the new tip. Rebuilds of an existing version still require `overwrite: true`.
