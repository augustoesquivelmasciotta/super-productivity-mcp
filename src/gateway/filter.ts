export const DEFAULT_DENY_TOOLS = [
  'config_get',
  'actions_dispatch',
  'persisted_data_load',
  'persisted_data_save',
];

export const DENIED_MESSAGE = 'tool not available through the remote connector';

export function parseDenyList(env: string | undefined): Set<string> {
  const raw = env === undefined ? DEFAULT_DENY_TOOLS.join(',') : env;
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

type Json = unknown;
interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: { name?: unknown };
  result?: { tools?: unknown };
}

function isObj(v: Json): v is RpcMessage {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export interface RequestInspection {
  /** A JSON-RPC answer to send instead of forwarding, when a denied tool is called. */
  reply?: Json;
  /** True when the request carries a tools/list call, so its response gets filtered. */
  hasToolsList: boolean;
}

export function inspectRequest(body: Json, deny: Set<string>): RequestInspection {
  const items = Array.isArray(body) ? body : [body];
  const isDenied = (m: Json): boolean =>
    isObj(m) &&
    m.method === 'tools/call' &&
    typeof m.params?.name === 'string' &&
    deny.has(m.params.name);
  const hasToolsList = items.some((m) => isObj(m) && m.method === 'tools/list');
  if (!items.some(isDenied)) return { hasToolsList };

  const error = (m: RpcMessage, code: number, message: string): Json => ({
    jsonrpc: '2.0',
    id: m.id ?? null,
    error: { code, message },
  });
  if (!Array.isArray(body)) {
    return { hasToolsList, reply: error(body as RpcMessage, -32601, DENIED_MESSAGE) };
  }
  // A batch with a denied call is rejected as a whole.
  const reply = items
    .filter((m): m is RpcMessage => isObj(m) && m.id !== undefined)
    .map((m) =>
      isDenied(m)
        ? error(m, -32601, DENIED_MESSAGE)
        : error(m, -32600, 'batch rejected: it contains a tool not available through the remote connector'),
    );
  return { hasToolsList, reply };
}

function filterMessage(m: Json, deny: Set<string>): Json {
  if (isObj(m) && m.result && Array.isArray(m.result.tools)) {
    return {
      ...m,
      result: {
        ...m.result,
        tools: m.result.tools.filter(
          (t: Json) => !(isObj(t) && typeof (t as { name?: unknown }).name === 'string' && deny.has((t as { name: string }).name)),
        ),
      },
    };
  }
  return m;
}

export function filterToolsListJson(text: string, deny: Set<string>): string {
  let parsed: Json;
  try {
    parsed = JSON.parse(text);
  } catch {
    return text;
  }
  const out = Array.isArray(parsed)
    ? parsed.map((m) => filterMessage(m, deny))
    : filterMessage(parsed, deny);
  return JSON.stringify(out);
}

export function filterToolsListSse(text: string, deny: Set<string>): string {
  const events = text.split(/\r?\n\r?\n/);
  const out: string[] = [];
  for (const ev of events) {
    if (ev === '') continue;
    const lines = ev.split(/\r?\n/);
    const dataIdx: number[] = [];
    const dataParts: string[] = [];
    lines.forEach((l, i) => {
      if (l.startsWith('data:')) {
        dataIdx.push(i);
        dataParts.push(l.slice(5).replace(/^ /, ''));
      }
    });
    if (dataIdx.length === 0) {
      out.push(ev);
      continue;
    }
    const joined = dataParts.join('\n');
    let replaced = joined;
    try {
      replaced = JSON.stringify(filterMessageOrBatch(JSON.parse(joined), deny));
    } catch {
      /* not JSON: keep as is */
    }
    const first = dataIdx[0];
    const rebuilt = lines.filter((_, i) => !dataIdx.includes(i) || i === first);
    rebuilt[rebuilt.indexOf(lines[first])] = `data: ${replaced}`;
    out.push(rebuilt.join('\n'));
  }
  return out.length ? out.join('\n\n') + '\n\n' : '';
}

function filterMessageOrBatch(v: Json, deny: Set<string>): Json {
  return Array.isArray(v) ? v.map((m) => filterMessage(m, deny)) : filterMessage(v, deny);
}
