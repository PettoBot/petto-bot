// i18n-ignore-file: internal plumbing between two instances of the bot; its errors go to the operator's log and never to a member.
// The SQL bridge: a second instance of the bot (a VPS, a Docker container) that cannot reach Petto's Discloud database by itself sends its SQL, signed, over HTTPS to the
// instance that can, and that one runs it with its own pool. Everything that talks to the database goes through `pool.query(text, values)` or `pool.connect()`, so
// the second instance only needs a pool that looks like the one of `pg`: the rest of the bot does not change.
//
//   server side   `createBridgeServer({ pool, secret })` -> `handle(request)`: checks the signature, runs the query (or keeps a connection for a transaction) and answers.
//   client side   `createBridgePool({ url, secret })`    -> `{ query, connect, on, end }`, the same shape as `pg.Pool` for what Petto uses.
//
// Safety: this is as strong as the secret, because whoever holds it can run any SQL, so (1) every request is signed with HMAC-SHA256 over its time, its id and the hash
// of its body (`PETTO_BRIDGE_SECRET`, at least 32 characters), (2) a request older than a minute or with a repeated id is refused, (3) the body is capped, the number of
// requests running at once is capped, and a transaction that is left open is rolled back after 30 seconds. Use it over HTTPS only.
// Plain functions and no Discord, so it is checked on its own (scripts/check-sql-bridge.js).
import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const MIN_SECRET_LENGTH = 32;
export const MAX_SKEW_MS = 60_000;
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_RUNNING = 24;
export const MAX_SESSIONS = 8;
export const SESSION_TTL_MS = 30_000;
const REMEMBERED_IDS = 1_000;

// ---- What travels: JSON cannot carry a Date or a Buffer, and `pg` gives (and takes) both, so they are tagged -------------------------------------------------------
type Tagged = { $d: string } | { $b: string } | { $o: Record<string, unknown> } | { $u: 1 };

/** A value of a query (or of a row) as JSON: a Date, a Buffer, undefined and an object that already uses a key with `$` are tagged so they come back the same. */
export function encode(value: unknown): unknown {
  if (value === undefined) return { $u: 1 } satisfies Tagged;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : { $o: { n: String(value) } };
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return { $d: Number.isNaN(value.getTime()) ? 'invalid' : value.toISOString() } satisfies Tagged;
  if (Buffer.isBuffer(value)) return { $b: value.toString('base64') } satisfies Tagged;
  if (value instanceof Uint8Array) return { $b: Buffer.from(value).toString('base64') } satisfies Tagged;
  if (Array.isArray(value)) return value.map(encode);
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, encode(item)] as const);
    const plain = Object.fromEntries(entries);
    return entries.some(([key]) => key.startsWith('$')) ? ({ $o: plain } satisfies Tagged) : plain;
  }
  return String(value);
}

/** The opposite of `encode`. */
export function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    const keys = Object.keys(object);
    if (keys.length === 1) {
      if (keys[0] === '$d') return object.$d === 'invalid' ? new Date(NaN) : new Date(String(object.$d));
      if (keys[0] === '$b') return Buffer.from(String(object.$b), 'base64');
      if (keys[0] === '$u') return undefined;
      if (keys[0] === '$o') {
        const inner = object.$o as Record<string, unknown>;
        // The one made for a number that JSON cannot hold (NaN, Infinity).
        if (Object.keys(inner).length === 1 && typeof inner.n === 'string' && ['NaN', 'Infinity', '-Infinity'].includes(inner.n)) return Number(inner.n);
        return Object.fromEntries(Object.entries(inner).map(([key, item]) => [key, decode(item)]));
      }
    }
    return Object.fromEntries(keys.map((key) => [key, decode(object[key])]));
  }
  return value;
}

// ---- The signature ---------------------------------------------------------------------------------------------------------------------------------------------
const bodyHash = (body: string): string => createHash('sha256').update(body).digest('hex');
export const sign = (secret: string, timestamp: number | string, id: string, body: string): string => createHmac('sha256', secret).update(`${timestamp}.${id}.${bodyHash(body)}`).digest('hex');

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a); const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export const validSecret = (secret: unknown): secret is string => typeof secret === 'string' && secret.trim().length >= MIN_SECRET_LENGTH;

