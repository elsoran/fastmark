#!/usr/bin/env bash
# Uploads and submits fastmark-extension-cws-<VERSION>.zip to Chrome Web Store
# using the Chrome Web Store API v2 (modeled after anomalyco/browse).
#
# Required env vars:
#   CWS_PUBLISHER_ID, CWS_ITEM_ID (repo variables)
#   CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN (repo secrets)
#   FASTMARK_VERSION (e.g. 1.0.0)
set -euo pipefail

ZIP="${1:?usage: publish-cws.sh <cws-extension.zip>}"
[ -f "$ZIP" ] || { echo "missing zip: $ZIP" >&2; exit 1; }

if [ -z "${CWS_PUBLISHER_ID:-}" ] || [ -z "${CWS_ITEM_ID:-}" ] || \
   [ -z "${CWS_CLIENT_ID:-}" ] || [ -z "${CWS_CLIENT_SECRET:-}" ] || [ -z "${CWS_REFRESH_TOKEN:-}" ]; then
  echo "CWS credentials not configured; skipping Chrome Web Store upload."
  exit 0
fi

API="https://chromewebstore.googleapis.com"
ITEM="publishers/${CWS_PUBLISHER_ID}/items/${CWS_ITEM_ID}"

TOKEN="$(curl -fsSL -X POST https://oauth2.googleapis.com/token \
  -d "client_id=${CWS_CLIENT_ID}" \
  -d "client_secret=${CWS_CLIENT_SECRET}" \
  -d "refresh_token=${CWS_REFRESH_TOKEN}" \
  -d "grant_type=refresh_token" | jq -r '.access_token // empty')"
[ -n "$TOKEN" ] || { echo "failed to get Google OAuth access token" >&2; exit 1; }

call() {
  local method="$1" url="$2"; shift 2
  curl -fsSL -X "$method" "$url" -H "Authorization: Bearer ${TOKEN}" "$@"
}

STATUS="$(call GET "${API}/v2/${ITEM}:fetchStatus")"
PUBLISHED="$(jq -r '.publishedItemRevisionStatus.distributionChannels[0].crxVersion // empty' <<< "$STATUS")"
PENDING_STATE="$(jq -r '.submittedItemRevisionStatus | select(.state == "PENDING_REVIEW" or .state == "STAGED") | .state // empty' <<< "$STATUS")"
PENDING_VER="$(jq -r '.submittedItemRevisionStatus.distributionChannels[0].crxVersion // empty' <<< "$STATUS")"

if [ "$PUBLISHED" = "$FASTMARK_VERSION" ] || [ "$PENDING_VER" = "$FASTMARK_VERSION" ]; then
  echo "Chrome Web Store already has version ${FASTMARK_VERSION}; skipping upload."
  exit 0
fi

if [ -n "$PENDING_STATE" ]; then
  echo "Cancelling previous ${PENDING_STATE} submission (${PENDING_VER:-unknown})..."
  call POST "${API}/v2/${ITEM}:cancelSubmission" > /dev/null
fi

echo "Uploading $(basename "$ZIP") (${FASTMARK_VERSION}) to ${ITEM}..."
UPLOADED="$(call POST "${API}/upload/v2/${ITEM}:upload" \
  -H "Content-Type: application/zip" \
  --data-binary "@${ZIP}")"
STATE="$(jq -r '.uploadState // empty' <<< "$UPLOADED")"
CRX_VER="$(jq -r '.crxVersion // empty' <<< "$UPLOADED")"

for _ in $(seq 60); do
  [ "$STATE" = "IN_PROGRESS" ] || break
  sleep 5
  CURRENT="$(call GET "${API}/v2/${ITEM}:fetchStatus")"
  STATE="$(jq -r '.lastAsyncUploadState // empty' <<< "$CURRENT")"
done

[ "$STATE" = "SUCCEEDED" ] || { echo "CWS upload ended in state: ${STATE:-unknown}" >&2; exit 1; }
[ -z "$CRX_VER" ] || [ "$CRX_VER" = "$FASTMARK_VERSION" ] || {
  echo "CWS read version ${CRX_VER}, expected ${FASTMARK_VERSION}" >&2
  exit 1
}

RESULT="$(call POST "${API}/v2/${ITEM}:publish" \
  -H "Content-Type: application/json" \
  --data '{"publishType":"DEFAULT_PUBLISH"}')"
PUB_STATE="$(jq -r '.state // "unknown"' <<< "$RESULT")"
case "$PUB_STATE" in
  PENDING_REVIEW|STAGED|PUBLISHED|PUBLISHED_TO_TESTERS)
    echo "Chrome Web Store submitted ${FASTMARK_VERSION}: ${PUB_STATE}"
    ;;
  *)
    echo "Unexpected CWS publish state: ${PUB_STATE}" >&2
    exit 1
    ;;
esac
