# Build image

Build one OCI archive for `linux/amd64` and `linux/arm64` with an SBOM, maximum provenance and a source label for the calling repository. Trivy reports high and critical vulnerabilities for each platform. A fixable critical vulnerability on either platform fails the step.

Use a hosted Ubuntu runner with Docker Buildx and Skopeo. Pin Trivy in `mise.toml` with `"aqua:aquasecurity/trivy" = "0.77.0"` under `[tools]`. Commit the lock file. The job only needs `contents: read`.

```yaml
steps:
  - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
    with:
      persist-credentials: false
  - uses: siutsin/actions/setup-mise@c9835afcb5408558075a38acfb0900dfa5f522d990681e7d384871f29801e036 # setup-mise/v1.0.0
    with:
      install_args: aqua:aquasecurity/trivy
  - uses: siutsin/actions/build-image@<commit sha>
    id: build
```

## Inputs

| Name           | Default | Purpose                                  |
|----------------|---------|------------------------------------------|
| `context`      | `.`     | Directory with the Dockerfile            |
| `upstream_ref` | Omitted | Pass the version as `UPSTREAM_REF`       |
| `upstream_sha` | Omitted | Pass the source commit as `UPSTREAM_SHA` |

Keep secrets out of build arguments. Provenance can expose their values.

## Output

`${{ steps.build.outputs.archive }}` gives the path to the scanned `image.tar` on the runner. To publish from another job, upload that file as an artifact on trusted releases.
