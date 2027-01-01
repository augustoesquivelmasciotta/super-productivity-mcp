#!/usr/bin/env node

import { Command } from 'commander';
import figlet from 'figlet';
import chalk from 'chalk';
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import { createServer } from "http";
import { Server as SocketIOServer, Socket } from "socket.io";
import { io as socketIOClient } from "socket.io-client";
import { randomUUID } from "crypto";
import { setupTaskTools } from "./tools/tasks.js";
import { setupProjectTools } from "./tools/projects.js";
import { setupSmartActions } from "./tools/smart-actions.js";
import { setupUITools } from "./tools/ui.js";
import { setupTagTools } from "./tools/tags.js";
import { setupCounterTools } from "./tools/counters.js";
import { setupDataTools } from "./tools/data.js";
import { setupMiscTools } from "./tools/misc.js";
// DISABLED 2026-09-22 (campaign propose-20260922-173950): el listener
// unschedule-mirror quedo desregistrado. SP pasa a ser la unica fuente del
// backlog, asi que desprogramar una tarea ya no la espeja a backlog-<slug>.md
// ni la borra de SP (incluida la excepcion Estructura, que borraba sin espejo).
// El modulo sigue intacto en src/listeners/unschedule-mirror.ts; para
// re-habilitarlo: descomentar este import, restaurar el bloque de wiring en
// io.on("connection") (seed + los 4 socket.on("event:task*")), npm run build y
// launchctl kickstart -k gui/$(id -u)/com.augus.super-productivity-mcp.
// import { UnscheduleMirror } from "./listeners/unschedule-mirror.js";
import { setupDiagnosticsTools } from "./tools/diagnostics.js";
import { setupRepeatCfgTools } from "./tools/repeat-cfgs.js";
import { setupReviewTools } from "./tools/reviews.js";
import { setupCalendarTools } from "./tools/calendars.js";
import { setupSettingTools } from "./tools/settings.js";
import { setupSectionTools } from "./tools/sections.js";
import { setupFolderTools } from "./tools/folders.js";
import { setupWorkingDayTools } from "./tools/working-day.js";
import { setupWorkGoalTools } from "./tools/work-goals.js";
import { setupDocChipTools } from "./tools/doc-chips.js";
import { setupMoveTools } from "./tools/move.js";
import { setupDayTools } from "./tools/days.js";
import { SessionStore } from "./session-store.js";
import { checkRequest, guardConfigFromEnv } from "./http-guard.js";
import type {
  MoveToSectionOptions,
  SpCalendarInfo,
  SpCalendarSettingResult,
  SpPrioritiesOnlyReading,
  SpPrioritiesOnlyResult,
  SpSwitchReading,
  SpSwitchSettingResult,
  SpReviewKindReading,
  SpReviewOutcomeInput,
  SpSection,
  SpSectionsWithSortReading,
  SpSectionsWithSortResult,
} from "./client/sp-client.js";

function tsLog(...parts: unknown[]): void {
  console.log(`[${new Date().toISOString()}]`, ...parts);
}

function oneLine(value: unknown): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return value.replace(/\s+/g, " ").trim();
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

class SocketSuperProductivityClient {
    private socket: Socket | null = null;
    private connectedAt: number | null = null;
    private commandCount = 0;
    private lastStartup: any = null;
    private lastStartupAt: number | null = null;
    private lastHooks: any = null;
    private pending = 0;

    /** Calls sent to the plugin that have not been answered or timed out yet. */
    get pendingCalls(): number {
      return this.pending;
    }

    setSocket(socket: Socket | null) {
      this.socket = socket;
      this.connectedAt = socket ? Date.now() : null;
    }

    recordStartup(payload: any) {
      this.lastStartup = payload;
      this.lastStartupAt = Date.now();
    }

    recordHooks(payload: any) {
      this.lastHooks = payload;
    }

    getConnectionStatus() {
      return {
        connected: !!this.socket,
        socketId: this.socket ? this.socket.id : null,
        connectedAt: this.connectedAt,
        lastStartup: this.lastStartup,
        lastStartupAt: this.lastStartupAt,
        lastHooks: this.lastHooks,
        commandCount: this.commandCount,
      };
    }
  
