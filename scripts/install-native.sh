#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo "Run as root."
  exit 1
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${ROOT_DIR}/src"
INSTALL_DIR="/opt/amnezia-wg-easy"
SERVICE_FILE="/etc/systemd/system/amnezia-wg-easy.service"
ENV_FILE="/etc/amnezia-wg-easy.env"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required."
  exit 1
fi

if command -v apt-get >/dev/null 2>&1; then
  apt-get update
  apt-get install -y dkms iptables amneziawg amneziawg-tools
elif command -v dnf >/dev/null 2>&1; then
  dnf install -y dkms iptables amneziawg-dkms amneziawg-tools
else
  echo "Unsupported package manager. Install amneziawg and amneziawg-tools manually."
  exit 1
fi

modprobe amneziawg || true

mkdir -p "${INSTALL_DIR}"
rm -rf "${INSTALL_DIR:?}/"*
cp -a "${APP_DIR}/." "${INSTALL_DIR}/"

cd "${INSTALL_DIR}"
npm ci --omit=dev

if [[ ! -f "${ENV_FILE}" ]]; then
  cat > "${ENV_FILE}" <<'EOF'
WG_PATH=/etc/wireguard/
WG_INTERFACE=wg0
PORT=51821
WEBUI_HOST=0.0.0.0
LANGUAGE=ru
EOF
  chmod 600 "${ENV_FILE}"
fi

cat > "${SERVICE_FILE}" <<EOF
[Unit]
Description=Amnezia WG Easy (native)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=${ENV_FILE}
WorkingDirectory=${INSTALL_DIR}
ExecStart=/usr/bin/node ${INSTALL_DIR}/server.js
Restart=always
RestartSec=3
User=root

[Install]
WantedBy=multi-user.target
EOF

chmod 644 "${SERVICE_FILE}"
systemctl daemon-reload
systemctl enable --now amnezia-wg-easy.service

echo "Native install completed. Service: amnezia-wg-easy.service"
