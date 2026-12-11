import {
  createHash,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ACCESS_TTL_MS = 60 * 60 * 1000;
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 60 * 1000;
export const MAX_CLIENTS = 50;
export const MAX_FAILURES = 5;
export const FAILURE_WINDOW_MS = 15 * 60 * 1000;
export const LOCKOUT_MS = 15 * 60 * 1000;
export const MIN_PASSPHRASE_LENGTH = 12;

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64 };

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}

export function safeEqualStr(a: string, b: string): boolean {
  return safeEqualHex(sha256Hex(a), sha256Hex(b));
}

function scryptAsync(
  passphrase: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; keylen: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(
      passphrase,
      salt,
      params.keylen,
      { N: params.N, r: params.r, p: params.p, maxmem: 256 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

/** A JSON file kept in memory, reloaded when another process rewrites it. */
class JsonFile<T> {
  private sig = '';
  private value: T;
  constructor(
    private readonly file: string,
    private readonly empty: () => T,
  ) {
    this.value = empty();
  }

  private signature(): string {
    try {
      const st = fs.statSync(this.file);
      return `${st.ino}:${st.size}:${st.mtimeMs}`;
    } catch {
      return 'missing';
    }
  }

  get(): T {
    const sig = this.signature();
    if (sig !== this.sig) {
      try {
        this.value = { ...this.empty(), ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
      } catch {
        this.value = this.empty();
      }
      this.sig = sig;
    }
    return this.value;
  }

  save(): void {
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.value), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, this.file);
    this.sig = this.signature();
  }
}

export interface ClientRec {
  id: string;
  name?: string;
  redirectUris: string[];
  authMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
  secretHash?: string;
  createdAt: number;
}
interface CodeRec {
  hash: string;
  clientId: string;
  redirectUri: string;
  challenge: string;
  resource?: string;
  expires: number;
}
interface GrantRec {
  id: string;
  clientId: string;
  createdAt: number;
  refreshHash: string;
  refreshExpires: number;
  rotated: string[];
}
interface AccessRec {
  hash: string;
  grantId: string;
  expires: number;
}
interface TokenState {
  codes: CodeRec[];
  grants: GrantRec[];
  access: AccessRec[];
}
interface ClientState {
  clients: ClientRec[];
}
interface PassphraseState {
  salt?: string;
  hash?: string;
  N?: number;
  r?: number;
  p?: number;
  keylen?: number;
}
interface RateState {
  failures: number[];
  lockedUntil: number;
}

export interface IssuedTokens {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
}

export class GatewayStore {
  private readonly clientsFile: JsonFile<ClientState>;
  private readonly tokensFile: JsonFile<TokenState>;
  private readonly passFile: JsonFile<PassphraseState>;
  private readonly rateFile: JsonFile<RateState>;

  constructor(
    readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    this.clientsFile = new JsonFile(path.join(dir, 'clients.json'), () => ({ clients: [] }));
    this.tokensFile = new JsonFile(path.join(dir, 'tokens.json'), () => ({
      codes: [],
      grants: [],
      access: [],
    }));
    this.passFile = new JsonFile(path.join(dir, 'passphrase.json'), () => ({}));
    this.rateFile = new JsonFile(path.join(dir, 'ratelimit.json'), () => ({
      failures: [],
      lockedUntil: 0,
    }));
  }

  // ---- passphrase ----

  isPassphraseSet(): boolean {
    const p = this.passFile.get();
    return !!(p.hash && p.salt);
  }

  /** Stores a new passphrase hash and revokes every token. */
  async setPassphrase(passphrase: string): Promise<void> {
    if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
      throw new Error(`passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`);
    }
    const salt = randomBytes(16);
    const key = await scryptAsync(passphrase, salt, SCRYPT_PARAMS);
    const p = this.passFile.get();
    for (const k of Object.keys(p)) delete (p as Record<string, unknown>)[k];
    Object.assign(p, {
      salt: salt.toString('hex'),
      hash: key.toString('hex'),
      ...SCRYPT_PARAMS,
    });
    this.passFile.save();
    this.clearTokens();
  }

  async verifyPassphrase(passphrase: string): Promise<boolean> {
    const p = this.passFile.get();
    if (!p.hash || !p.salt) return false;
    const key = await scryptAsync(passphrase, Buffer.from(p.salt, 'hex'), {
      N: p.N ?? SCRYPT_PARAMS.N,
      r: p.r ?? SCRYPT_PARAMS.r,
      p: p.p ?? SCRYPT_PARAMS.p,
      keylen: p.keylen ?? SCRYPT_PARAMS.keylen,
    });
    const expected = Buffer.from(p.hash, 'hex');
    return key.length === expected.length && timingSafeEqual(key, expected);
  }

  // ---- rate limit ----

  /** Seconds left of the lockout, or 0 when attempts are allowed. */
  lockedSeconds(): number {
    const r = this.rateFile.get();
    const left = r.lockedUntil - this.now();
    return left > 0 ? Math.ceil(left / 1000) : 0;
  }

  recordFailure(): void {
    const r = this.rateFile.get();
    const t = this.now();
    r.failures = r.failures.filter((f) => t - f < FAILURE_WINDOW_MS);
    r.failures.push(t);
    if (r.failures.length >= MAX_FAILURES) {
      r.lockedUntil = t + LOCKOUT_MS;
      r.failures = [];
    }
    this.rateFile.save();
  }

  recordSuccess(): void {
    const r = this.rateFile.get();
    r.failures = [];
    this.rateFile.save();
  }

  // ---- clients ----

  registerClient(input: {
    name?: string;
    redirectUris: string[];
    authMethod: ClientRec['authMethod'];
  }): { client: ClientRec; secret?: string } {
    const s = this.clientsFile.get();
    const secret = input.authMethod === 'none' ? undefined : randomToken(32);
    const client: ClientRec = {
      id: randomToken(24),
      name: input.name,
      redirectUris: input.redirectUris,
      authMethod: input.authMethod,
      secretHash: secret ? sha256Hex(secret) : undefined,
      createdAt: this.now(),
    };
    s.clients.push(client);
    while (s.clients.length > MAX_CLIENTS) s.clients.shift();
    this.clientsFile.save();
    return { client, secret };
  }

  getClient(id: string | undefined): ClientRec | undefined {
    if (!id) return undefined;
    return this.clientsFile.get().clients.find((c) => c.id === id);
  }

  /** Checks the client secret when the client has one. */
  clientAuthenticates(client: ClientRec, secret: string | undefined): boolean {
    if (!client.secretHash) return true;
    if (!secret) return false;
    return safeEqualHex(client.secretHash, sha256Hex(secret));
  }

  // ---- codes and tokens ----

  issueCode(input: Omit<CodeRec, 'hash' | 'expires'>): string {
    const t = this.tokensFile.get();
    const code = randomToken(32);
    const now = this.now();
    t.codes = t.codes.filter((c) => c.expires > now);
    t.codes.push({ ...input, hash: sha256Hex(code), expires: now + CODE_TTL_MS });
    this.tokensFile.save();
    return code;
  }

  /** Single use: the code is removed whether or not the caller then accepts it. */
  consumeCode(code: string): CodeRec | undefined {
    const t = this.tokensFile.get();
    const hash = sha256Hex(code);
    const idx = t.codes.findIndex((c) => safeEqualHex(c.hash, hash));
    if (idx < 0) return undefined;
    const [rec] = t.codes.splice(idx, 1);
    this.tokensFile.save();
    return rec.expires > this.now() ? rec : undefined;
  }

  private mintAccess(t: TokenState, grantId: string): { token: string; rec: AccessRec } {
    const token = randomToken(32);
    const rec: AccessRec = {
      hash: sha256Hex(token),
      grantId,
      expires: this.now() + ACCESS_TTL_MS,
    };
    t.access.push(rec);
    return { token, rec };
  }

  private prune(t: TokenState): void {
    const now = this.now();
    t.access = t.access.filter((a) => a.expires > now);
    t.grants = t.grants.filter((g) => g.refreshExpires > now);
    const live = new Set(t.grants.map((g) => g.id));
    t.access = t.access.filter((a) => live.has(a.grantId));
  }

  issueTokens(clientId: string): IssuedTokens {
    const t = this.tokensFile.get();
    this.prune(t);
    const refresh = randomToken(32);
    const grant: GrantRec = {
      id: randomToken(12),
      clientId,
      createdAt: this.now(),
      refreshHash: sha256Hex(refresh),
      refreshExpires: this.now() + REFRESH_TTL_MS,
      rotated: [],
    };
    t.grants.push(grant);
    const { token } = this.mintAccess(t, grant.id);
    this.tokensFile.save();
    return {
      access_token: token,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_MS / 1000,
      refresh_token: refresh,
    };
  }

  /** Rotates a refresh token. Reusing a rotated one revokes its whole grant. */
  refresh(
    refreshToken: string,
    clientId: string,
  ): IssuedTokens | 'invalid' | 'reuse' {
    const t = this.tokensFile.get();
    this.prune(t);
    const hash = sha256Hex(refreshToken);
    const reused = t.grants.find((g) => g.rotated.some((r) => safeEqualHex(r, hash)));
    if (reused) {
      this.revokeGrant(t, reused.id);
      this.tokensFile.save();
      return 'reuse';
    }
    const grant = t.grants.find((g) => safeEqualHex(g.refreshHash, hash));
    if (!grant || grant.clientId !== clientId) return 'invalid';
    const next = randomToken(32);
    grant.rotated.push(grant.refreshHash);
    grant.refreshHash = sha256Hex(next);
    grant.refreshExpires = this.now() + REFRESH_TTL_MS;
    t.access = t.access.filter((a) => a.grantId !== grant.id);
    const { token } = this.mintAccess(t, grant.id);
    this.tokensFile.save();
    return {
      access_token: token,
      token_type: 'Bearer',
      expires_in: ACCESS_TTL_MS / 1000,
      refresh_token: next,
    };
  }

  private revokeGrant(t: TokenState, grantId: string): void {
    t.grants = t.grants.filter((g) => g.id !== grantId);
    t.access = t.access.filter((a) => a.grantId !== grantId);
  }

  /** RFC 7009. Returns quietly for unknown tokens or other clients' tokens. */
  revoke(token: string, clientId: string): void {
    const t = this.tokensFile.get();
    const hash = sha256Hex(token);
    const grant = t.grants.find(
      (g) =>
        g.clientId === clientId &&
        (safeEqualHex(g.refreshHash, hash) || g.rotated.some((r) => safeEqualHex(r, hash))),
    );
    if (grant) {
      this.revokeGrant(t, grant.id);
    } else {
      const acc = t.access.find((a) => safeEqualHex(a.hash, hash));
      const owner = acc && t.grants.find((g) => g.id === acc.grantId);
      if (acc && owner && owner.clientId === clientId) {
        t.access = t.access.filter((a) => a !== acc);
      }
    }
    this.tokensFile.save();
  }

  isAccessTokenValid(token: string): boolean {
    const t = this.tokensFile.get();
    const hash = sha256Hex(token);
    const now = this.now();
    const acc = t.access.find((a) => safeEqualHex(a.hash, hash));
    return !!acc && acc.expires > now && t.grants.some((g) => g.id === acc.grantId);
  }

  clearTokens(): void {
    const t = this.tokensFile.get();
    t.codes = [];
    t.grants = [];
    t.access = [];
    this.tokensFile.save();
  }

  clearAll(): void {
    this.clearTokens();
    this.clientsFile.get().clients = [];
    this.clientsFile.save();
  }

  status(): { passphraseSet: boolean; clients: number; liveAccessTokens: number; liveGrants: number } {
    const t = this.tokensFile.get();
    const now = this.now();
    return {
      passphraseSet: this.isPassphraseSet(),
      clients: this.clientsFile.get().clients.length,
      liveAccessTokens: t.access.filter((a) => a.expires > now).length,
      liveGrants: t.grants.filter((g) => g.refreshExpires > now).length,
    };
  }
}