// ---- What a database error carries (the code is what Petto's own code reads: 23505 is a duplicate, and so on) ------------------------------------------------------
const ERROR_FIELDS = ['code', 'detail', 'hint', 'constraint', 'table', 'column', 'schema', 'severity', 'routine', 'position'] as const;
function describeError(error: unknown): Record<string, unknown> {
  const e = error as Record<string, unknown> | null;
  const out: Record<string, unknown> = { message: String(e?.message ?? error ?? 'error').slice(0, 2000) };
  for (const field of ERROR_FIELDS) if (e && e[field] !== undefined) out[field] = e[field];
  return out;
}

export interface BridgeRequest { headers: Record<string, string | undefined>; body: string }
export interface BridgeResponse { status: number; json: Record<string, unknown> }
interface PoolLike { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null; command?: string; fields?: { name: string; dataTypeID?: number }[] }>; connect: () => Promise<ClientLike> }
interface ClientLike { query: PoolLike['query']; release: (error?: unknown) => void }
export const MAX_BATCH = 32;
/** The databases a bridge can reach: the main one, and the others the instance that serves it has (`vault`, `code`, `data2`). A function answers null when that database is not configured. */
export type PoolMap = Record<string, () => PoolLike | null>;
export interface BridgeServerOptions { pool?: PoolLike; pools?: PoolMap; secret: string; now?: () => number; maxRunning?: number; maxSessions?: number; sessionTtlMs?: number; maxSkewMs?: number }

