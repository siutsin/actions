# Build image

By default, this action builds one OCI archive for `linux/amd64` and `linux/arm64` with an SBOM, maximum provenance and a source label for the calling repository. Trivy reports high and critical vulnerabilities for each platform. A fixable critical vulnerability on any platform fails the step. The inputs change each of these rules.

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

| Name              | Default                   | Purpose                                                                      |
|-------------------|---------------------------|------------------------------------------------------------------------------|
| `context`         | `.`                       | Directory with the Dockerfile                                                |
| `dockerfile`      | Omitted                   | Path to the Dockerfile, if it is not in the context                          |
| `platforms`       | `linux/amd64,linux/arm64` | Comma-separated Linux platforms                                              |
| `build_args`      | Omitted                   | Build arguments as `NAME=value`, one per line                                |
| `labels`          | Omitted                   | Image labels as `name=value`, one per line. They come after the source label |
| `sbom`            | `true`                    | Value for the `--sbom` option of Docker Buildx                               |
| `provenance`      | `mode=max`                | Value for the `--provenance` option of Docker Buildx                         |
| `scanners`        | `vuln`                    | Comma-separated Trivy scanners. `vuln,secret` also finds secrets             |
| `report_severity` | `HIGH,CRITICAL`           | Severities that Trivy lists                                                  |
| `report_unfixed`  | `true`                    | Whether the list includes vulnerabilities without a fix                      |
| `fail_severity`   | `CRITICAL`                | Severities that fail the step. `none` never fails                            |
| `fail_unfixed`    | `false`                   | Whether vulnerabilities without a fix also fail the step                     |
| `verify_binary`   | Omitted                   | Path of an ELF binary that must match the architecture of each platform      |
| `upstream_ref`    | Omitted                   | Pass the version as `UPSTREAM_REF`                                           |
| `upstream_sha`    | Omitted                   | Pass the source commit as `UPSTREAM_SHA`                                     |

Set `verify_binary`, for example to `manager`, if the Dockerfile cross-compiles. A wrong `GOARCH` otherwise gives an image that builds and scans without an error but does not start. Give the real path of the file, because the check does not follow links. It supports the `386`, `amd64`, `arm` and `arm64` architectures.

Keep secrets out of build arguments. Provenance can expose their values.

## Output

`${{ steps.build.outputs.archive }}` gives the path to the scanned `image.tar` on the runner. To publish from another job, upload that file as an artifact on trusted releases.
