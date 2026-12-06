---
name: pr
description: Bring the current branch to a reviewed, mergeable PR against the release branch: rebase, squash, checks, push, work in the bot reviews until they are clean, then hand over a short test plan. Use when the user asks for a PR, to rebase on the release branch, to clean up commits, or to work in review comments.
---

# PR routine

Do all steps without asking in between. Stop and ask only if a rebase conflict needs a product decision, or the working tree has changes that are not yours.

1. **Base.** The release branch the user named, else the newest one:
   `git fetch -q origin && git branch -r --list 'origin/releases/v*' --sort=-v:refname | head -1`.
   Rebase the current branch onto it: `git rebase origin/releases/vX.Y.Z`.

2. **Commits.** One commit per visible change. Follow-up fixes to a commit of this branch become fixups and are squashed in:
   `git commit --fixup=<sha>` then `GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash origin/releases/vX.Y.Z`.
   Nothing under `docs/adr/` in the branch diff (`git diff --stat origin/releases/vX.Y.Z...`); move it to its own commit outside the PR.

3. **Checks.** `npm run lint && npm run typecheck && npm test`. Fix failures before pushing.

4. **Push.** `git push --force-with-lease -u origin HEAD`. Open the PR if there is none: `gh pr create --base releases/vX.Y.Z` with the feat/fix subject as title and a body that says what changes for the user.

5. **Reviews.** Wait until the `Claude Code Review` check of the new head has finished, then `bash scripts/pr-threads.sh list <pr>`. For each thread:
   - valid: fix it as a fixup commit (step 2),
   - not valid: reply on the thread with one sentence why (`gh api repos/knecht-works/knecht-cloud/pulls/<pr>/comments/<commentId>/replies -f body=...`).
   Run checks, push, then `bash scripts/pr-threads.sh resolve <threadId>` for every handled thread. Repeat until a review round adds no new valid finding (at most three rounds, then report what is left).

6. **Hand over.** If the user wants to try it and their main checkout is clean, check the branch out there. Reply with the PR link, what the reviews changed, and a manual test plan of at most three steps.
