#!/usr/bin/env bash
# Fail if $TITLE does not follow Conventional Commits.
set -euo pipefail

types='build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test'
pattern="^($types)(\([a-zA-Z0-9._/-]+\))?!?: [^ ]"

if ! [[ "${TITLE:-}" =~ $pattern ]]; then
  echo "::error::PR title must follow Conventional Commits, for example 'ci: add test workflow'"
  exit 1
fi
