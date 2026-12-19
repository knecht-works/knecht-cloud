#!/usr/bin/env bash
# Runs a code-blind design, text and UX review on the captured screenshots and writes
# <out-dir>/blind-findings.json. The reviewer only sees DESIGN.md and the screenshots, never code.
# Usage: blind-review.sh <out-dir> <scope> [rel-png-path...]
set -euo pipefail

OUT="$(cd "${1:?usage: blind-review.sh <out-dir> <scope> [rel-png-path...]}" && pwd)"
SCOPE="${2:?scope description missing}"
shift 2
MODEL="${UI_REVIEW_MODEL:-opencode/gpt-6.3-astra}"
export PATH="$HOME/.opencode/bin:$PATH"
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

HAS_DESIGN=0
if [ -f "$REPO_ROOT/DESIGN.md" ]; then
  cp "$REPO_ROOT/DESIGN.md" "$TMP/DESIGN.md"
  HAS_DESIGN=1
fi

SHOTS=()
if [ "$#" -gt 0 ]; then
  for rel in "$@"; do
    [ -f "$OUT/$rel" ] && SHOTS+=("$rel")
  done
else
  for sub in before after; do
    [ -d "$OUT/$sub" ] || continue
    while IFS= read -r f; do
      SHOTS+=("${f#"$OUT/"}")
    done < <(find "$OUT/$sub" -maxdepth 1 -type f -name '*.png' ! -name 'error.png' | sort)
  done
fi

if [ "${#SHOTS[@]}" -eq 0 ]; then
  echo '[]' > "$OUT/blind-findings.json"
  echo "blind-review: no screenshots to inspect"
  exit 0
fi

for rel in "${SHOTS[@]}"; do
  mkdir -p "$TMP/shots/$(dirname "$rel")"
  cp "$OUT/$rel" "$TMP/shots/$rel"
done

SHOT_LIST="$(printf -- '- shots/%s\n' "${SHOTS[@]}")"
DESIGN_NOTE=""
[ "$HAS_DESIGN" = 1 ] && DESIGN_NOTE="First read DESIGN.md in this directory. "

PROMPT="$(cat <<EOF
You are a blind UI, design, text and UX reviewer for the Knecht dashboard. You have NO access to source code — judge ONLY what a developer who barely knows Knecht sees in the screenshots.

Scope of this change: $SCOPE

${DESIGN_NOTE}Read EACH screenshot individually with Read (never stitch or resize images into collages):
$SHOT_LIST

Focus ONLY on the area changed in Scope (compare after/ against before/ when a matching before/ shot exists). Ignore pre-existing UI outside the changed area.

Review across three lenses:
1. Design: alignment, spacing, dividers, button prominence (solid vs subtle across the whole page) and consistency with DESIGN.md and neighboring elements. Decorative text or elements that add noise should go.
2. Text: every visible label, button, hint, progress text or error in the changed area must be short, concrete, unambiguous and non-redundant (flag unclear button labels or wordy copy; quote it and suggest a better version). Side-by-side cards should take roughly equal text height.
3. UX: as a first-time user with no code knowledge, flag confusing states, oddly placed controls (e.g. search, actions), rarely needed controls shown too prominently, or illogical flows.

Do not invent findings to fill the list: if the changed UI is clean, write [].
Write valid JSON to blind-findings.json in the current directory: an array of objects with keys:
- "severity": "major" (hurts the user: unreadable, broken, misleading, blocks interaction, ambiguous destructive action) or "minor" (everything else)
- "category": "design" | "text" | "ux"
- "title": short sentence
- "detail": 1-3 concrete sentences naming what you see in the screenshot and how to fix it
- "screenshot": path relative to shots/ (e.g. "after/overview.png")
EOF
)"

(
  cd "$TMP"
  timeout 300 opencode run --archived --auto -m "$MODEL" "$PROMPT" < /dev/null > "$OUT/blind-review.log" 2>&1 || true
)

if [ -f "$TMP/blind-findings.json" ] && node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$TMP/blind-findings.json" 2>/dev/null; then
  cp "$TMP/blind-findings.json" "$OUT/blind-findings.json"
else
  echo '[]' > "$OUT/blind-findings.json"
  echo "blind-review: no valid blind-findings.json produced (see blind-review.log)" >&2
  exit 1
fi

echo "blind-review: wrote $(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).length)' "$OUT/blind-findings.json") findings to $OUT/blind-findings.json"
