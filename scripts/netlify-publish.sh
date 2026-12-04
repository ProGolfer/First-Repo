#!/bin/bash
# Copy the Netlify folder into site-publish/.
# Production builds drop scheduler-demo.html (the pretend-clock demo).
# Preview / default builds keep the demo. Remote database writes stay off on
# any preview hostname even if the demo is present.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/netlify"
DEST="$ROOT/site-publish"
rm -rf "$DEST"
mkdir -p "$DEST"
cp -a "$SRC/." "$DEST/"
MODE="${MGC_PUBLISH_MODE:-${CONTEXT:-}}"
if [ "$MODE" = "production" ]; then
  rm -f "$DEST/scheduler-demo.html"
  echo "production publish dir: $DEST (scheduler-demo.html removed)"
else
  echo "preview/dev publish dir: $DEST (demo page kept; remote writes stay off unless the live hostname is used)"
fi
