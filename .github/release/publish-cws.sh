#!/usr/bin/env bash
# Uploads and submits fastmark-extension-cws-<VERSION>.crx to Chrome Web Store
# using the Chrome Web Store API v2 (modeled after anomalyco/browse). CRX
# packages are signed with CRX_PRIVATE_KEY and uploaded with the raw CRX
# headers required by Verified CRX Uploads.
#
# Required env vars:
#   CWS_PUBLISHER_ID, CWS_ITEM_ID (repo variables)
#   FASTMARK_VERSION (e.g. 1.0.0)
#
# Authentication uses CWS_SERVICE_ACCOUNT_JSON (service account key JSON,
# preferred) or CWS_CLIENT_ID + CWS_CLIENT_SECRET + CWS_REFRESH_TOKEN (OAuth
# refresh-token fallback).
set -euo pipefail

ZIP="${1:?usage: publish-cws.sh <cws-extension.crx>}"
[ -f "$ZIP" ] || { echo "missing zip: $ZIP" >&2; exit 1; }

HAS_SERVICE_ACCOUNT=""
HAS_OAUTH=""
if [ -n "${CWS_SERVICE_ACCOUNT_JSON:-}" ]; then
  HAS_SERVICE_ACCOUNT=1
fi
if [ -n "${CWS_CLIENT_ID:-}" ] && [ -n "${CWS_CLIENT_SECRET:-}" ] && [ -n "${CWS_REFRESH_TOKEN:-}" ]; then
  HAS_OAUTH=1
fi

if [ -z "${CWS_PUBLISHER_ID:-}" ] || [ -z "${CWS_ITEM_ID:-}" ] || \
   { [ -z "$HAS_SERVICE_ACCOUNT" ] && [ -z "$HAS_OAUTH" ]; }; then
  echo "CWS credentials not configured; skipping Chrome Web Store upload."
  exit 0
fi

API="https://chromewebstore.googleapis.com"
ITEM="publishers/${CWS_PUBLISHER_ID}/items/${CWS_ITEM_ID}"
KEY_FILE=""
cleanup() {
  if [ -n "$KEY_FILE" ]; then rm -f "$KEY_FILE"; fi
}
trap cleanup EXIT

b64url() {
  openssl base64 -A | tr '+/' '-_' | tr -d '='
}

service_account_access_token() {
  local sa="$CWS_SERVICE_ACCOUNT_JSON"
  if ! printf '%s' "$sa" | jq -e 'type == "object" and (.client_email | type == "string") and (.private_key | type == "string")' >/dev/null 2>&1; then
    echo "CWS_SERVICE_ACCOUNT_JSON is not a valid service account key JSON" >&2
    return 1
  fi

  local email token_uri now exp header payload signature assertion response
  email="$(printf '%s' "$sa" | jq -r '.client_email')"
  token_uri="$(printf '%s' "$sa" | jq -r '.token_uri // "https://oauth2.googleapis.com/token"')"
  now="$(date +%s)"
  exp="$((now + 3600))"

  KEY_FILE="$(mktemp)"
  chmod 600 "$KEY_FILE"
  printf '%s' "$sa" | jq -r '.private_key' > "$KEY_FILE"

  header="$(printf '%s' '{"alg":"RS256","typ":"JWT"}' | b64url)"
  payload="$(jq -cn \
    --arg iss "$email" \
    --arg scope "https://www.googleapis.com/auth/chromewebstore" \
    --arg aud "$token_uri" \
    --argjson iat "$now" \
    --argjson exp "$exp" \
    '{iss: $iss, scope: $scope, aud: $aud, iat: $iat, exp: $exp}' | b64url)"
  signature="$(printf '%s' "${header}.${payload}" | openssl dgst -sha256 -sign "$KEY_FILE" | b64url)"
  rm -f "$KEY_FILE"
  KEY_FILE=""
  assertion="${header}.${payload}.${signature}"

  if ! response="$(curl -fsSL -X POST "$token_uri" \
    --data-urlencode "grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer" \
    --data-urlencode "assertion=${assertion}")"; then
    echo "failed to get Google OAuth access token from service account" >&2
    return 1
  fi
  printf '%s' "$response" | jq -r '.access_token // empty'
}

if [ -n "$HAS_SERVICE_ACCOUNT" ]; then
  TOKEN="$(service_account_access_token)" || { echo "failed to get Google OAuth access token" >&2; exit 1; }
  [ -n "$TOKEN" ] || { echo "failed to get Google OAuth access token" >&2; exit 1; }
else
  TOKEN="$(curl -fsSL -X POST https://oauth2.googleapis.com/token \
    -d "client_id=${CWS_CLIENT_ID}" \
    -d "client_secret=${CWS_CLIENT_SECRET}" \
    -d "refresh_token=${CWS_REFRESH_TOKEN}" \
    -d "grant_type=refresh_token" | jq -r '.access_token // empty')"
  [ -n "$TOKEN" ] || { echo "failed to get Google OAuth access token" >&2; exit 1; }
fi

call() {
  local method="$1" url="$2"; shift 2
  curl -fsSL -X "$method" "$url" -H "Authorization: Bearer ${TOKEN}" "$@"
}

STATUS="$(call GET "${API}/v2/${ITEM}:fetchStatus")"
PUBLISHED="$(jq -r '.publishedItemRevisionStatus.distributionChannels[0].crxVersion // empty' <<< "$STATUS")"
PENDING_STATE="$(jq -r '.submittedItemRevisionStatus | select(.state == "PENDING_REVIEW" or .state == "STAGED") | .state // empty' <<< "$STATUS")"
PENDING_VER="$(jq -r '.submittedItemRevisionStatus.distributionChannels[0].crxVersion // empty' <<< "$STATUS")"

if [ "$PUBLISHED" = "$FASTMARK_VERSION" ] || { [ -n "$PENDING_STATE" ] && [ "$PENDING_VER" = "$FASTMARK_VERSION" ]; }; then
  echo "Chrome Web Store already has version ${FASTMARK_VERSION}; skipping upload."
  exit 0
fi

if [ -n "$PENDING_STATE" ]; then
  echo "Cancelling previous ${PENDING_STATE} submission (${PENDING_VER:-unknown})..."
  call POST "${API}/v2/${ITEM}:cancelSubmission" > /dev/null
fi

echo "Uploading $(basename "$ZIP") (${FASTMARK_VERSION}) to ${ITEM}..."
case "$ZIP" in
  *.crx|*.CRX)
    [ "$(head -c 4 "$ZIP")" = "Cr24" ] || { echo "not a CRX package: $ZIP" >&2; exit 1; }
    UPLOADED="$(call POST "${API}/upload/v2/${ITEM}:upload" \
      -H "Content-Type: application/octet-stream" \
      -H "X-Goog-Upload-Protocol: raw" \
      -H "X-Goog-Upload-File-Name: $(basename "$ZIP")" \
      --data-binary "@${ZIP}")"
    ;;
  *)
    UPLOADED="$(call POST "${API}/upload/v2/${ITEM}:upload" \
      -H "Content-Type: application/zip" \
      --data-binary "@${ZIP}")"
    ;;
esac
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