    private async emitWithAck<T>(event: string, data?: any): Promise<T> {
      this.commandCount++;
      if (!this.socket) {
        throw new Error(
          "Super Productivity plugin is not connected. Ensure the MCP Bridge plugin is installed and enabled.",
        );
      }
  
      this.pending++;
      let settled = false;
      const settle = () => {
        if (!settled) {
          settled = true;
          this.pending--;
        }
      };
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          settle();
          reject(
            new Error(
              `Timeout waiting for plugin response for event ${event}`,
            ),
          );
        }, 10000);
  
        this.socket!.emit(event, data, (response: any) => {
          clearTimeout(timeout);
          settle();
          if (response && response.error) {
            reject(new Error(response.error));
          } else {
            resolve(response);
          }
        });
      });
    }
  
    async getTasks(): Promise<any[]> {
      return this.emitWithAck("tasks:get");
    }
  
    async getCurrentContextTasks(): Promise<any[]> {
      return this.emitWithAck("tasks:getCurrent");
    }

    async getArchivedTasks(): Promise<any[]> {
      return this.emitWithAck("tasks:getArchived");
    }
  
    async createTask(taskData: any): Promise<string> {
      return this.emitWithAck("tasks:create", taskData);
    }
  
    async updateTask(taskId: string, updates: any): Promise<void> {
      return this.emitWithAck("tasks:update", { taskId, updates });
    }
  
    async deleteTask(taskId: string): Promise<void> {
      return this.emitWithAck("tasks:delete", { taskId });
    }
  
    async batchUpdate(projectId: string, operations: any[]): Promise<any> {
      return this.emitWithAck("tasks:batch", { projectId, operations });
    }

    async reorderTasks(
      taskIds: string[],
      contextId?: string,
      contextType?: string,
    ): Promise<void> {
      return this.emitWithAck("tasks:reorder", { taskIds, contextId, contextType });
    }
  
    async getProjects(): Promise<any[]> {
      return this.emitWithAck("projects:get");
    }
  
    async createProject(projectData: any): Promise<string> {
      return this.emitWithAck("projects:create", projectData);
    }

    async updateProject(projectId: string, updates: any): Promise<void> {
      return this.emitWithAck("projects:update", { projectId, updates });
    }
  
    async getTags(): Promise<any[]> {
      return this.emitWithAck("tags:get");
    }
  
    async createTag(tagData: any): Promise<string> {
      return this.emitWithAck("tags:create", tagData);
    }
  
    async updateTag(tagId: string, updates: any): Promise<void> {
      return this.emitWithAck("tags:update", { tagId, updates });
    }
  
    async notify(config: any): Promise<void> {
      return this.emitWithAck("ui:notify", config);
    }
  
    async showSnack(config: any): Promise<void> {
      return this.emitWithAck("ui:showSnack", config);
    }
  
    async openDialog(config: any): Promise<any> {
      return this.emitWithAck("ui:openDialog", config);
    }

    async deleteTag(tagId: string): Promise<void> {
      return this.emitWithAck("tags:delete", { tagId });
    }

    async setTaskMoment(
      taskIds: string[],
      momentId: string | null,
      options?: {
        cardId?: string;
        newCard?: boolean;
        afterTaskId?: string | null;
        parentTaskId?: string | null;
      },
    ): Promise<{ changedTaskIds: string[]; cardId?: string }> {
      return this.emitWithAck("tasks:setMoment", { taskIds, momentId, ...(options ?? {}) });
    }

    async getDay(day: string): Promise<Record<string, unknown>> {
      return this.emitWithAck("days:get", { day });
    }

    async setDayOrder(
      day: string,
      taskIds: string[],
      options?: { sectionId?: string | null; afterTaskId?: string | null; momentId?: string; cardId?: string },
    ): Promise<{ day: string; sectionId: string | null; taskIds: string[] }> {
      return this.emitWithAck("days:setOrder", { day, taskIds, options });
    }

    async setTaskMomentParent(
      taskIds: string[],
      parentTaskId: string | null,
    ): Promise<{ success: boolean; taskIds: string[]; parentTaskId: string | null; changedTaskIds: string[] }> {
      return this.emitWithAck("tasks:setMomentParent", { taskIds, parentTaskId });
    }

    async momentCard(options: {
      action: "place" | "move" | "fold" | "unfold" | "remove";
      momentId: string;
      day: string;
      cardId?: string;
      sectionId?: string | null;
      afterTaskId?: string | null;
    }): Promise<{ cardId?: string }> {
      return this.emitWithAck("moments:card", options);
    }

    async getCounters(): Promise<any[]> {
      return this.emitWithAck("counters:get");
    }

    async getCounter(id: string): Promise<any> {
      return this.emitWithAck("counter:get", { id });
    }

    async setCounter(id: string, value: number): Promise<void> {
      return this.emitWithAck("counter:set", { id, value });
    }

    async incrementCounter(id: string, incrementBy?: number): Promise<any> {
      return this.emitWithAck("counter:increment", {
        id,
        ...(incrementBy !== undefined && { incrementBy }),
      });
    }

    async decrementCounter(id: string, decrementBy?: number): Promise<any> {
      return this.emitWithAck("counter:decrement", {
        id,
        ...(decrementBy !== undefined && { decrementBy }),
      });
    }

    async deleteCounter(id: string): Promise<void> {
      return this.emitWithAck("counter:delete", { id });
    }

    async getPersistedData(key: string): Promise<any> {
      return this.emitWithAck("persisted-data:load", { key });
    }

    async savePersistedData(key: string, data: any): Promise<void> {
      return this.emitWithAck("persisted-data:save", { key, data });
    }

    async getConfig(): Promise<any> {
      return this.emitWithAck("config:get");
    }

    // payload = the action's props; the plugin sends {type: action, ...payload} to PluginAPI.dispatchAction.
    async dispatchAction(action: string, payload?: any): Promise<void> {
      return this.emitWithAck("actions:dispatch", { action, payload });
    }

    async focusWindow(): Promise<void> {
      return this.emitWithAck("window:focus");
    }

    async addTagToTask(taskId: string, tagId: string): Promise<any> {
      return this.emitWithAck("tasks:addTag", { taskId, tagId });
    }

    async removeTagFromTask(taskId: string, tagId: string): Promise<any> {
      return this.emitWithAck("tasks:removeTag", { taskId, tagId });
    }

    async getTaskRepeatCfgs(): Promise<any[]> {
      return this.emitWithAck("repeatCfgs:get");
    }

    async addTaskRepeatCfg(
      taskId: string,
      cfg: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      return this.emitWithAck("repeatCfgs:create", { taskId, cfg });
    }

    async updateTaskRepeatCfg(
      repeatCfgId: string,
      changes: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      return this.emitWithAck("repeatCfgs:update", { repeatCfgId, changes });
    }

    async deleteTaskRepeatCfg(repeatCfgId: string): Promise<Record<string, unknown>> {
      return this.emitWithAck("repeatCfgs:delete", { repeatCfgId });
    }

    async moveTaskRepeatCfgToParent(
      repeatCfgId: string,
      target: { parentTaskId: string | null } | { parentRepeatCfgId: string },
    ): Promise<Record<string, unknown>> {
      return this.emitWithAck("repeatCfgs:moveToParent", { repeatCfgId, ...target });
    }

    async getSections(contextId?: string): Promise<SpSection[]> {
      return this.emitWithAck("sections:get", { ...(contextId !== undefined && { contextId }) });
    }

    async addSection(
      title: string,
      contextId: string,
      contextType?: string,
      parentSectionId?: string,
    ): Promise<string> {
      return this.emitWithAck("sections:create", {
        title,
        contextId,
        ...(contextType !== undefined && { contextType }),
        ...(parentSectionId !== undefined && { parentSectionId }),
      });
    }

    async updateSection(sectionId: string, changes: Record<string, unknown>): Promise<void> {
      return this.emitWithAck("sections:update", { sectionId, changes });
    }

    async deleteSection(sectionId: string): Promise<void> {
      return this.emitWithAck("sections:delete", { sectionId });
    }

    async reorderSections(contextId: string, sectionIds: string[]): Promise<void> {
      return this.emitWithAck("sections:reorder", { contextId, sectionIds });
    }

    async recordReviewOutcome(input: SpReviewOutcomeInput): Promise<SpReviewKindReading> {
      return this.emitWithAck("reviews:recordOutcome", input);
    }

    async getReviewKind(kind: string): Promise<SpReviewKindReading> {
      return this.emitWithAck("reviews:getKind", { kind });
    }

    async listReviewKinds(): Promise<SpReviewKindReading[]> {
      return this.emitWithAck("reviews:list", {});
    }

    async untrustReviewKind(kind: string): Promise<SpReviewKindReading> {
      return this.emitWithAck("reviews:untrust", { kind });
    }

    async listCalendars(): Promise<SpCalendarInfo[]> {
      return this.emitWithAck("calendars:list", {});
    }

    async setCalendarAutoImportUpcoming(calendarId: string, enabled: boolean): Promise<SpCalendarSettingResult> {
      return this.emitWithAck("calendars:setAutoImportUpcoming", { calendarId, enabled });
    }

    async getNoDefaultDateInToday(): Promise<SpSwitchReading> {
      return this.emitWithAck("settings:getNoDefaultDateInToday", {});
    }

    async setNoDefaultDateInToday(enabled: boolean): Promise<SpSwitchSettingResult> {
      return this.emitWithAck("settings:setNoDefaultDateInToday", { enabled });
    }

    async getPrioritiesOnly(): Promise<SpPrioritiesOnlyReading> {
      return this.emitWithAck("settings:getPrioritiesOnly", {});
    }

    async setPrioritiesOnly(enabled: boolean): Promise<SpPrioritiesOnlyResult> {
      return this.emitWithAck("settings:setPrioritiesOnly", { enabled });
    }

    async getSectionsWithSort(): Promise<SpSectionsWithSortReading> {
      return this.emitWithAck("settings:getSectionsWithSort", {});
    }

    async setSectionsWithSort(enabled: boolean): Promise<SpSectionsWithSortResult> {
      return this.emitWithAck("settings:setSectionsWithSort", { enabled });
    }

    // sectionId stays in the payload when null (null takes the task out of its section).
    async moveTaskToSection(
      taskId: string,
      sectionId: string | null,
      options?: MoveToSectionOptions,
    ): Promise<void> {
      return this.emitWithAck("sections:moveTask", {
        taskId,
        sectionId,
        ...(options !== undefined && { options }),
      });
    }
  }

