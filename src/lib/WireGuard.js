'use strict';

const fs = require('node:fs/promises');
const path = require('path');
const debug = require('debug')('WireGuard');
const crypto = require('node:crypto');
const QRCode = require('qrcode');

const Util = require('./Util');
const ServerError = require('./ServerError');

const {
  WG_PATH,
  WG_HOST,
  WG_PORT,
  WG_INTERFACE,
  WG_MTU,
  WG_DEFAULT_DNS,
  WG_DEFAULT_ADDRESS,
  WG_PERSISTENT_KEEPALIVE,
  WG_ALLOWED_IPS,
  WG_PRE_UP,
  WG_POST_UP,
  WG_PRE_DOWN,
  WG_POST_DOWN,
  JC,
  JMIN,
  JMAX,
  S1,
  S2,
  S3,
  S4,
  H1,
  H2,
  H3,
  H4,
  I1,
  I2,
  I3,
  I4,
  I5,
} = require('../config');

module.exports = class WireGuard {
  __configFileName(ext) {
    return `${WG_INTERFACE}.${ext}`;
  }

  async __detectCommands() {
    if (this.__commandsPromise) return this.__commandsPromise;

    this.__commandsPromise = Promise.resolve().then(async () => {
      const hasAwg = !!(await Util.exec('command -v awg || true', { log: false }));
      const hasAwgQuick = !!(await Util.exec('command -v awg-quick || true', { log: false }));
      const hasWg = !!(await Util.exec('command -v wg || true', { log: false }));
      const hasWgQuick = !!(await Util.exec('command -v wg-quick || true', { log: false }));

      const wgBin = hasAwg ? 'awg' : 'wg';
      const wgQuickBin = hasAwgQuick ? 'awg-quick' : 'wg-quick';
      const mode = hasAwg && hasAwgQuick ? 'awg' : 'wg';

      if ((wgBin === 'wg' && !hasWg) || (wgQuickBin === 'wg-quick' && !hasWgQuick)) {
        throw new Error('WireGuard tools not found on host (expected awg/awg-quick or wg/wg-quick).');
      }

      debug(`Detected VPN command mode=${mode}`);
      return { wgBin, wgQuickBin };
    });

    return this.__commandsPromise;
  }

  __parseRange(value, key) {
    const str = String(value).trim();
    if (/^\d+$/.test(str)) {
      const num = Number(str);
      return { min: num, max: num };
    }
    const match = str.match(/^(\d+)-(\d+)$/);
    if (!match) {
      throw new Error(`Invalid ${key} range format: ${value}`);
    }
    const min = Number(match[1]);
    const max = Number(match[2]);
    if (min > max) {
      throw new Error(`Invalid ${key} range: min > max`);
    }
    return { min, max };
  }

  __rangesOverlap(a, b) {
    return !(a.max < b.min || b.max < a.min);
  }

  __assertAwgConstraints(serverConfig) {
    const s1 = Number(serverConfig.s1);
    const s2 = Number(serverConfig.s2);
    const s3 = Number(serverConfig.s3);
    const s4 = Number(serverConfig.s4);

    if (s1 + 56 === s2 || s2 + 56 === s1) {
      throw new Error('Invalid S1/S2: protocol requires S1 + 56 != S2 and S2 + 56 != S1');
    }
    if (s3 + 56 === s4 || s4 + 56 === s3) {
      throw new Error('Invalid S3/S4: protocol requires S3 + 56 != S4 and S4 + 56 != S3');
    }

    const r1 = this.__parseRange(serverConfig.h1, 'H1');
    const r2 = this.__parseRange(serverConfig.h2, 'H2');
    const r3 = this.__parseRange(serverConfig.h3, 'H3');
    const r4 = this.__parseRange(serverConfig.h4, 'H4');

    const pairs = [[r1, r2], [r1, r3], [r1, r4], [r2, r3], [r2, r4], [r3, r4]];
    if (pairs.some(([a, b]) => this.__rangesOverlap(a, b))) {
      throw new Error('Invalid H1-H4: ranges must not overlap');
    }
  }

  __applyAwg2Migration(config) {
    const migrated = this.__normalizeServerConfig(config.server || {});
    const legacyDetected = [migrated.h1, migrated.h2, migrated.h3, migrated.h4]
      .some((v) => !String(v).includes('-'));

    config.server = migrated;
    config.meta = config.meta || {};

    if (!config.meta.awg2MigratedAt && legacyDetected) {
      config.meta.awg2MigratedAt = new Date().toISOString();
      for (const client of Object.values(config.clients || {})) {
        client.protocolVersion = client.protocolVersion || 'legacy';
      }
    }

    const hasLegacyClient = Object.values(config.clients || {})
      .some((client) => (client.protocolVersion || 'legacy') !== 'awg2');
    config.meta.requireClientRegeneration = hasLegacyClient;
  }

  __normalizeServerConfig(serverConfig) {
    const normalized = {
      ...serverConfig,
      s1: serverConfig.s1 ?? S1,
      s2: serverConfig.s2 ?? S2,
      s3: serverConfig.s3 ?? S3,
      s4: serverConfig.s4 ?? S4,
      h1: serverConfig.h1 ?? H1,
      h2: serverConfig.h2 ?? H2,
      h3: serverConfig.h3 ?? H3,
      h4: serverConfig.h4 ?? H4,
      i1: serverConfig.i1 ?? I1,
      i2: serverConfig.i2 ?? I2,
      i3: serverConfig.i3 ?? I3,
      i4: serverConfig.i4 ?? I4,
      i5: serverConfig.i5 ?? I5,
    };

    ['i1', 'i2', 'i3', 'i4', 'i5'].forEach((key) => {
      normalized[key] = String(normalized[key] || '').trim();
    });

    ['h1', 'h2', 'h3', 'h4'].forEach((key) => {
      const parsed = this.__parseRange(normalized[key], key.toUpperCase());
      normalized[key] = parsed.min === parsed.max
        ? String(parsed.min)
        : `${parsed.min}-${parsed.max}`;
    });

    return normalized;
  }


  async getConfig() {
    if (!this.__configPromise) {
      this.__configPromise = Promise.resolve().then(async () => {
        if (!WG_HOST) {
          throw new Error('WG_HOST Environment Variable Not Set!');
        }

        debug('Loading configuration...');
        let config;
        try {
          config = await fs.readFile(path.join(WG_PATH, this.__configFileName('json')), 'utf8');
          config = JSON.parse(config);
          this.__applyAwg2Migration(config);
          this.__assertAwgConstraints(config.server);
          debug('Configuration loaded.');
        } catch (err) {
          const { wgBin } = await this.__detectCommands();
          const privateKey = await Util.exec(`${wgBin} genkey`);
          const publicKey = await Util.exec(`echo ${privateKey} | ${wgBin} pubkey`, {
            log: `echo ***hidden*** | ${wgBin} pubkey`,
          });

          const address = WG_DEFAULT_ADDRESS.replace('x', '1');

          config = {
            server: {
              privateKey,
              publicKey,
              address,
              jc: JC,
              jmin: JMIN,
              jmax: JMAX,
              s1: S1,
              s2: S2,
              s3: S3,
              s4: S4,
              h1: H1,
              h2: H2,
              h3: H3,
              h4: H4,
              i1: I1,
              i2: I2,
              i3: I3,
              i4: I4,
              i5: I5,
            },
            clients: {},
            meta: {},
          };

          this.__applyAwg2Migration(config);
          this.__assertAwgConstraints(config.server);
          debug('Configuration generated.');
        }

        await this.__saveConfig(config);
        const { wgQuickBin } = await this.__detectCommands();
        await Util.exec(`${wgQuickBin} down ${WG_INTERFACE}`).catch(() => { });
        await Util.exec(`${wgQuickBin} up ${WG_INTERFACE}`).catch((err) => {
          if (err && err.message && err.message.includes(`Cannot find device "${WG_INTERFACE}"`)) {
            throw new Error(`WireGuard exited with the error: Cannot find device "${WG_INTERFACE}"\nThis usually means that your host's kernel does not support WireGuard!`);
          }

          throw err;
        });
        // await Util.exec(`iptables -t nat -A POSTROUTING -s ${WG_DEFAULT_ADDRESS.replace('x', '0')}/24 -o ' + WG_DEVICE + ' -j MASQUERADE`);
        // await Util.exec('iptables -A INPUT -p udp -m udp --dport 51820 -j ACCEPT');
        // await Util.exec('iptables -A FORWARD -i wg0 -j ACCEPT');
        // await Util.exec('iptables -A FORWARD -o wg0 -j ACCEPT');
        await this.__syncConfig();

        return config;
      });
    }

    return this.__configPromise;
  }

  async saveConfig() {
    const config = await this.getConfig();
    this.__applyAwg2Migration(config);
    this.__assertAwgConstraints(config.server);
    await this.__saveConfig(config);
    await this.__syncConfig();
  }

  async __saveConfig(config) {
    let result = `
# Note: Do not edit this file directly.
# Your changes will be overwritten!

# Server
[Interface]
PrivateKey = ${config.server.privateKey}
Address = ${config.server.address}/24
ListenPort = ${WG_PORT}
PreUp = ${WG_PRE_UP}
PostUp = ${WG_POST_UP}
PreDown = ${WG_PRE_DOWN}
PostDown = ${WG_POST_DOWN}
Jc = ${config.server.jc}
Jmin = ${config.server.jmin}
Jmax = ${config.server.jmax}
S1 = ${config.server.s1}
S2 = ${config.server.s2}
S3 = ${config.server.s3}
S4 = ${config.server.s4}
H1 = ${config.server.h1}
H2 = ${config.server.h2}
H3 = ${config.server.h3}
H4 = ${config.server.h4}
${config.server.i1 ? `i1 = ${config.server.i1}\n` : ''}\
${config.server.i2 ? `i2 = ${config.server.i2}\n` : ''}\
${config.server.i3 ? `i3 = ${config.server.i3}\n` : ''}\
${config.server.i4 ? `i4 = ${config.server.i4}\n` : ''}\
${config.server.i5 ? `i5 = ${config.server.i5}\n` : ''}\
Jc = ${config.server.jc}
`;

    for (const [clientId, client] of Object.entries(config.clients)) {
      if (!client.enabled) continue;

      result += `

# Client: ${client.name} (${clientId})
[Peer]
PublicKey = ${client.publicKey}
${client.preSharedKey ? `PresharedKey = ${client.preSharedKey}\n` : ''
}AllowedIPs = ${client.address}/32`;
    }

    debug('Config saving...');
    await fs.writeFile(path.join(WG_PATH, this.__configFileName('json')), JSON.stringify(config, false, 2), {
      mode: 0o660,
    });
    await fs.writeFile(path.join(WG_PATH, this.__configFileName('conf')), result, {
      mode: 0o600,
    });
    debug('Config saved.');
  }

  async __syncConfig() {
    debug('Config syncing...');
    const { wgBin, wgQuickBin } = await this.__detectCommands();
    await Util.exec(`${wgBin} syncconf ${WG_INTERFACE} <(${wgQuickBin} strip ${WG_INTERFACE})`);
    debug('Config synced.');
  }

  async getClients() {
    const config = await this.getConfig();
    const clients = Object.entries(config.clients).map(([clientId, client]) => ({
      id: clientId,
      name: client.name,
      enabled: client.enabled,
      address: client.address,
      publicKey: client.publicKey,
      createdAt: new Date(client.createdAt),
      updatedAt: new Date(client.updatedAt),
      allowedIPs: client.allowedIPs,
      downloadableConfig: 'privateKey' in client,
      requiresRegeneration: !!(config.meta && config.meta.requireClientRegeneration),
      protocolVersion: client.protocolVersion || 'legacy',
      persistentKeepalive: null,
      latestHandshakeAt: null,
      transferRx: null,
      transferTx: null,
    }));

    // Loop WireGuard status
    const { wgBin } = await this.__detectCommands();
    const dump = await Util.exec(`${wgBin} show ${WG_INTERFACE} dump`, {
      log: false,
    });
    dump
      .trim()
      .split('\n')
      .slice(1)
      .forEach((line) => {
        const [
          publicKey,
          preSharedKey, // eslint-disable-line no-unused-vars
          endpoint, // eslint-disable-line no-unused-vars
          allowedIps, // eslint-disable-line no-unused-vars
          latestHandshakeAt,
          transferRx,
          transferTx,
          persistentKeepalive,
        ] = line.split('\t');

        const client = clients.find((client) => client.publicKey === publicKey);
        if (!client) return;

        client.latestHandshakeAt = latestHandshakeAt === '0'
          ? null
          : new Date(Number(`${latestHandshakeAt}000`));
        client.transferRx = Number(transferRx);
        client.transferTx = Number(transferTx);
        client.persistentKeepalive = persistentKeepalive;
      });

    return clients;
  }

  async getClient({ clientId }) {
    const config = await this.getConfig();
    const client = config.clients[clientId];
    if (!client) {
      throw new ServerError(`Client Not Found: ${clientId}`, 404);
    }

    return client;
  }

  async getClientConfiguration({ clientId }) {
    const config = await this.getConfig();
    const client = await this.getClient({ clientId });

    return `
[Interface]
PrivateKey = ${client.privateKey ? `${client.privateKey}` : 'REPLACE_ME'}
Address = ${client.address}
${WG_DEFAULT_DNS ? `DNS = ${WG_DEFAULT_DNS}\n` : ''}\
${WG_MTU ? `MTU = ${WG_MTU}\n` : ''}\
Jc = ${config.server.jc}
Jmin = ${config.server.jmin}
Jmax = ${config.server.jmax}
S1 = ${config.server.s1}
S2 = ${config.server.s2}
S3 = ${config.server.s3}
S4 = ${config.server.s4}
H1 = ${config.server.h1}
H2 = ${config.server.h2}
H3 = ${config.server.h3}
H4 = ${config.server.h4}
${config.server.i1 ? `i1 = ${config.server.i1}\n` : ''}\
${config.server.i2 ? `i2 = ${config.server.i2}\n` : ''}\
${config.server.i3 ? `i3 = ${config.server.i3}\n` : ''}\
${config.server.i4 ? `i4 = ${config.server.i4}\n` : ''}\
${config.server.i5 ? `i5 = ${config.server.i5}\n` : ''}\

[Peer]
PublicKey = ${config.server.publicKey}
${client.preSharedKey ? `PresharedKey = ${client.preSharedKey}\n` : ''
}AllowedIPs = ${WG_ALLOWED_IPS}
PersistentKeepalive = ${WG_PERSISTENT_KEEPALIVE}
Endpoint = ${WG_HOST}:${WG_PORT}`;
  }

  async getClientQRCodeSVG({ clientId }) {
    const config = await this.getClientConfiguration({ clientId });
    return QRCode.toString(config, {
      type: 'svg',
      width: 512,
    });
  }

  async createClient({ name }) {
    if (!name) {
      throw new Error('Missing: Name');
    }

    const config = await this.getConfig();

    const { wgBin } = await this.__detectCommands();
    const privateKey = await Util.exec(`${wgBin} genkey`);
    const publicKey = await Util.exec(`echo ${privateKey} | ${wgBin} pubkey`);
    const preSharedKey = await Util.exec(`${wgBin} genpsk`);

    // Calculate next IP
    let address;
    for (let i = 2; i < 255; i++) {
      const client = Object.values(config.clients).find((client) => {
        return client.address === WG_DEFAULT_ADDRESS.replace('x', i);
      });

      if (!client) {
        address = WG_DEFAULT_ADDRESS.replace('x', i);
        break;
      }
    }

    if (!address) {
      throw new Error('Maximum number of clients reached.');
    }

    // Create Client
    const id = crypto.randomUUID();
    const client = {
      id,
      name,
      address,
      privateKey,
      publicKey,
      preSharedKey,

      createdAt: new Date(),
      updatedAt: new Date(),

      enabled: true,
      protocolVersion: 'awg2',
    };

    config.clients[id] = client;

    await this.saveConfig();

    return client;
  }

  async deleteClient({ clientId }) {
    const config = await this.getConfig();

    if (config.clients[clientId]) {
      delete config.clients[clientId];
      await this.saveConfig();
    }
  }

  async enableClient({ clientId }) {
    const client = await this.getClient({ clientId });

    client.enabled = true;
    client.updatedAt = new Date();

    await this.saveConfig();
  }

  async disableClient({ clientId }) {
    const client = await this.getClient({ clientId });

    client.enabled = false;
    client.updatedAt = new Date();

    await this.saveConfig();
  }

  async updateClientName({ clientId, name }) {
    const client = await this.getClient({ clientId });

    client.name = name;
    client.updatedAt = new Date();

    await this.saveConfig();
  }

  async updateClientAddress({ clientId, address }) {
    const client = await this.getClient({ clientId });

    if (!Util.isValidIPv4(address)) {
      throw new ServerError(`Invalid Address: ${address}`, 400);
    }

    client.address = address;
    client.updatedAt = new Date();

    await this.saveConfig();
  }

  // Shutdown wireguard
  async Shutdown() {
    const { wgQuickBin } = await this.__detectCommands();
    await Util.exec(`${wgQuickBin} down ${WG_INTERFACE}`).catch(() => { });
  }

};
