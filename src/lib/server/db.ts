/**
 * The database: Postgres, on Supabase.
 *
 * This wrapper deliberately keeps the shape the site already used ,
 * prepare().bind().first()/all()/run(), and a batch() that is a real
 * transaction. That is not nostalgia for the old host: it means the
 * thirteen SQL statements in this codebase read exactly as they did
 * when they were reviewed, and the only thing that changed is where
 * they run.
 *
 * Placeholders are written ?1, ?2 in the call sites and rewritten to
 * Postgres's $1, $2 here, so no query had to be edited by hand.
 */

import postgres from "postgres";

/** process.env at runtime; import.meta.env is the .env file in dev. */
export function envVar(name: string): string | undefined {
  const fromProcess = typeof process !== "undefined" ? process.env?.[name] : undefined;
  if (fromProcess) return fromProcess;
  return (import.meta.env as Record<string, string | undefined>)[name];
}

let client: postgres.Sql | null = null;

/**
 * One lazily-made client for the running server, holding a few
 * connections. The site is one long-lived Node server on Railway that
 * answers many requests at once (a single diary page reads several
 * tables together), so one connection made every request queue behind
 * every other, and one stalled query held up the lot. Supabase's
 * pooler shares these few out among its own.
 */
function sql(): postgres.Sql {
  if (client) return client;

  const url = envVar("DATABASE_URL");
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env and paste the Supabase connection string.",
    );
  }

  client = postgres(url, {
    // Supabase's pooler runs in transaction mode, which cannot keep a
    // prepared statement alive between queries. Without this, every
    // second request fails with "prepared statement already exists".
    prepare: false,
    max: import.meta.env.DEV ? 4 : 6,
    // Closed after 20 idle seconds, before anything between here and
    // the pooler quietly drops it, and renewed every ten minutes.
    idle_timeout: 20,
    max_lifetime: 600,
    connect_timeout: 10,
  });
  return client;
}

/** Longest any query or transaction may take before we give up. */
const QUERY_TIMEOUT_MS = 12_000;

/**
 * A connection the pooler has silently dropped never answers, and
 * every request queued behind it would wait forever , the site just
 * stops loading. So a query that runs too long fails, and the next
 * request gets a fresh client. The old one is closed gently: the
 * other queries on it get a few seconds to finish, rather than all
 * being cut off at once (which signed staff out of the diary).
 */
async function guard<T>(work: (s: postgres.Sql) => Promise<T>, ms = QUERY_TIMEOUT_MS): Promise<T> {
  const s = sql();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      if (client === s) client = null;
      void s.end({ timeout: 8 }).catch(() => {});
      reject(new Error(`Database did not answer within ${ms / 1000}s`));
    }, ms);
  });
  try {
    return await Promise.race([work(s), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** A dropped or stalled connection, as opposed to something wrong with the query. */
export function isConnectionError(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  return /CONNECTION_|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|did not answer|terminat|Connection terminated/i.test(
    `${e?.code ?? ""} ${e?.message ?? String(err)}`,
  );
}

/**
 * Runs a read, and if the connection under it dropped, runs it once
 * more on a fresh one. Only for reads: a write that failed this way
 * may already have happened.
 */
export async function readTwice<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (!isConnectionError(err)) throw err;
    const old = client;
    client = null;
    void old?.end({ timeout: 8 }).catch(() => {});
    return read();
  }
}

/** True when the site has somewhere to read bookings from. */
export const hasDatabase = () => Boolean(envVar("DATABASE_URL"));

/** ?1 ?2 → $1 $2. Postgres numbers its placeholders the same way. */
const toPg = (text: string) => text.replace(/\?(\d+)/g, "$$$1");

export class Statement {
  readonly text: string;
  params: unknown[] = [];

  constructor(text: string) {
    this.text = toPg(text);
  }

  bind(...values: unknown[]): Statement {
    this.params = values;
    return this;
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    const rows = await guard((s) => s.unsafe(this.text, this.params as never[]));
    return { results: rows as unknown as T[] };
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const rows = await guard((s) => s.unsafe(this.text, this.params as never[]));
    return ((rows as unknown as T[])[0] ?? null) as T | null;
  }

  async run(): Promise<void> {
    await guard((s) => s.unsafe(this.text, this.params as never[]));
  }
}

export const db = {
  prepare: (text: string) => new Statement(text),

  /**
   * All of them or none of them. The booking insert and its referral
   * code are written together , a booking without its code would be a
   * customer promised a discount the shop cannot find.
   *
   * Returns each statement's rows, in order, for the ones that use
   * RETURNING or SELECT.
   */
  async batch(statements: Statement[]): Promise<Record<string, unknown>[][]> {
    return guard((s) => s.begin(async (tx) => {
      const out: Record<string, unknown>[][] = [];
      for (const s of statements) {
        out.push((await tx.unsafe(s.text, s.params as never[])) as unknown as Record<string, unknown>[]);
      }
      return out;
    }) as Promise<Record<string, unknown>[][]>);
  },
};