export function createBridgeServer({ pool, pools, secret, now = Date.now, maxRunning = MAX_RUNNING, maxSessions = MAX_SESSIONS, sessionTtlMs = SESSION_TTL_MS, maxSkewMs = MAX_SKEW_MS }: BridgeServerOptions) {
  if (!validSecret(secret)) throw new Error(`PETTO_BRIDGE_SECRET needs at least ${MIN_SECRET_LENGTH} characters.`);
  const map: PoolMap = pools ?? { primary: () => pool ?? null };
  const poolOf = (name: unknown): PoolLike | null => {
    const key = name === undefined || name === null ? 'primary' : String(name);
    if (!Object.prototype.hasOwnProperty.call(map, key)) return null;
    try { return map[key]() ?? null; } catch { return null; }
  };
  const seen = new Map<string, number>(); // request id -> time (the same id twice is a replay, or a retry that already ran)
  const answers = new Map<string, BridgeResponse>(); // the answer of a request that ran, so a retry of it (the answer got lost) gets the same one instead of running twice
  const sessions = new Map<string, { client: ClientLike; touched: number }>();
  let running = 0;

  const reap = (): void => {
    const time = now();
    for (const [id, session] of sessions) {
      if (time - session.touched < sessionTtlMs) continue;
      sessions.delete(id);
      // The transaction that was left open is rolled back before the connection goes back to the pool.
      session.client.query('ROLLBACK').catch(() => {}).finally(() => session.client.release());
    }
    for (const [id, at] of seen) if (time - at > maxSkewMs * 2) { seen.delete(id); answers.delete(id); }
    while (seen.size > REMEMBERED_IDS) { const first = seen.keys().next().value as string; seen.delete(first); answers.delete(first); }
  };

  const run = async (client: PoolLike | ClientLike, text: unknown, values: unknown): Promise<BridgeResponse> => {
    if (typeof text !== 'string' || !text || text.length > MAX_BODY_BYTES) return { status: 400, json: { ok: false, error: { message: 'Invalid query.' } } };
    const params = Array.isArray(values) ? values.map(decode) : undefined;
    try {
      const result = await client.query(text, params);
      return { status: 200, json: { ok: true, result: { rows: encode(result.rows), rowCount: result.rowCount, command: result.command ?? null, fields: (result.fields ?? []).map((field) => ({ name: field.name, dataTypeID: field.dataTypeID ?? 0 })) } } };
    } catch (error) {
      return { status: 200, json: { ok: false, error: describeError(error) } }; // a database error is an answer, not a failure of the bridge
    }
  };

  return {
    /** Answers one request of the bridge. Never throws. */
    async handle({ headers, body }: BridgeRequest): Promise<BridgeResponse> {
      reap();
      const timestamp = Number(headers['x-bridge-time']);
      const id = String(headers['x-bridge-id'] ?? '');
      const signature = String(headers['x-bridge-signature'] ?? '');
      if (!Number.isFinite(timestamp) || !/^[a-f0-9]{16,64}$/.test(id) || !/^[a-f0-9]{64}$/.test(signature)) return { status: 401, json: { ok: false, error: { message: 'unauthorized' } } };
      if (Buffer.byteLength(body) > MAX_BODY_BYTES) return { status: 413, json: { ok: false, error: { message: 'too large' } } };
      if (!safeEqual(signature, sign(secret, timestamp, id, body))) return { status: 401, json: { ok: false, error: { message: 'unauthorized' } } };
      const time = now();
      if (Math.abs(time - timestamp) > maxSkewMs) return { status: 401, json: { ok: false, error: { message: 'stale' } } };
      if (seen.has(id)) return answers.get(id) ?? { status: 409, json: { ok: false, error: { message: 'repeated' } } }; // a retry gets the answer it already had
      seen.set(id, time);
      if (running >= maxRunning) { seen.delete(id); return { status: 429, json: { ok: false, error: { message: 'busy' } } }; }
      running += 1;
      try {
        let payload: { op?: string; text?: unknown; values?: unknown; session?: unknown; db?: unknown; items?: unknown };
        try { payload = JSON.parse(body) as typeof payload; } catch { return { status: 400, json: { ok: false, error: { message: 'Invalid body.' } } }; }
        let response: BridgeResponse;
        const target = poolOf(payload.db);
        if (payload.op === 'info') {
          response = { status: 200, json: { ok: true, targets: Object.keys(map).filter((name) => poolOf(name)) } };
        } else if (payload.op !== 'release' && !(payload.op === 'query' && payload.session !== undefined) && !target) {
          response = { status: 400, json: { ok: false, error: { message: 'Unknown database.' } } };
        } else if (payload.op === 'batch') {
          // Several independent queries that left the other instance in the same moment: one trip, run together (never inside a transaction: those use a session).
          const items = Array.isArray(payload.items) ? payload.items.slice(0, MAX_BATCH) as { text?: unknown; values?: unknown }[] : [];
          const results = await Promise.all(items.map((item) => run(target as PoolLike, item?.text, item?.values)));
          response = { status: 200, json: { ok: true, results: results.map((result) => result.json) } };
        } else if (payload.op === 'connect') {
          if (sessions.size >= maxSessions) response = { status: 429, json: { ok: false, error: { message: 'too many sessions' } } };
          else {
            const client = await (target as PoolLike).connect();
            const session = randomBytes(12).toString('hex');
            sessions.set(session, { client, touched: now() });
            response = { status: 200, json: { ok: true, session } };
          }
        } else if (payload.op === 'release') {
          const session = sessions.get(String(payload.session));
          if (session) {
            sessions.delete(String(payload.session));
            // A connection that is given back inside a transaction would carry it to the next one: it is rolled back first.
            await session.client.query('ROLLBACK').catch(() => {});
            session.client.release();
          }
          response = { status: 200, json: { ok: true } };
        } else if (payload.op === 'query') {
          if (payload.session !== undefined) {
            const session = sessions.get(String(payload.session));
            if (!session) response = { status: 410, json: { ok: false, error: { message: 'session expired' } } };
            else { session.touched = now(); response = await run(session.client, payload.text, payload.values); }
          } else response = await run(target as PoolLike, payload.text, payload.values);
        } else response = { status: 400, json: { ok: false, error: { message: 'Unknown operation.' } } };
        answers.set(id, response);
        return response;
      } catch (error) {
        const response: BridgeResponse = { status: 502, json: { ok: false, error: describeError(error) } };
        seen.delete(id); // nothing ran: a retry may run
        return response;
      } finally { running -= 1; }
    },
    /** For the checks and the shutdown. */
    openSessions: (): number => sessions.size,
    close(): void { for (const [id, session] of sessions) { sessions.delete(id); session.client.query('ROLLBACK').catch(() => {}).finally(() => session.client.release()); } },
  };
}