const program = new Command();
const spClient = new SocketSuperProductivityClient() as any;

program
  .version('1.0.0')
  .description('Super Productivity MCP CLI');

program
  .command('start')
  .description('Start the Super Productivity MCP Server')
  .action(() => {
    const port = parseInt(process.env.PORT || '3000', 10);
    const host = process.env.MCP_HOST?.trim() || '127.0.0.1';
    const envInt = (name: string, fallback: number): number => {
      const v = parseInt(process.env[name] ?? "", 10);
      return Number.isFinite(v) && v >= 0 ? v : fallback;
    };
    // Sessions: closed after 30 minutes with no request and no stream open; at most 200 open.
    const SESSION_IDLE_MS = envInt("SP_MCP_SESSION_IDLE_MS", 30 * 60 * 1000);
    const MAX_SESSIONS = Math.max(1, envInt("SP_MCP_MAX_SESSIONS", 200));
    const SWEEP_MS = Math.max(10, envInt("SP_MCP_SWEEP_MS", 60 * 1000));
    // Self-restart: exit 0 (launchd's KeepAlive starts it again) once heapUsed + external passes this
    // and nothing is in flight. Not rss: macOS compresses idle pages and rss leaves them out (the memory
    // watch read 6 to 38 MB of rss while the process held about 1.9 GB). 0 turns it off.
    const RESTART_AT_MB = envInt("SP_MCP_RESTART_AT_MB", 400);
    const RESTART_CHECK_MS = Math.max(10, envInt("SP_MCP_RESTART_CHECK_MS", 30 * 1000));
    const RESTART_MIN_UPTIME_MS = envInt("SP_MCP_RESTART_MIN_UPTIME_MS", 5 * 60 * 1000);

    const guard = guardConfigFromEnv(process.env, host);
    if (!guard.checkHost) {
      tsLog(`Host header check off: listening on non-loopback ${host}. Origin check stays on.`);
    }

    const app = express();
    const httpServer = createServer(app);
    const pingTimeout = parseInt(process.env.SOCKET_IO_PING_TIMEOUT_MS || "120000", 10);
    const pingInterval = parseInt(process.env.SOCKET_IO_PING_INTERVAL_MS || "25000", 10);
    const io = new SocketIOServer(httpServer, {
      // No CORS headers for other sites: the plugin's WebSocket needs none, and allowRequest below
      // refuses a foreign Host or Origin on every transport (a WebSocket is not bound by CORS).
      cors: {
        origin: (origin, cb) => cb(null, checkRequest({ origin, host: "127.0.0.1" }, guard).ok),
        methods: ["GET", "POST"],
      },
      allowRequest: (req, cb) => {
        const v = checkRequest(req.headers, guard);
        if (!v.ok) {
          tsLog(`Refused Socket.IO handshake: ${v.reason} url=${req.url ?? "?"}`);
          return cb("Forbidden", false);
        }
        cb(null, true);
      },
      pingTimeout,
      pingInterval,
      connectTimeout: parseInt(process.env.SOCKET_IO_CONNECT_TIMEOUT_MS || "120000", 10),
      // The plugin answers tasks:get with every task in one message. socket.io's default
      // limit (1 MB) closed the socket with "Max payload size exceeded" once the fork's
      // task list outgrew it (2026-10-16), so every list_tasks call timed out. Localhost only.
      maxHttpBufferSize: parseInt(process.env.SOCKET_IO_MAX_BUFFER_BYTES || "67108864", 10),
    });

    // Every HTTP route: local Host and no foreign Origin (see http-guard.ts).
    app.use((req, res, next) => {
      const v = checkRequest(req.headers, guard);
      if (!v.ok) {
        tsLog(`Refused HTTP ${req.method} ${req.path}: ${v.reason}`);
        return res.status(403).json({ error: { message: "Forbidden: local clients only" } });
      }
      const origin = req.headers.origin;
      if (origin) {
        res.header("Access-Control-Allow-Origin", origin);
        res.header("Vary", "Origin");
        if (req.method === "OPTIONS") {
          res.header("Access-Control-Allow-Methods", "GET, POST, DELETE");
          res.header(
            "Access-Control-Allow-Headers",
            "content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id",
          );
          res.header("Access-Control-Expose-Headers", "mcp-session-id");
          return res.status(204).end();
        }
      }
      next();
    });

    app.use(express.json());

    const SERVER_STARTED_AT = Date.now();
    const sessions = new SessionStore<StreamableHTTPServerTransport>({
      idleMs: SESSION_IDLE_MS,
      maxSessions: MAX_SESSIONS,
      log: (m) => tsLog(m),
    });
    // MCP requests (POST and DELETE) being answered now. GET streams are not calls.
    let callsInFlight = 0;
    let draining = false;

    const mb = (bytes: number) => Math.round((bytes / 1048576) * 10) / 10;
    const memoryReading = () => {
      const m = process.memoryUsage();
      return {
        usedMB: mb(m.heapUsed + m.external),
        heapUsedMB: mb(m.heapUsed),
        externalMB: mb(m.external),
        heapTotalMB: mb(m.heapTotal),
        rssMB: mb(m.rss),
        restartAtMB: RESTART_AT_MB,
      };
    };

    // Stats for the in-SP dashboard (plugin index.html polls it) and the memory watch.
    app.get("/stats", (_req, res) => {
      const status = spClient.getConnectionStatus();
      res.json({
        ...status,
        serverStartedAt: SERVER_STARTED_AT,
        uptimeMs: Date.now() - SERVER_STARTED_AT,
        port,
        pid: process.pid,
        sessions: sessions.stats(),
        memory: memoryReading(),
        callsInFlight,
        pluginCallsPending: spClient.pendingCalls,
        draining,
      });
    });

    io.engine.on("connection_error", (err) => {
      tsLog(
        "Socket.IO engine connection error:",
        `code=${err.code}`,
        `message=${oneLine(err.message)}`,
        `transport=${err.context?.transport ?? "unknown"}`,
        `url=${err.req?.url ?? "unknown"}`,
      );
    });

    io.on("connection", (socket) => {
      const transport = socket.conn?.transport?.name ?? "unknown";
      const remoteAddress =
        socket.handshake.address || socket.conn.remoteAddress || "unknown";
      const userAgent = oneLine(socket.handshake.headers["user-agent"]);
      tsLog(
        "Super Productivity plugin connected:",
        socket.id,
        `transport=${transport}`,
        `remote=${remoteAddress}`,
        `origin=${socket.handshake.headers.origin ?? "(none)"}`,
        `userAgent=${userAgent || "unknown"}`,
      );
      spClient.setSocket(socket);

      // Heartbeat events: always logged. They're cheap (one per connect/setup)
      // and tell us at a glance which plugin code is running.
      socket.on("event:debug:startup", (payload: unknown) => {
        spClient.recordStartup(payload);
        tsLog(`[plugin-heartbeat] startup ${oneLine(payload)}`);
      });
      socket.on("event:debug:hooksRegistered", (payload: unknown) => {
        spClient.recordHooks(payload);
        tsLog(`[plugin-heartbeat] hooks registered ${oneLine(payload)}`);
      });

      // Verbose tracing: every event (including hook payloads) gets logged.
      // Off by default. Toggle SP_MCP_DEBUG_EVENTS=1 in the launchd plist
      // when diagnosing why a hook didn't fire / a transition was missed.
      if (process.env.SP_MCP_DEBUG_EVENTS === "1") {
        socket.onAny((eventName: string, ...args: unknown[]) => {
          const preview = JSON.stringify(args).slice(0, 250);
          tsLog(`[any-event] name=${eventName} args=${preview}`);
        });
      }

      socket.conn?.once("upgrade", () => {
        tsLog(
          "Super Productivity plugin transport upgraded:",
          socket.id,
          `transport=${socket.conn?.transport?.name ?? "unknown"}`,
        );
      });

      socket.conn?.on("close", (reason: string) => {
        tsLog(
          "Super Productivity engine transport closed:",
          socket.id,
          `reason=${reason}`,
          `transport=${socket.conn?.transport?.name ?? "unknown"}`,
        );
      });

      socket.conn?.on("error", (err: unknown) => {
        tsLog(
          "Super Productivity engine transport error:",
          socket.id,
          oneLine(err),
        );
      });

      socket.on("error", (err: Error) => {
        tsLog(
          "Super Productivity socket error:",
          socket.id,
          `message=${oneLine(err.message)}`,
        );
      });

      socket.on("disconnect", (reason: string, description?: unknown) => {
        const detail =
          description !== undefined && description !== null
            ? ` detail=${String(description)}`
            : "";
        tsLog(
          "Super Productivity plugin disconnected:",
          socket.id,
          `reason=${reason}${detail}`,
        );
        if (spClient.socket?.id === socket.id) {
          spClient.setSocket(null);
        }
      });
    });

    // Counts a request against its session (busy sessions are never closed) and, for POST and
    // DELETE, as a call in flight, until its response closes.
    const track = (res: express.Response, sessionId: string | undefined, isCall: boolean) => {
      if (isCall) callsInFlight++;
      if (sessionId) sessions.begin(sessionId);
      res.on("close", () => {
        if (isCall) callsInFlight--;
        if (sessionId) sessions.end(sessionId);
        if (isCall && callsInFlight === 0) maybeRestart();
      });
    };

    const notFound = (res: express.Response) =>
      // MCP spec: an unknown or expired session answers 404, so the client opens a new one.
      res.status(404).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Session not found" },
        id: null,
      });

    app.post("/mcp", async (req, res) => {
      const sessionId = req.headers["mcp-session-id"] as string | undefined;
      let transport: StreamableHTTPServerTransport;

      if (draining) {
        res.header("Retry-After", "1");
        return res.status(503).json({ error: { message: "Restarting, retry in a second" } });
      }

      if (sessionId) {
        const existing = sessions.get(sessionId);
        if (!existing) return notFound(res);
        transport = existing;
        track(res, sessionId, true);
      } else {
        const clientName = oneLine(req.body?.params?.clientInfo?.name) || "unknown";
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid) => {
            sessions.add(sid, transport, clientName);
            tsLog(`MCP session initialized: ${sid} client=${clientName} open=${sessions.size}`);
          },
        });

        transport.onclose = () => {
          if (transport.sessionId && sessions.has(transport.sessionId)) {
            tsLog(
              `MCP session closed: ${transport.sessionId} reason=DELETE /mcp (client ended Streamable HTTP session)`,
            );
            sessions.onTransportClosed(transport.sessionId);
          }
        };

        const server = new McpServer({
          name: "super-productivity",
          version: "1.0.0",
        });

        setupTaskTools(server, spClient);
        setupProjectTools(server, spClient);
        setupSmartActions(server, spClient);
        setupUITools(server, spClient);
        setupTagTools(server, spClient);
        setupDayTools(server, spClient);
        setupCounterTools(server, spClient);
        setupDataTools(server, spClient);
        setupMiscTools(server, spClient);
        setupDiagnosticsTools(server, spClient);
        setupRepeatCfgTools(server, spClient);
        setupSectionTools(server, spClient);
        setupReviewTools(server, spClient);
        setupCalendarTools(server, spClient);
        setupSettingTools(server, spClient);
        setupFolderTools(server);
        setupDocChipTools(server);
        setupMoveTools(server);
        setupWorkingDayTools(server);
        setupWorkGoalTools(server);

        await server.connect(transport);
        // The session id exists only once initialize is handled; the store counts this request as
        // open when it adds the session, and the close below ends it.
        callsInFlight++;
        res.on("close", () => {
          callsInFlight--;
          if (transport.sessionId) sessions.end(transport.sessionId);
          if (callsInFlight === 0) maybeRestart();
        });
      }

      await transport.handleRequest(req, res, req.body);
    });

    const handleSessionRequest = async (
      req: express.Request,
      res: express.Response,
    ) => {
      const sessionId = req.headers["mcp-session-id"] as string | undefined;
      const transport = sessionId ? sessions.get(sessionId) : undefined;
      if (!sessionId || !transport) {
        return notFound(res);
      }
      track(res, sessionId, req.method !== "GET");
      await transport.handleRequest(req, res);
    };

    app.get("/mcp", handleSessionRequest);
    app.delete("/mcp", handleSessionRequest);

    const sweepTimer = setInterval(() => {
      const n = sessions.sweep();
      if (n > 0) tsLog(`Closed ${n} idle MCP session(s); open=${sessions.size}`);
    }, SWEEP_MS);
    sweepTimer.unref();

    // Exits 0 when memory is over the limit and no call is in flight; launchd starts it again.
    function maybeRestart(): void {
      if (draining || RESTART_AT_MB <= 0) return;
      if (Date.now() - SERVER_STARTED_AT < RESTART_MIN_UPTIME_MS) return;
      const mem = memoryReading();
      if (mem.usedMB < RESTART_AT_MB) return;
      if (callsInFlight > 0 || spClient.pendingCalls > 0) return;
      draining = true;
      tsLog(
        `Self-restart: usedMB=${mem.usedMB} (heapUsed ${mem.heapUsedMB} + external ${mem.externalMB}) >= ${RESTART_AT_MB}, ` +
          `rssMB=${mem.rssMB}, sessions=${sessions.size}, nothing in flight. Exiting 0 for launchd to restart.`,
      );
      clearInterval(sweepTimer);
      clearInterval(restartTimer);
      const exit = () => process.exit(0);
      setTimeout(exit, 3000).unref();
      void sessions
        .closeAll()
        .then(() => new Promise<void>((r) => io.close(() => r())))
        .finally(exit);
    }
    const restartTimer = setInterval(maybeRestart, RESTART_CHECK_MS);
    restartTimer.unref();

    httpServer.listen(port, host, () => {
      figlet.text('SUPER PRODUCTIVITY MCP', {
        font: 'Standard',
        horizontalLayout: 'default',
        verticalLayout: 'default',
        width: 80,
        whitespaceBreak: true
      }, function(err, data) {
        if (err) {
          console.log('Something went wrong...');
          console.dir(err);
          return;
        }
        console.log(chalk.blue(data));
        const base = host === '0.0.0.0' ? 'all interfaces' : host;
        tsLog(
          chalk.green(
            `Super Productivity MCP: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}/mcp (bind ${base})`,
          ),
        );
      });
    });
  });

