# zizmor-scan

Scans GitHub workflows and actions for security problems with [zizmor](https://docs.zizmor.sh).

## Usage

```yaml
name: GitHub Actions Security Analysis

on:
  push:
    branches: [main, master]
  pull_request:

permissions: {}

jobs:
  zizmor-scan:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write
    steps:
      - uses: siutsin/actions/zizmor-scan@<commit sha> # zizmor-scan/v1.2.0
```

A public repository gets the findings in code scanning, as the check `zizmor`. A private one has no code scanning on a personal account, so the job fails on a high severity finding instead.

Run this action in its own job, because it uses the Node.js version of the job. The runner must be Linux on x64 or arm64, and have Node.js and `gh`. GitHub-hosted Linux runners do. The action downloads zizmor from its GitHub release and checks the signature before it runs.

## Inputs

| Input               | Default               | Description                                                                                                                                                |
|---------------------|-----------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `version`           | Version of the action | Version of zizmor, for example `1.33.1`                                                                                                                    |
| `strict_collection` | `true`                | Whether a file that zizmor cannot read fails the job. `false` only warns                                                                                   |
| `code_scanning`     | `true`                | Whether a public repository uploads findings to code scanning. With `false`, the job fails on a finding instead, and needs no `security-events` permission |
| `min_severity`      | `high`                | Lowest severity that fails the job without code scanning. `informational` includes all findings                                                            |

## Configuration

zizmor reports 64-character commit ids as unpinned. If the calling repository has no zizmor configuration, the scan uses [`zizmor.yaml`](zizmor.yaml), which accepts any ref for `siutsin/actions/*`. All other actions still need a commit id.

If the calling repository has its own configuration, or runs zizmor outside this action, add the same rule to its `.github/zizmor.yml`.
