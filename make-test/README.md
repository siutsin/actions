# make-test

Checks out the repository, installs the tools from `mise.toml` and runs `make test`.

## Usage

```yaml
name: Test

on:
  push:
    branches: [main, master]
  pull_request:

permissions: {}

jobs:
  test:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: siutsin/actions/make-test@<commit sha> # v1.0.0
```

The repository needs a `Makefile` with a `test` target.
