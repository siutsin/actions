# setup-mise

Installs [mise](https://mise.jdx.dev) and the tools in the `mise.toml` of the repository. Later steps can use the tools by name.

## Usage

```yaml
    steps:
      - uses: actions/checkout@<commit sha> # v7.0.1
        with:
          persist-credentials: false
      - uses: siutsin/actions/setup-mise@<commit sha> # setup-mise/v1.1.0
      - run: make test
```

Check out the repository first. The runner must be Linux on x64 or arm64, and have `gh`. GitHub-hosted Linux runners do. The action downloads mise from its GitHub release and checks the signature before it runs.

## Inputs

| Input          | Default               | Description                                                                                               |
|----------------|-----------------------|-----------------------------------------------------------------------------------------------------------|
| `install_args` | None                  | Arguments for `mise install`, such as tool names or `--locked`. Without it, the action installs all tools |
| `version`      | Version of the action | Version of mise, for example `2026.12.18`                                                                 |
| `github_token` | `github.token`        | Token for downloads. It must not be empty, because `gh` needs one                                         |

It does not cache the tools, and it does not export the `[env]` section of `mise.toml`.
