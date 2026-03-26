#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root."
  exit 1
fi

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_SRC_DIR="${REPO_DIR}/src"
INSTALL_DIR="/opt/amnezia-wg-easy"
SERVICE_NAME="amnezia-wg-easy.service"
BACKUP_DIR="/var/backups/amnezia-wg-easy"
TIMESTAMP="$(date +%Y%m%d-%H%M%S)"

mkdir -p "${BACKUP_DIR}"

if [[ -d "${INSTALL_DIR}" ]]; then
  tar -czf "${BACKUP_DIR}/app-${TIMESTAMP}.tar.gz" -C "${INSTALL_DIR}" .
fi

if command -v apt-get >/dev/null 2>&1; then
  apt-get update
  apt-get install -y dkms iptables amneziawg amneziawg-tools
elif command -v dnf >/dev/null 2>&1; then
  dnf install -y dkms iptables amneziawg-dkms amneziawg-tools
else
  echo "Unsupported package manager. Update amneziawg packages manually."
  exit 1
fi

modprobe amneziawg || true

mkdir -p "${INSTALL_DIR}"
rm -rf "${INSTALL_DIR:?}/"*
cp -a "${APP_SRC_DIR}/." "${INSTALL_DIR}/"

cd "${INSTALL_DIR}"
npm ci --omit=dev

systemctl daemon-reload
systemctl restart "${SERVICE_NAME}"
systemctl --no-pager --full status "${SERVICE_NAME}" || true

echo "Update completed."
echo "Backup path: ${BACKUP_DIR}/app-${TIMESTAMP}.tar.gz"
