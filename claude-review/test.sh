#!/usr/bin/env bash
# Table test for should-run.sh, with a fake gh.
set -euo pipefail
cd "$(dirname "$0")"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
printf '#!/bin/sh\n[ -n "$FILES" ] || exit 1\nprintf "%%s\\n" $FILES\n' >"$tmp/gh"
chmod +x "$tmp/gh"

export PATH="$tmp:$PATH" GITHUB_EVENT_PATH="$tmp/event.json" GITHUB_OUTPUT="$tmp/output"
export GITHUB_REPOSITORY=me/repo GITHUB_REPOSITORY_OWNER=me
export GITHUB_WORKFLOW_REF=me/repo/.github/workflows/claude.yaml@refs/pull/1/merge

failed=0
expect() {
  local want="$1" name="$2" got
  printf '%s' "$4" >"$GITHUB_EVENT_PATH"
  : >"$GITHUB_OUTPUT"
  if GITHUB_EVENT_NAME="$3" GITHUB_ACTOR="${ACTOR:-me}" ./should-run.sh >/dev/null 2>&1; then
    got=$(cat "$GITHUB_OUTPUT")
  else
    got=error
  fi
  if [ "${got#should-run=}" != "$want" ]; then
    echo "$name: want $want, got $got"
    failed=1
  fi
}

pr() { printf '{"pull_request":{"url":"u","user":{"login":"%s"},"head":{"repo":{"full_name":"%s"}}}}' "$1" "$2"; }
workflow=.github/workflows/claude.yaml

FILES="$workflow README.md" expect true 'owner PR' pull_request "$(pr me me/repo)"
FILES="$workflow" expect false 'only the calling workflow' pull_request "$(pr me me/repo)"
FILES="$workflow.bak" expect true 'similar file name' pull_request "$(pr me me/repo)"
GITHUB_WORKFLOW_REF=me/repo/.github/workflows/review.yaml@refs/pull/1/merge FILES=.github/workflows/review.yaml \
  expect false 'only a calling workflow with another name' pull_request "$(pr me me/repo)"
FILES=README.md expect false 'other author' pull_request "$(pr you me/repo)"
FILES=README.md expect false 'fork' pull_request "$(pr me me/fork)"
FILES=README.md ACTOR='renovate[bot]' expect false 'Renovate push' pull_request "$(pr me me/repo)"
FILES='' expect error 'file list fails' pull_request "$(pr me me/repo)"
expect true 'owner comment' pull_request_review_comment '{"comment":{"author_association":"OWNER","body":"@Claude why?"}}'
expect false 'comment without mention' pull_request_review_comment '{"comment":{"author_association":"OWNER","body":"why?"}}'
expect false 'comment by other' pull_request_review_comment '{"comment":{"author_association":"NONE","body":"@claude"}}'
expect true 'owner review' pull_request_review '{"review":{"author_association":"OWNER","body":"@claude"}}'
expect false 'review without text' pull_request_review '{"review":{"author_association":"OWNER","body":null}}'
expect true 'issue title' issues '{"issue":{"author_association":"OWNER","title":"@claude","body":null}}'
expect true 'issue body' issues '{"issue":{"author_association":"OWNER","title":"help","body":"@claude"}}'
expect false 'issue by other' issues '{"issue":{"author_association":"NONE","title":"@claude","body":""}}'
expect false 'other event' push '{}'

exit "$failed"
