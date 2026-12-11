#!/usr/bin/env node
import { configFromEnv, createGateway } from './gateway/server.js';
import { GatewayStore, MIN_PASSPHRASE_LENGTH } from './gateway/store.js';

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\u0003') {
          cleanup();
          reject(new Error('cancelled'));
          return;
        }
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          cleanup();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    const cleanup = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
    };
    stdin.on('data', onData);
  });
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  const config = configFromEnv(process.env);

  switch (cmd) {
    case 'serve': {
      if (!config.publicUrl) {
        console.error('PUBLIC_URL is required, e.g. https://mac.tailnet.ts.net');
        process.exit(1);
      }
      const port = Number(process.env.GATEWAY_PORT ?? 3997);
      const host = process.env.GATEWAY_HOST ?? '127.0.0.1';
      const gw = createGateway(config);
      const bound = await gw.listen(port, host);
      console.log(`sp-mcp-gateway listening on ${host}:${bound}, public ${config.publicUrl}, upstream ${config.upstreamUrl}`);
      if (!gw.store.isPassphraseSet()) console.log('No passphrase set: run "set-passphrase" before authorizing a client.');
      const stop = () => void gw.close().then(() => process.exit(0));
      process.on('SIGTERM', stop);
      process.on('SIGINT', stop);
      return;
    }
    case 'set-passphrase': {
      if (!process.stdin.isTTY) {
        console.error('set-passphrase needs an interactive terminal.');
        process.exit(1);
      }
      const store = new GatewayStore(config.stateDir);
      const a = await readHidden('New passphrase: ');
      if (a.length < MIN_PASSPHRASE_LENGTH) {
        console.error(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
        process.exit(1);
      }
      const b = await readHidden('Repeat passphrase: ');
      if (a !== b) {
        console.error('The passphrases do not match.');
        process.exit(1);
      }
      await store.setPassphrase(a);
      console.log('Passphrase stored. All tokens were revoked.');
      return;
    }
    case 'revoke-all': {
      new GatewayStore(config.stateDir).clearAll();
      console.log('All tokens and clients were cleared.');
      return;
    }
    case 'status': {
      const s = new GatewayStore(config.stateDir).status();
      console.log(`passphrase set: ${s.passphraseSet ? 'yes' : 'no'}`);
      console.log(`clients: ${s.clients}`);
      console.log(`live access tokens: ${s.liveAccessTokens}`);
      console.log(`live refresh grants: ${s.liveGrants}`);
      return;
    }
    default:
      console.error('Usage: node dist/gateway.js serve | set-passphrase | revoke-all | status');
      process.exit(1);
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
