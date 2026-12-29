import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export type PostgresClientConfig =
  | {
      mode: "options";
      options: postgres.Options<Record<string, never>>;
    }
  | {
      mode: "url";
      url: string;
      options: postgres.Options<Record<string, never>>;
    };

export function buildPostgresClientConfig(
  env: NodeJS.ProcessEnv = process.env
): PostgresClientConfig {
  const poolOptions: postgres.Options<Record<string, never>> = {
    max: env.DB_MAX_CONNECTIONS ? parseInt(env.DB_MAX_CONNECTIONS, 10) : 10,
    idle_timeout: 20,
    connect_timeout: 3,
    onnotice: () => {},
  };

  const host = env.POSTGRES_HOST || env.PGHOST;
  if (host) {
    const rawPort = env.POSTGRES_PORT || env.PGPORT || "5432";
    const port = parseInt(rawPort, 10);
    return {
      mode: "options",
      options: {
        ...poolOptions,
        host,
        port: Number.isFinite(port) && port > 0 ? port : 5432,
        username: env.POSTGRES_USER || env.PGUSER || "corecapital_user",
        password: env.POSTGRES_PASSWORD ?? env.PGPASSWORD ?? "",
        database: env.POSTGRES_DB || env.PGDATABASE || "corecapital",
      },
    };
  }

  return {
    mode: "url",
    url: env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/corecapital",
    options: poolOptions,
  };
}

// Configure postgres client for connection pooling in Next.js standalone environment
const pgConfig = buildPostgresClientConfig(process.env);
const globalForPg = globalThis as typeof globalThis & {
  __corecapitalPgClient?: ReturnType<typeof postgres>;
};
const client =
  globalForPg.__corecapitalPgClient ??
  (pgConfig.mode === "options"
    ? postgres(pgConfig.options)
    : postgres(pgConfig.url, pgConfig.options));

if (process.env.NODE_ENV !== "production") {
  globalForPg.__corecapitalPgClient = client;
}

export const db = drizzle(client, { schema });
export type Database = typeof db;
export * from "./schema";

let cachedDbAvailable: boolean | null = null;
let lastCheckedAt = 0;
const CACHE_TTL_MS = 30_000;
const FAILURE_CACHE_TTL_MS = 5_000;

/**
 * Tests PostgreSQL connectivity with a fast timeout and caches availability
 * so offline development or build phases seamlessly use the seeded fallback store.
 */
export async function checkDbConnection(): Promise<boolean> {
  if (process.env.CORECAPITAL_USE_IN_MEMORY === "true") {
    return false;
  }

  if (process.env.NODE_ENV === "test" && !process.env.TEST_DATABASE_URL) {
    return false;
  }

  const now = Date.now();
  const ttl = cachedDbAvailable ? CACHE_TTL_MS : FAILURE_CACHE_TTL_MS;
  if (cachedDbAvailable !== null && now - lastCheckedAt < ttl) {
    return cachedDbAvailable;
  }

  try {
    await Promise.race([
      client`SELECT 1`,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("DB connection check timed out")), 1500)
      ),
    ]);
    cachedDbAvailable = true;
  } catch {
    cachedDbAvailable = false;
  }

  lastCheckedAt = Date.now();
  return cachedDbAvailable;
}

export function resetDbConnectionCache(): void {
  cachedDbAvailable = null;
  lastCheckedAt = 0;
}
