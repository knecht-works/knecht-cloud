#!/usr/bin/env bash
# Unresolved review threads of a PR, and resolving one after its fix is pushed.
#   bash scripts/pr-threads.sh list <pr>
#   bash scripts/pr-threads.sh resolve <threadId>
set -euo pipefail
case "${1:-}" in
  list)
    gh api graphql -F pr="${2:?pr number}" -f query='
      query($pr: Int!) { repository(owner: "knecht-works", name: "knecht-cloud") { pullRequest(number: $pr) {
        reviewThreads(first: 100) { nodes { id isResolved isOutdated path line
          comments(first: 1) { nodes { author { login } body } } } } } } }' \
      --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)
        | "\(.id)  \(.path):\(.line // "outdated")  @\(.comments.nodes[0].author.login)\n\(.comments.nodes[0].body | .[0:600])\n"'
    ;;
  resolve)
    gh api graphql -f id="${2:?thread id}" -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }' --jq '.data.resolveReviewThread.thread.isResolved'
    ;;
  *) echo "usage: pr-threads.sh list <pr> | resolve <threadId>" >&2; exit 1 ;;
esac