program
  .command('connect')
  .description('Connect to the Super Productivity plugin')
  .action(() => {
    const socket = socketIOClient("http://localhost:1044");
    spClient.setSocket(socket);
    console.log('Connecting to Super Productivity plugin...');
    socket.on('connect', () => {
      console.log(chalk.green('Connected to Super Productivity plugin.'));
    });
    socket.on('disconnect', (reason: string) => {
      console.log(
        chalk.red(`Disconnected from Super Productivity plugin. reason=${reason}`),
      );
    });
  });

program
  .command('projects')
  .description('List all projects')
  .action(async () => {
    try {
      const projects = await spClient.getProjects();
      console.log(chalk.blue('Projects:'));
      console.log(projects);
    } catch (error: any) {
      console.error(chalk.red(error.message));
    }
  });

program
  .command('tasks')
  .description('List all tasks')
  .action(async () => {
    try {
      const tasks = await spClient.getTasks();
      console.log(chalk.blue('Tasks:'));
      console.log(tasks);
    } catch (error: any) {
      console.error(chalk.red(error.message));
    }
  });

program
  .command('tags')
  .description('List all tags')
  .action(async () => {
    try {
      const tags = await spClient.getTags();
      console.log(chalk.blue('Tags:'));
      console.log(tags);
    } catch (error: any) {
      console.error(chalk.red(error.message));
    }
  });

program.parse(process.argv);

