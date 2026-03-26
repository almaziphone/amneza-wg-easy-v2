# Native Install/Update Instructions

This document describes host-native deployment without Docker protocol base.

## Initial install

1. Clone/update repository on server.
1. Set execute bit for installer:

```bash
chmod +x ./scripts/install-native.sh
```

1. Run installer:

```bash
sudo ./scripts/install-native.sh
```

1. Configure environment:

```bash
sudo nano /etc/amnezia-wg-easy.env
```

Required fields:

- `WG_HOST`
- `PASSWORD`

Recommended:

- `WG_INTERFACE=wg0` or `awg0`
- AWG 2.0 parameters (`S3`, `S4`, `H1-H4`, `I1-I5`)

1. Restart service:

```bash
sudo systemctl restart amnezia-wg-easy.service
```

## Regular update

1. Pull latest code in repository.
1. Run update script:

```bash
chmod +x ./scripts/update-native.sh
sudo ./scripts/update-native.sh
```

What script does:

- Creates app backup in `/var/backups/amnezia-wg-easy`
- Updates protocol packages (`amneziawg*`)
- Redeploys app files to `/opt/amnezia-wg-easy`
- Installs npm production dependencies
- Restarts `amnezia-wg-easy.service`

## Health checks

```bash
sudo systemctl status amnezia-wg-easy.service
sudo journalctl -u amnezia-wg-easy.service -n 100 --no-pager
```

## Rollback

1. Stop service:

```bash
sudo systemctl stop amnezia-wg-easy.service
```

1. Restore app from backup:

```bash
sudo rm -rf /opt/amnezia-wg-easy/*
sudo tar -xzf /var/backups/amnezia-wg-easy/app-YYYYMMDD-HHMMSS.tar.gz -C /opt/amnezia-wg-easy
```

1. Start service:

```bash
sudo systemctl start amnezia-wg-easy.service
```
