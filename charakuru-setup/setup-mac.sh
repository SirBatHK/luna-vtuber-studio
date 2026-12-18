#!/usr/bin/env bash
set -euo pipefail

echo "=========================================="
echo "  Charakuru v2.0.0 Quick Setup (macOS)"
echo "=========================================="

INSTALL_DIR="${HOME}/charakuru"
RELEASE_URL="https://github.com/nanocle/Charakuru/releases/download/v2.0.0/charakuru-2.0.0-2026-12-06T10-31-10-566Z.zip"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CHARACTER_IMG="${SCRIPT_DIR}/../assets/luna_source.jpg"

# 1. Check Node.js 22+
if ! command -v node >/dev/null 2>&1; then
  echo "[!] Node.js 22+ is required. Install via: brew install node@22"
  exit 1
fi
NODE_MAJOR=$(node -v | sed 's/^v//' | cut -d. -f1)
if [ "${NODE_MAJOR}" -lt 22 ]; then
  echo "[!] Found Node.js $(node -v), but Charakuru requires Node.js 22+."
  exit 1
fi
echo "[OK] Node.js $(node -v)"

# 2. Check Blender 5.2+
BLENDER_BIN="${BLENDER:-/Applications/Blender.app/Contents/MacOS/Blender}"
if [ -x "${BLENDER_BIN}" ]; then
  echo "[OK] Found Blender: $(${BLENDER_BIN} --version | head -n 1)"
else
  echo "[!] Blender 5.2+ not found at ${BLENDER_BIN}."
  echo "    Download Blender 5.2+ from https://www.blender.org/download/"
  echo "    and install the VRM Add-on for Blender: https://vrm-addon-for-blender.info/"
fi

# 3. Download & extract Charakuru v2.0.0 outside iCloud/synced folders
if [ ! -f "${INSTALL_DIR}/server.mjs" ]; then
  echo "[*] Downloading Charakuru v2.0.0 to ${INSTALL_DIR}..."
  mkdir -p "${INSTALL_DIR}"
  TMP_ZIP="/tmp/charakuru-2.0.0.zip"
  curl -L -o "${TMP_ZIP}" "${RELEASE_URL}"
  unzip -q -o "${TMP_ZIP}" -d "${INSTALL_DIR}"
  rm -f "${TMP_ZIP}"
  SUBDIR=$(find "${INSTALL_DIR}" -maxdepth 1 -type d -name "charakuru-*" | head -n 1 || true)
  if [ -n "${SUBDIR}" ]; then
    mv "${SUBDIR}"/* "${INSTALL_DIR}/"
    mv "${SUBDIR}"/.[!.]* "${INSTALL_DIR}/" 2>/dev/null || true
    rmdir "${SUBDIR}"
  fi
  echo "[OK] Charakuru v2.0.0 installed at ${INSTALL_DIR}"
else
  echo "[OK] Charakuru already installed at ${INSTALL_DIR}"
fi

# 4. Copy generated anime character sheet for easy loading
if [ -f "${CHARACTER_IMG}" ]; then
  cp "${CHARACTER_IMG}" "${INSTALL_DIR}/luna_source.jpg"
  echo "[OK] Copied generated anime character image to: ${INSTALL_DIR}/luna_source.jpg"
fi

echo ""
echo "Next steps:"
echo "  1. Sign in to Tripo Studio MCP in Claude Code or Codex (see ${INSTALL_DIR}/docs/setup-claude.md or setup-codex.md)."
echo "  2. In the browser app (http://127.0.0.1:8766/app/), click 'New' and load: ${INSTALL_DIR}/luna_source.jpg"
echo "  3. Paste the contents of features-to-keep.txt into 'Features to keep'."
echo "  4. Once finished, click 'Export VRM' and drop the exported .vrm into Luna VTuber Studio!"
echo ""
echo "Starting Charakuru app..."
cd "${INSTALL_DIR}"
npm start
