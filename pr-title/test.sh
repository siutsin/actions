#!/usr/bin/env bash
# Table test for check.sh.
set -euo pipefail
cd "$(dirname "$0")"

failed=0
expect() {
  local want="$1" title="$2" got=pass
  TITLE="$title" ./check.sh >/dev/null || got=fail
  if [ "$got" != "$want" ]; then
    echo "want $want, got $got: '$title'"
    failed=1
  fi
}

expect pass 'chore: add project baseline'
expect pass 'chore(deps): update module golang.org/x/text to v0.46.0'
expect pass 'feat!: drop old input'
expect pass 'fix(api/v1)!: rename field'
expect fail ''
expect fail 'Configure Renovate'
expect fail 'Feat: wrong case'
expect fail 'feature: unknown type'
expect fail 'feat:no space'
expect fail 'feat: '
expect fail 'feat(): empty scope'

exit "$failed"
