#!/bin/bash
# Copy the Netlify folder into site-publish/.
# Production builds drop the demo pages (scheduler-demo.html, admin-demo.html).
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
  rm -f "$DEST/scheduler-demo.html" "$DEST/admin-demo.html"
  echo "production publish dir: $DEST (demo pages removed)"
else
  echo "preview/dev publish dir: $DEST (demo page kept; remote writes stay off unless the live hostname is used)"
fi
