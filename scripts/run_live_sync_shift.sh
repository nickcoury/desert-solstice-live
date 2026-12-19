#!/usr/bin/env bash
set -euo pipefail

MAX_SECONDS="${1:-18000}"
INTERVAL_SECONDS="${2:-45}"
RACE_START_EPOCH="${RACE_START_EPOCH:-$(date -u -d '2026-12-19T14:45:00Z' +%s)}"
RACE_END_EPOCH="${RACE_END_EPOCH:-$(date -u -d '2026-12-20T16:30:00Z' +%s)}"

START_TS="$(date -u +%s)"

mkdir -p repo-live/live
if [ ! -d repo-live/.git ]; then
  git -C repo-live init -b live-data
  git -C repo-live remote add origin "https://x-access-token:${GITHUB_TOKEN}@github.com/${GITHUB_REPOSITORY}.git"
fi
git -C repo-live config user.name "github-actions[bot]"
git -C repo-live config user.email "github-actions[bot]@users.noreply.github.com"

iteration=0
while true; do
  iteration=$((iteration + 1))
  NOW="$(date -u +%s)"
  echo "[shift iter=${iteration} $(date -u +%Y-%m-%dT%H:%M:%SZ)] Fetching desert_solstice-2026..."

  if python3 repo-main/scripts/fetch_aravaipa_live.py \
    --slug desert_solstice-2026 \
    --out repo-live/live/desert_solstice-2026.json \
    --only-if-changed; then
    git -C repo-live add live/desert_solstice-2026.json
    if git -C repo-live diff --cached --quiet; then
      echo "No lap changes detected; skipping push."
    else
      MSG="Sync desert_solstice-2026 live laps ($(date -u +%Y-%m-%dT%H:%M:%SZ))"
      if git -C repo-live rev-parse --verify HEAD >/dev/null 2>&1; then
        git -C repo-live commit --amend --reset-author -m "$MSG"
      else
        git -C repo-live commit -m "$MSG"
      fi
      git -C repo-live push --force origin HEAD:live-data || echo "Push failed; will retry next cycle."
    fi
  else
    echo "Fetch failed; will retry next cycle."
  fi

  NOW="$(date -u +%s)"
  if [ "$NOW" -lt "$RACE_START_EPOCH" ] || [ "$NOW" -gt "$RACE_END_EPOCH" ]; then
    echo "Outside active race window; exiting shift cleanly after 1 sync."
    break
  fi
  if [ $((NOW - START_TS)) -ge "$MAX_SECONDS" ]; then
    echo "Shift duration (${MAX_SECONDS}s) reached; handing off to next shift."
    break
  fi
  sleep "$INTERVAL_SECONDS"
done
