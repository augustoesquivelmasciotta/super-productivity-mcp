// Keeps the MCP sessions (one Streamable HTTP transport and one McpServer each) and frees the ones
// nobody uses. Before this, a session lived until its client sent DELETE, and sp.py never does:
// 1,766 sessions opened and 11 closed in one 2.5-day run, about 1 MB each, 1.9 GB in total (2027-01-01).
//
// A session is idle when no request of it is being handled (a GET stream open or a POST being answered
// counts as a request) and its last request ended `idleMs` ago. Idle sessions are closed by `sweep()`.
// When more than `maxSessions` are open, the one idle the longest is closed; a session with a request
// open is never closed for the cap, so the count can pass it while every session is busy.

export interface ClosableTransport {
  close(): Promise<void>;
}

export type CloseReason = "idle" | "cap" | "shutdown";

interface Entry<T> {
  transport: T;
  openedAt: number;
  lastActivity: number;
  activeRequests: number;
  clientName: string;
}

export interface SessionStoreOptions {
  idleMs: number;
  maxSessions: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export interface SessionStats {
  open: number;
  max: number;
  idleTimeoutMs: number;
  busy: number;
  opened: number;
  closedByClient: number;
  expired: number;
  evicted: number;
}

export class SessionStore<T extends ClosableTransport> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  private opened = 0;
  private closedByClient = 0;
  private expired = 0;
  private evicted = 0;

  constructor(private readonly opts: SessionStoreOptions) {
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
  }

  get size(): number {
    return this.entries.size;
  }

  get(id: string): T | undefined {
    return this.entries.get(id)?.transport;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  /** Adds a session, with the request that created it already open, and applies the cap. */
  add(id: string, transport: T, clientName = "unknown", requestOpen = true): void {
    const t = this.now();
    this.entries.set(id, {
      transport,
      openedAt: t,
      lastActivity: t,
      activeRequests: requestOpen ? 1 : 0,
      clientName,
    });
    this.opened++;
    this.enforceCap();
  }

  /** A request of this session started. */
  begin(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.activeRequests++;
    e.lastActivity = this.now();
  }

  /** A request of this session ended (its response closed). */
  end(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.activeRequests = Math.max(0, e.activeRequests - 1);
    e.lastActivity = this.now();
  }

  /**
   * The transport closed. A close this store started has already removed the entry, so what is still
   * here was closed by its client (DELETE).
   */
  onTransportClosed(id: string): void {
    if (this.entries.delete(id)) this.closedByClient++;
  }

  /** Closes every session idle for `idleMs` or more. Returns how many it closed. */
  sweep(): number {
    const t = this.now();
    let n = 0;
    for (const [id, e] of [...this.entries]) {
      if (e.activeRequests === 0 && t - e.lastActivity >= this.opts.idleMs) {
        this.closeOne(id, "idle");
        n++;
      }
    }
    return n;
  }

  /** Closes every session (server shutdown). */
  async closeAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.closeOne(id, "shutdown")));
  }

  stats(): SessionStats {
    let busy = 0;
    for (const e of this.entries.values()) if (e.activeRequests > 0) busy++;
    return {
      open: this.entries.size,
      max: this.opts.maxSessions,
      idleTimeoutMs: this.opts.idleMs,
      busy,
      opened: this.opened,
      closedByClient: this.closedByClient,
      expired: this.expired,
      evicted: this.evicted,
    };
  }

  private enforceCap(): void {
    while (this.entries.size > this.opts.maxSessions) {
      let oldestId: string | null = null;
      let oldest = Infinity;
      for (const [id, e] of this.entries) {
        if (e.activeRequests === 0 && e.lastActivity < oldest) {
          oldest = e.lastActivity;
          oldestId = id;
        }
      }
      if (oldestId === null) {
        this.log(
          `MCP sessions over the cap (${this.entries.size} > ${this.opts.maxSessions}) and none idle: nothing closed`,
        );
        return;
      }
      void this.closeOne(oldestId, "cap");
    }
  }

  private closeOne(id: string, reason: CloseReason): Promise<void> {
    const e = this.entries.get(id);
    if (!e) return Promise.resolve();
    this.entries.delete(id);
    if (reason === "idle") this.expired++;
    if (reason === "cap") this.evicted++;
    const idleS = Math.round((this.now() - e.lastActivity) / 1000);
    this.log(`MCP session closed: ${id} reason=${reason} client=${e.clientName} idle=${idleS}s`);
    return e.transport.close().catch((err: unknown) => {
      this.log(`MCP session close failed: ${id} ${err instanceof Error ? err.message : String(err)}`);
    });
  }
}
