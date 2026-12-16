#!/usr/bin/env bash
# Sign the Tauri Android release APK with our release keystore.
# Tauri's CLI produces an unsigned APK; this aligns + signs + verifies it.
#
# Usage:
#   ANDROID_KEYSTORE_PATH=/path/to.keystore \
#   ANDROID_KEYSTORE_PASSWORD=... ANDROID_KEY_PASSWORD=... ANDROID_KEY_ALIAS=companyworkspace \
#   ANDROID_SDK=$HOME/Library/Android/sdk \
#   ./scripts/sign-android.sh [unsigned.apk] [output.apk]
set -euo pipefail

UNSIGNED="${1:-src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk}"
OUT="${2:-$HOME/Desktop/CompanyWorkspace-Desktop/Android/Company Workspace_1.0.0_universal.apk}"
SDK="${ANDROID_SDK:-$HOME/Library/Android/sdk}"
BT="$(ls -d "$SDK"/build-tools/*/ | sort -V | tail -1)"
KS="${ANDROID_KEYSTORE_PATH:?set ANDROID_KEYSTORE_PATH}"
ALIAS="${ANDROID_KEY_ALIAS:-companyworkspace}"

ALIGNED="$(mktemp -t cw-aligned-XXXXXX.apk)"
trap 'rm -f "$ALIGNED"' EXIT
"$BT/zipalign" -p -f 4 "$UNSIGNED" "$ALIGNED"
"$BT/apksigner" sign \
  --ks "$KS" \
  --ks-pass env:ANDROID_KEYSTORE_PASSWORD \
  --key-pass env:ANDROID_KEY_PASSWORD \
  --ks-key-alias "$ALIAS" \
  --out "$OUT" "$ALIGNED"
"$BT/apksigner" verify --print-certs "$OUT" | head -3
echo "Signed APK: $OUT"
