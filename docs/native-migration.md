# Native Migration Guide

This guide migrates deployment from Docker protocol base to host-native AmneziaWG packages.

## 1) Backup current data

- Backup `/etc/wireguard` (or your mounted config directory).
- Backup `.env` / environment values used by the service.

## 2) Install native stack

```bash
chmod +x ./scripts/install-native.sh
sudo ./scripts/install-native.sh
```

The installer deploys:

- `/opt/amnezia-wg-easy` (application files)
- `/etc/amnezia-wg-easy.env` (runtime env)
- `amnezia-wg-easy.service` (systemd)

## 3) Configure environment

Edit `/etc/amnezia-wg-easy.env`:

- `WG_HOST=<public-host>`
- `PASSWORD=<web-ui-password>`
- `WG_INTERFACE=wg0` (or `awg0`)
- Optional AWG 2.0 options (`S3/S4`, `H1-H4`, `I1-I5`)

Restart:

```bash
sudo systemctl restart amnezia-wg-easy.service
```

## 4) Regenerate client configs after AWG 2.0 migration

After legacy -> AWG 2.0 migration, regenerate client configs in Web UI.
Backend marks legacy clients as requiring regeneration.

## 5) Validate service

```bash
sudo systemctl status amnezia-wg-easy.service
sudo journalctl -u amnezia-wg-easy.service -n 100 --no-pager
```

## Rollback

1. Stop native service: `sudo systemctl disable --now amnezia-wg-easy.service`
2. Restore backup of `/etc/wireguard`.
3. Start previous Docker deployment.
