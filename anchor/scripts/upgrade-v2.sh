#!/usr/bin/env bash
set -euo pipefail

# ZNR402 v2 Upgrade Helper (Devnet default, pass --mainnet for Mainnet)
# Extends ProgramData if the compiled .so exceeds current allocation, then upgrades atomically.

CLUSTER="devnet"
SOLANA_URL="https://api.devnet.solana.com"
if [[ "${1:-}" == "--mainnet" ]]; then
  CLUSTER="mainnet"
  SOLANA_URL="${SOLANA_MAINNET_RPC_URL:-https://api.mainnet-beta.solana.com}"
fi

PROGRAM_ID="3LPrRgo2DqCa7BC3aBBn37QRMHURofcpY2svJ2H5LUWB"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANCHOR_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${ANCHOR_DIR}"
echo "[znr402] Building SBF binary and IDL in ${ANCHOR_DIR}..."
anchor build

SO_PATH="${ANCHOR_DIR}/target/deploy/znr402.so"
SO_BYTES=$(wc -c < "${SO_PATH}" | tr -d ' ')
echo "[znr402] Compiled znr402.so size: ${SO_BYTES} bytes"

if solana program show "${PROGRAM_ID}" --url "${SOLANA_URL}" >/dev/null 2>&1; then
  CURRENT_BYTES=$(solana program show "${PROGRAM_ID}" --url "${SOLANA_URL}" | awk '/Data Length:/ {print $3}')
  REQUIRED_BYTES=$((SO_BYTES + 4096))
  if [[ -n "${CURRENT_BYTES}" && "${REQUIRED_BYTES}" -gt "${CURRENT_BYTES}" ]]; then
    EXTEND_BY=$((REQUIRED_BYTES - CURRENT_BYTES))
    echo "[znr402] Extending ProgramData on ${CLUSTER} by ${EXTEND_BY} bytes..."
    solana program extend "${PROGRAM_ID}" "${EXTEND_BY}" --url "${SOLANA_URL}"
  fi
  echo "[znr402] Upgrading ${PROGRAM_ID} on ${CLUSTER}..."
  anchor upgrade "${SO_PATH}" --program-id "${PROGRAM_ID}" --provider.cluster "${CLUSTER}"
else
  echo "[znr402] Program not yet deployed on ${CLUSTER}; run 'anchor deploy --provider.cluster ${CLUSTER}' with your program keypair."
  exit 1
fi

solana program show "${PROGRAM_ID}" --url "${SOLANA_URL}"
echo "[znr402] Upgrade complete on ${CLUSTER}."
