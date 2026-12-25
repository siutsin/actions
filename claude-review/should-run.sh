#!/usr/bin/env bash
# Set the output should-run: true for a PR by the repository owner, or for
# @claude written by the owner.
set -euo pipefail

event() { jq -r "($1) // \"\"" "$GITHUB_EVENT_PATH"; }

# $1: object with the author, $2: text to search.
owner_mentions_claude() {
  [ "$(event ".$1.author_association")" = OWNER ] &&
    grep -qiF '@claude' <<<"$(event "$2")"
}

should_run() {
  case "$GITHUB_EVENT_NAME" in
    pull_request)
      [ "$GITHUB_ACTOR" != 'renovate[bot]' ] || return 1
      [ "$(event .pull_request.user.login)" = "$GITHUB_REPOSITORY_OWNER" ] || return 1
      [ "$(event .pull_request.head.repo.full_name)" = "$GITHUB_REPOSITORY" ] || return 1
      # Claude refuses a changed calling workflow, so skip a PR with only that file.
      local files workflow
      files=$(gh api "$(event .pull_request.url)/files" --paginate --jq '.[].filename') || exit 1
      workflow=${GITHUB_WORKFLOW_REF#"$GITHUB_REPOSITORY/"}
      grep -Fqvx "${workflow%%@*}" <<<"$files"
      ;;
    pull_request_review_comment) owner_mentions_claude comment .comment.body ;;
    pull_request_review) owner_mentions_claude review .review.body ;;
    issues) owner_mentions_claude issue '.issue.title + " " + .issue.body' ;;
    *) return 1 ;;
  esac
}

if should_run; then result=true; else result=false; fi
echo "should-run=$result" | tee -a "$GITHUB_OUTPUT"
