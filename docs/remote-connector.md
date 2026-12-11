# Remote connector (OAuth gateway)

The MCP server on `127.0.0.1:3996` has no authentication, and the same port also hosts the Socket.IO bridge used by the Super Productivity plugin and `/stats`. It must never be exposed directly.

`dist/gateway.js` is a separate process that sits in front of `/mcp` only. It adds OAuth 2.1 (authorization code with PKCE, dynamic client registration, refresh token rotation), which is the only authentication claude.ai custom connectors support. It uses no extra dependencies.

```
claude.ai  ->  Tailscale Funnel  ->  gateway :3997  ->  MCP server :3996/mcp
```

Everything except the OAuth endpoints and `/mcp` answers 404, so `/stats` and `/socket.io` are not reachable through the gateway.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | required for `serve` | Public origin, no trailing slash, e.g. `https://mac.tailnet.ts.net`. Used as issuer and in the metadata. |
| `GATEWAY_PORT` | `3997` | Listening port. |
| `GATEWAY_HOST` | `127.0.0.1` | Listening address. Keep it on localhost. |
| `UPSTREAM_URL` | `http://127.0.0.1:3996` | The MCP server. Only `/mcp` is forwarded. |
| `GATEWAY_STATE_DIR` | `~/.config/sp-mcp-gateway` | Passphrase hash, clients, tokens (hashed) and lockout counter. Directory 0700, files 0600. |
| `GATEWAY_DENY_TOOLS` | `config_get,actions_dispatch,persisted_data_load,persisted_data_save` | Comma-separated tools hidden from `tools/list` and refused on `tools/call`. |
| `GATEWAY_EXTRA_REDIRECT_URIS` | empty | Extra redirect URIs accepted at registration (for tests). Built in: `https://claude.ai/api/mcp/auth_callback` and `https://claude.com/api/mcp/auth_callback`. |

## Commands

```bash
npm run build
export PUBLIC_URL=https://mac.tailnet.ts.net

node dist/gateway.js set-passphrase   # asks twice on the terminal, at least 12 characters; revokes every token
node dist/gateway.js serve            # runs the gateway
node dist/gateway.js status           # passphrase set, clients, live tokens (never the secrets)
node dist/gateway.js revoke-all       # clears all tokens and clients
```

Without a passphrase, `/authorize` shows "Not configured" and nothing can be authorized. After 5 wrong passphrases in 15 minutes every attempt is refused for 15 minutes (the counter survives restarts).

Access tokens last 1 hour, refresh tokens 30 days and are rotated on use; reusing a rotated refresh token revokes the whole grant. Codes, tokens and secrets are stored only as SHA-256 hashes.

## Tailscale Funnel

```bash
tailscale funnel --bg 3997
```

Then add `https://mac.tailnet.ts.net/mcp` as a custom connector in claude.ai. When it asks you to authorize, enter the passphrase on the gateway's page.

## launchd

Template, not installed by anything in this repo. Replace `<repo>` and the public URL, save as `~/Library/LaunchAgents/com.augus.sp-mcp-gateway.plist` and load it with `launchctl bootstrap gui/$(id -u) <plist>`.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.augus.sp-mcp-gateway</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string><repo>/dist/gateway.js</string>
    <string>serve</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PUBLIC_URL</key><string>https://mac.tailnet.ts.net</string>
    <key>GATEWAY_PORT</key><string>3997</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/YOU/Library/Logs/sp-mcp-gateway.log</string>
  <key>StandardErrorPath</key><string>/Users/YOU/Library/Logs/sp-mcp-gateway.log</string>
</dict>
</plist>
```

## Tests

`npm run test:gateway` builds and runs `test/gateway.test.mjs` against a fake upstream and a temporary state directory.
