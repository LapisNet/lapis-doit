#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
PORT="${1:-8080}"
if command -v python3 >/dev/null 2>&1; then
  exec python3 -m http.server "$PORT"
fi
exec python -m http.server "$PORT"
