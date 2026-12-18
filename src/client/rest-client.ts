import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

// The app's own local REST API (Super Productivity Fork), for what the plugin bridge has no API for.
// The app answers {ok: true, data} or {error: {code, message}}. Both variables are read on every request,
// and so is the token, which can change.

const DEFAULT_URL = 'http://127.0.0.1:3876';
const DEFAULT_TOKEN_FILE = '~/Library/Application Support/superProductivityFork/local-rest-api-token';
// The app gives up at 15 s: wait a little longer to get its own answer.
const TIMEOUT_MS = 20_000;

const baseUrl = () => (process.env.SP_REST_URL || DEFAULT_URL).replace(/\/+$/, '');

const tokenFile = () =>
  path.resolve((process.env.SP_REST_TOKEN_FILE || DEFAULT_TOKEN_FILE).replace(/^~(?=\/)/, homedir()));

async function readToken(): Promise<string> {
  const file = tokenFile();
  let token = '';
  try {
    token = (await readFile(file, 'utf8')).trim();
  } catch (error: unknown) {
    throw new Error(
      `No token for the app's local REST API: cannot read ${file} (${(error as NodeJS.ErrnoException).code ?? error}). ` +
        'Open Super Productivity Fork with the local REST API on, or set SP_REST_TOKEN_FILE.',
    );
  }
  if (!token) {
    throw new Error(`No token for the app's local REST API: ${file} is empty.`);
  }
  return token;
}

export interface RestOptions {
  /** What to tell the caller when the app does not know the route: which build has it. */
  unknownRoute?: string;
}

/** One request to the app. Returns the `data` of its answer; throws with a message fit for a tool error. */
export async function restRequest<T>(
  method: 'GET' | 'POST' | 'PATCH',
  route: string,
  body?: unknown,
  options: RestOptions = {},
): Promise<T> {
  const token = await readToken();
  const url = baseUrl() + route;
  // A write that got no readable answer may still have been applied, so the caller must look before retrying.
  const unsure = method === 'GET' ? '' : ' The change may have been applied: check before trying again.';
  let status: number;
  let text: string;
  try {
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    status = response.status;
    text = await response.text();
  } catch (error: unknown) {
    const cause = (error as { cause?: NodeJS.ErrnoException }).cause;
    if (cause?.code === 'ECONNREFUSED') {
      throw new Error(
        `The app's local REST API refused the connection at ${baseUrl()}: Super Productivity Fork is closed, ` +
          'or its local REST API is off.',
      );
    }
    const reason = cause?.message || (error instanceof Error ? error.message : String(error));
    throw new Error(`${method} ${url} failed: ${reason}.${unsure}`);
  }

  let parsed: { ok?: unknown; data?: unknown; error?: { code?: string; message?: string } } | null = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON: reported below with the status.
  }

  if (status >= 200 && status < 300) {
    if (parsed?.ok === true) return parsed.data as T;
    throw new Error(`${method} ${url} answered HTTP ${status} with an unreadable body.${unsure}`);
  }
  const { code, message } = parsed?.error ?? {};
  if (status === 404 && code === 'NOT_FOUND') {
    throw new Error(
      `This build of the app has no ${method} ${route} route` +
        (options.unknownRoute ? ` (${options.unknownRoute}).` : '.'),
    );
  }
  const detail = message || code || 'no message';
  throw new Error(`The app answered HTTP ${status}: ${detail}${status >= 500 ? `.${unsure}` : ''}`);
}
