# MCP server (Node)

The server exposes **Streamable HTTP** MCP at `POST /mcp` (and related session routes) and a **Socket.IO** server used by the in-app plugin on the same HTTP process.

## Build and run

```bash
cd super-productivity-mcp   # or this repo root
npm ci
npm run build
PORT=3996 npm start
```

`npm start` runs `node dist/index.js start`.

The server defaults to `PORT=3000` if the environment variable is not set. The plugin file (`plugin-logic.js`) connects to `http://127.0.0.1:3996` by default. Set `PORT=3996` when starting the server (or update the `io(...)` call in `plugin-logic.js`) so both sides agree.

**Bind address:** `MCP_HOST` defaults to **`127.0.0.1`** so the HTTP and Socket.IO listener is not exposed on the LAN. Use **`MCP_HOST=0.0.0.0`** only when you need other machines or containers to reach the server (for example Docker port publishing). The MCP endpoint is not authenticated; treat exposure like any local admin surface.

## Environment

| Variable    | Purpose                          | Default      | Recommended  |
|------------|-----------------------------------|--------------|--------------|
| `PORT`     | HTTP listen port                  | `3000`       | `3996` (matches plugin default) |
| `MCP_HOST` | Address to bind (`127.0.0.1`, `0.0.0.0`, …) | `127.0.0.1` | `127.0.0.1` (loopback); `0.0.0.0` for Docker |
| `NODE_ENV` | Typical value `production`        | —            | —            |
| `SP_MCP_SESSION_IDLE_MS` | Close an MCP session after this long with no request and no stream open | `1800000` (30 min) | — |
| `SP_MCP_MAX_SESSIONS` | Most sessions open at once; over it the one idle the longest is closed | `200` | — |
| `SP_MCP_RESTART_AT_MB` | Exit 0 (for launchd or systemd to restart) when `heapUsed + external` passes this and no call is in flight; `0` turns it off | `400` | — |
| `SP_MCP_ALLOWED_ORIGINS` | Origins allowed besides loopback `http(s)` ones, comma-separated | — | — |
| `SP_MCP_ALLOWED_HOSTS` | Host names allowed besides loopback ones, comma-separated | — | — |

`MCP_DOCKER_COMPOSE_DIR` (optional, in `.env` at repo root) is **not** read by the Node server; it is only for `npm run docker:restart` / `scripts/restart-mcp-docker.sh` — see [Docker Compose (optional)](#docker-compose-optional) below.

Optional `.env` (if you use a loader) — do not commit secrets:

```env
PORT=3996          # must match the io() URL in plugin-logic.js
MCP_HOST=127.0.0.1
NODE_ENV=production
# MCP_DOCKER_COMPOSE_DIR=/path/to/compose-dir   # optional; see Docker Compose section
```

## Docker Compose (optional)

You can keep `docker-compose.yml` **in this repository** or in **another directory** (useful if you do not want machine-specific paths in a public clone). In the latter case, set `build.context` in that file to the absolute path of this project.

1. Copy [.env.example](../.env.example) to **`.env`** in the repo root (gitignored).
2. If compose lives outside the repo, set:

   ```env
   MCP_DOCKER_COMPOSE_DIR=/absolute/path/to/folder/with/docker-compose.yml
   ```

3. Redeploy:

   ```bash
   npm run docker:restart
   ```

   This runs `docker compose down`, `up -d --build`, then prints recent logs (`scripts/restart-mcp-docker.sh`). If `MCP_DOCKER_COMPOSE_DIR` is unset and there is no `docker-compose.yml` at the repo root, the script exits with a hint.

You can always run `docker compose` manually from whichever directory holds your compose file.

## Endpoints

- **MCP (Streamable HTTP):** `http://<host>:<PORT>/mcp`
- **Health (plugin):** plugin HTTP server on **3838** inside Electron (Express routes under `/api/...`) — used when the MCP server talks to Super Productivity via HTTP instead of Socket.IO (advanced / alternate setups).

The default integration path for this repo is: **MCP server ↔ Socket.IO ↔ plugin inside Super Productivity**.

## Sessions, memory and who may connect

- **Sessions.** Each MCP session holds its own server object (about 1 MB). A session is closed after 30 minutes with no request and no stream open, and when more than 200 are open the one idle the longest is closed; a session with a request open is never closed. A closed or unknown session id gets `404` with `Session not found` on POST, GET and DELETE, as the MCP spec says, so clients open a new session. Clients should still send `DELETE /mcp` when they finish.
- **Self-restart.** Every 30 seconds, and whenever the last call in flight ends, the server reads `heapUsed + external`. Over `SP_MCP_RESTART_AT_MB` (400) with no MCP call in flight and no plugin call pending, and at least 5 minutes after it started, it answers new calls `503` (`Retry-After: 1`), closes every session and exits 0. It needs a supervisor that restarts it on a clean exit (launchd `KeepAlive` true, systemd `Restart=always`). The plugin reconnects by itself. It does not use rss: macOS compresses idle memory and rss leaves it out.
- **`GET /stats`.** Plugin connection (`connected`, `socketId`, …), `pid`, `uptimeMs`, `sessions` (`open`, `max`, `idleTimeoutMs`, `busy`, `opened`, `closedByClient`, `expired`, `evicted`), `memory` (`usedMB` = heapUsed + external, the number the restart uses; `heapUsedMB`, `externalMB`, `heapTotalMB`, `rssMB`, `restartAtMB`), `callsInFlight` (MCP POST and DELETE requests being answered), `pluginCallsPending` and `draining`.
- **Local clients only.** Every HTTP request and Socket.IO handshake needs a loopback `Host` (127.0.0.1, localhost, [::1]; stops DNS rebinding; skipped when `MCP_HOST` is not a loopback address) and, when it sends an `Origin`, a loopback `http(s)` one. Anything else gets `403`, `file://` and `null` included. Requests without an Origin pass: curl, scripts, the gateway, and the plugin and its dashboard, because the SP app removes `Origin` from every request its window sends. Before 2027-01-01 any web page could read `/stats`, open MCP sessions through DNS rebinding and connect to Socket.IO in the plugin's place.

## Socket.IO

The plugin connects **outbound** to the MCP server URL (e.g. `http://localhost:3996`). The server accepts the connection and routes tool calls to the plugin via acknowledged events (`tasks:get`, `tasks:create`, etc.).

Ensure no firewall blocks **localhost** traffic between the app and the Node process.

## Optional CLI (debugging)

The same binary exposes **commander** subcommands (`projects`, `tasks`, `tags`, …). They talk to Super Productivity only if a Socket.IO link is registered on the MCP server process.

**Normal setup:** the in-app plugin connects **to** the MCP server; you do not need this CLI for MCP HTTP clients.

**If you use the `connect` subcommand:** it opens `socket.io-client` to `http://localhost:1044` by default (see `src/index.ts`). That is an alternate/dev wiring; change the URL there if your listener differs. With a working socket, you can run:

```bash
npm run connect
npm run cli:projects
npm run cli:tasks
npm run cli:tags
```

Usually you will instead start `npm start`, enable the plugin pointing at the same `PORT`, and use MCP tools from your IDE or OpenClaw.

List all subcommands:

```bash
npm run cli -- --help
```
