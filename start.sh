#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
export VTUBER_PORT="${VTUBER_PORT:-8787}"
echo "Starting Luna AI VTuber Studio on http://127.0.0.1:${VTUBER_PORT} ..."
exec python3 backend/server.py
