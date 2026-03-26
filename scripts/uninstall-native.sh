#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root."
  exit 1
fi

SERVICE_FILE="/etc/systemd/system/amnezia-wg-easy.service"
INSTALL_DIR="/opt/amnezia-wg-easy"

systemctl disable --now amnezia-wg-easy.service 2>/dev/null || true
rm -f "${SERVICE_FILE}"
systemctl daemon-reload

rm -rf "${INSTALL_DIR}"

echo "Native service removed. Configs under /etc/wireguard were kept."