// ---- The pool of the second instance ---------------------------------------------------------------------------------------------------------------------------
export interface BridgePoolOptions {
  url: string; secret: string;
  /** Which database of the primary this pool is: `primary` (default), `vault`, `code` or `data2`. */
  db?: string;
  fetcher?: typeof fetch; timeoutMs?: number; retries?: number; now?: () => number; wait?: (ms: number) => Promise<void>;
  /** Queries asked in the same moment go in one trip: how long to wait for company (ms, 0 = no batching) and how many at most. */
  batchMs?: number; maxBatch?: number;
  /** How long a plain SELECT is remembered (ms, 0 = never). Any write from this instance forgets all of them. */
  cacheMs?: number;
  /** How long the last good result of a plain SELECT can be served as a fallback while the bridge is restarting (ms, 0 = off, default 5 min). */
  staleMs?: number;
}

export class BridgeError extends Error {
  code?: string; detail?: string; hint?: string; constraint?: string; table?: string; column?: string; schema?: string;
  constructor(info: Record<string, unknown>) {
    super(String(info?.message ?? 'bridge error'));
    this.name = 'BridgeError';
    for (const field of ERROR_FIELDS) if (info?.[field] !== undefined) (this as unknown as Record<string, unknown>)[field] = info[field];
  }
}

type QueryResult = { rows: unknown[]; rowCount: number | null; command: string | null; fields: { name: string; dataTypeID: number }[] };

