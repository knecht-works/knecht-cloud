# Knecht Cloud

A dashboard to build software factories for your team and around your tools.

## A note

I like ambitious ideas, simple systems, and software that feels obvious. Do not preserve complexity just because it already exists. 
Do not introduce machinery because it looks architecturally impressive. Understand the real constraint, then fight for the smallest 
model that makes the correct behavior unsurprising.

Channel both "measure twice, cut once" and "yagni". Fight scope creep. Try to honor the dev's intent in both a minimal and realistic fashion.

## Commits

Use Conventional commits. feat/fix subjects are written for users in the changelog by a script. Commits should contain one full change. If you work not on main or in a release branch and 
there is user feedback to a committed change squash it into this commit. Internal work should not use `fix` or `feat` because this would lead to bloat in the changelog. Breaking changes should use `feat!:` / `fix!:`.

Never put pull requests into a GitHub stack. Pass `stack: false` when you create one with T3 Code.

## Comments

Don't use comments by default. A comment must say something the code cannot. Comments are only allowed when there is a non-obvious why, kept to one or two lines, placed where the reader 
would otherwise be confused.

## Design

Read [DESIGN.md](DESIGN.md) before you touch any UI. If you are done with the feature, test it in a browser on different viewports and check if everything seems to fit into the design.

## Tests

Don't mock things by default. Try to come up with clever ways to test features not the code. Write tests that don't break on code change but on behavior change that will break things.

While you work, run only the test files that cover what you changed: `grep -rl "daemon/gc'" test/unit test/engine | xargs -r npx vitest run`. Not `--changed` or `related`, they find no tests here.
Run lint, typecheck and the full suite once before you push, not all at the same time: a devbox has too little memory for that. Write the output to a file and search that instead of running
the suite again.

## Fix Root Causes

When reviews keep finding bugs in the same area, stop patching. Find the pattern that produces them and fix that instead. This codebase has to scale.
