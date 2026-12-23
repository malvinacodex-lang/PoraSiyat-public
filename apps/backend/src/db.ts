import pg from "pg";

export function createPool(connectionString: string) {
  const pool = new pg.Pool({
    options: "-c timezone=UTC",
    connectionString, max: 10, connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000, statement_timeout: 5000,
  });
  pool.on("error", () => console.error("Сбой фонового подключения PostgreSQL"));
  return pool;
}
