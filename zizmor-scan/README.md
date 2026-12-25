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
      - uses: siutsin/actions/zizmor-scan@<commit sha> # v1.0.0
```

A public repository gets the findings in code scanning, as the check `zizmor`. A private one has no code scanning on a personal account, so the job fails on a high severity finding instead.