/** A SELECT that may be remembered for a few seconds: no lock, no clock, no random, no sequence, no advisory lock. */
export function cacheable(sql: string): boolean {
  return /^\s*(with\b[\s\S]*?\bselect|select)\b/i.test(sql) && !/\b(for\s+(update|share|no\s+key)|nextval|random\s*\(|now\s*\(|clock_timestamp|statement_timestamp|current_timestamp|pg_advisory|txid_current|current_date|current_time|localtime|insert\b|update\b|delete\b)/i.test(sql);
}

export function isTransientBridgeError(error: unknown): boolean {
  const msg = String((error as { message?: unknown } | null)?.message ?? error ?? '');
  return /\bthe bridge answered (?:429|502|503|504)\b/i.test(msg)
    || /\bsession expired\b/i.test(msg)
    || /\b(?:aborted|timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed)\b/i.test(msg);
}

const RETRY_DELAYS_MS = [300, 600, 1_200, 2_000, 3_000];
const retryDelay = (attempt: number): number => RETRY_DELAYS_MS[attempt] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];

export function createBridgePool({ url, secret, db = 'primary', fetcher = fetch, timeoutMs = 15_000, retries = 5, now = Date.now, wait = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)), batchMs = 2, maxBatch = 16, cacheMs = 0, staleMs = 5 * 60_000 }: BridgePoolOptions) {
  if (!validSecret(secret)) throw new Error(`PETTO_BRIDGE_SECRET needs at least ${MIN_SECRET_LENGTH} characters.`);
  if (!/^https?:\/\//i.test(url)) throw new Error('PETTO_DB_BRIDGE_URL must be an http(s) address.');

  const stats = { requests: 0, queries: 0, batches: 0, batchedQueries: 0, cacheHits: 0, staleHits: 0, errors: 0, totalMs: 0, lastMs: 0, maxMs: 0 };
  let bridgeDownUntil = 0;

  async function post(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const body = JSON.stringify({ db, ...payload });
    const id = randomBytes(12).toString('hex'); // the same id on every try: if the answer got lost the server gives the one it already had instead of running twice
    let lastError: unknown;
    const started = Date.now();
    stats.requests += 1;
    try {
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        const timestamp = now();
        try {
          const response = await fetcher(url, {
            method: 'POST', signal: AbortSignal.timeout(timeoutMs), body,
            headers: { 'Content-Type': 'application/octet-stream', 'x-bridge-time': String(timestamp), 'x-bridge-id': id, 'x-bridge-signature': sign(secret, timestamp, id, body) },
          });
          const json = await response.json().catch(() => null) as Record<string, unknown> | null;
          if (response.status === 429 || response.status >= 502) { lastError = new Error(`the bridge answered ${response.status}`); if (attempt < retries) await wait(retryDelay(attempt)); continue; }
          if (!json) throw new Error(`the bridge answered ${response.status} without a body`);
          bridgeDownUntil = 0;
          return json;
        } catch (error) {
          lastError = error;
          if (attempt < retries) await wait(retryDelay(attempt));
        }
      }
      stats.errors += 1;
      if (isTransientBridgeError(lastError)) bridgeDownUntil = now() + 3_000;
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    } finally {
      const took = Date.now() - started;
      stats.totalMs += took; stats.lastMs = took; stats.maxMs = Math.max(stats.maxMs, took);
    }
  }

  const reviveResult = (result: { rows: unknown; rowCount: number | null; command: string | null; fields: { name: string; dataTypeID: number }[] }): QueryResult => ({ ...result, rows: decode(result.rows) as unknown[] });

  // ---- one trip for the queries of the same moment ----
  type Pending = { sql: string; params?: unknown[]; resolve: (value: QueryResult) => void; reject: (error: unknown) => void };
  let queue: Pending[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function flush(): Promise<void> {
    const batch = queue; queue = []; timer = null;
    if (!batch.length) return;
    if (batch.length === 1) {
      const only = batch[0];
      try {
        const answer = await post({ op: 'query', text: only.sql, values: only.params ? only.params.map(encode) : undefined });
        if (!answer.ok) only.reject(new BridgeError((answer.error ?? {}) as Record<string, unknown>)); else only.resolve(reviveResult(answer.result as never));
      } catch (error) { only.reject(error); }
      return;
    }
    stats.batches += 1; stats.batchedQueries += batch.length;
    try {
      const answer = await post({ op: 'batch', items: batch.map((item) => ({ text: item.sql, values: item.params ? item.params.map(encode) : undefined })) });
      if (!answer.ok || !Array.isArray(answer.results)) throw new BridgeError((answer.error ?? { message: 'bad batch answer' }) as Record<string, unknown>);
      batch.forEach((item, index) => {
        const one = (answer.results as Record<string, unknown>[])[index];
        if (one?.ok) item.resolve(reviveResult(one.result as never)); else item.reject(new BridgeError(((one?.error) ?? { message: 'missing answer' }) as Record<string, unknown>));
      });
    } catch (error) { batch.forEach((item) => item.reject(error)); }
  }

  function enqueue(sql: string, params?: unknown[]): Promise<QueryResult> {
    stats.queries += 1;
    return new Promise<QueryResult>((resolve, reject) => {
      queue.push({ sql, params, resolve, reject });
      if (batchMs <= 0 || queue.length >= maxBatch) { if (timer) clearTimeout(timer); void flush(); return; }
      timer ??= setTimeout(() => { void flush(); }, batchMs);
    });
  }

  // ---- a few seconds of memory for plain SELECTs; any write of this instance (or an event from the primary) forgets everything ----
  const remembered = new Map<string, { at: number; result: Promise<QueryResult> }>();
  const lastGood = new Map<string, { at: number; result: QueryResult }>();
  const keyOf = (sql: string, params?: unknown[]): string => `${sql}\u0000${JSON.stringify(encode(params ?? []))}`;
  const copy = (result: QueryResult): QueryResult => ({ ...result, rows: decode(encode(result.rows)) as unknown[] }); // whoever gets rows may change them

  function saveLastGood(key: string, result: QueryResult): void {
    if (staleMs <= 0) return;
    lastGood.set(key, { at: now(), result: copy(result) });
    if (lastGood.size > 1_000) lastGood.delete(lastGood.keys().next().value as string);
  }

  function getStale(key: string): QueryResult | null {
    if (staleMs <= 0) return null;
    const entry = lastGood.get(key);
    if (!entry) return null;
    if (now() - entry.at >= staleMs) { lastGood.delete(key); return null; }
    stats.staleHits += 1;
    return copy(entry.result);
  }

  async function run(sql: string, params?: unknown[]): Promise<QueryResult> {
    const canCache = cacheable(sql);
    const key = canCache && (cacheMs > 0 || staleMs > 0) ? keyOf(sql, params) : null;
    if (key && bridgeDownUntil > now()) {
      const stale = getStale(key);
      if (stale) return stale;
    }
    if (cacheMs > 0 && key) {
      const hit = remembered.get(key);
      if (hit && now() - hit.at < cacheMs) { stats.cacheHits += 1; return copy(await hit.result); }
      const result = enqueue(sql, params);
      remembered.set(key, { at: now(), result });
      result.catch(() => { if (remembered.get(key)?.result === result) remembered.delete(key); });
      if (remembered.size > 500) remembered.delete(remembered.keys().next().value as string);
      try {
        const resolved = await result;
        saveLastGood(key, resolved);
        return copy(resolved);
      } catch (error) {
        if (isTransientBridgeError(error)) {
          const stale = getStale(key);
          if (stale) return stale;
        }
        throw error;
      }
    }
    if (key) {
      try {
        const resolved = await enqueue(sql, params);
        saveLastGood(key, resolved);
        return resolved;
      } catch (error) {
        if (isTransientBridgeError(error)) {
          const stale = getStale(key);
          if (stale) return stale;
        }
        throw error;
      }
    }
    if (!/^\s*(select|with|show|explain)\b/i.test(sql)) {
      if (cacheMs > 0) remembered.clear(); // this instance wrote: what it remembered may be wrong now
      if (staleMs > 0) lastGood.clear();
    }
    return enqueue(sql, params);
  }

  const sqlOf = (text: unknown): string => (typeof text === 'string' ? text : String((text as { text?: string } | null)?.text ?? ''));
  const paramsOf = (text: unknown, values?: unknown): unknown[] | undefined => (Array.isArray(values) ? values : (text as { values?: unknown[] } | null)?.values);

  return {
    isBridge: true as const,
    db,
    totalCount: 0, idleCount: 0, waitingCount: 0,
    /** Same as `pool.query(text, values)` (the callback form is not used by Petto). */
    query: (text: unknown, values?: unknown): Promise<QueryResult> => run(sqlOf(text), paramsOf(text, values)),
    /** A connection kept on the other side, for a transaction (BEGIN ... COMMIT). `release()` gives it back (and rolls back what was left open). Its queries are never batched or remembered. */
    async connect() {
      remembered.clear();
      const answer = await post({ op: 'connect' });
      if (!answer.ok) throw new BridgeError((answer.error ?? {}) as Record<string, unknown>);
      const session = String(answer.session);
      let released = false;
      return {
        query: async (text: unknown, values?: unknown): Promise<QueryResult> => {
          if (released) throw new Error('Client has already been released.');
          const reply = await post({ op: 'query', text: sqlOf(text), values: paramsOf(text, values)?.map(encode), session });
          if (!reply.ok) throw new BridgeError((reply.error ?? {}) as Record<string, unknown>);
          return reviveResult(reply.result as never);
        },
        release: (): void => { if (released) return; released = true; remembered.clear(); post({ op: 'release', session }).catch(() => {}); },
      };
    },
    /** Which databases the primary has (`primary`, and `vault`, `code`, `data2` when they are configured there). */
    async info(): Promise<string[]> {
      const answer = await post({ op: 'info' });
      if (!answer.ok) throw new BridgeError((answer.error ?? {}) as Record<string, unknown>);
      return (answer.targets as string[]) ?? [];
    },
    /** Forget what was remembered (the primary said something changed). */
    clearCache(): void { remembered.clear(); },
    /** For `!perf`: how the trips to the primary go. */
    stats: () => ({ ...stats, avgMs: stats.requests ? stats.totalMs / stats.requests : 0, remembered: remembered.size }),
    on(): void { /* the errors of a connection are the ones of a request here */ },
    async end(): Promise<void> { /* nothing is kept open */ },
  };
}

export type BridgePool = ReturnType<typeof createBridgePool>;
export type BridgeServer = ReturnType<typeof createBridgeServer>;
