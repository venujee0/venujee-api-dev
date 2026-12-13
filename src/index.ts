import questionBankSchemaSql from "./migrations/0002_question_bank.sql?raw";
import { handleApiRequest } from "./api.ts";
import initialSchemaSql from "./migrations/0001_initial.sql?raw";
import { Client } from "pg";
import { env } from "cloudflare:workers";

type WorkerEnv = typeof env & {
  DB_CHECK_TOKEN?: string;
};

function jsonError(code: string, status: number): Response {
  return Response.json({ status: "error", code }, { status });
}

async function withDatabase<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({
    connectionString: env.HYPERDRIVE.connectionString,
    connectionTimeoutMillis: 10000,
  });

  try {
    await client.connect();
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

function authorizeDatabaseInspection(request: Request): Response | null {
  const expectedToken = (env as WorkerEnv).DB_CHECK_TOKEN;

  if (!expectedToken) {
    return jsonError("DB_CHECK_TOKEN_NOT_CONFIGURED", 503);
  }

  if (request.headers.get("Authorization") !== `Bearer ${expectedToken}`) {
    return jsonError("UNAUTHORIZED", 401);
  }

  return null;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/v1/")) {
      const response = await handleApiRequest(request, withDatabase);
      if (!response) return new Response("Not found", { status: 404 });
      const origin = request.headers.get("Origin");
      const headers = new Headers(response.headers);
      if (origin === "https://venujee0.github.io" || origin === "http://localhost:5173") {
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
        headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
        headers.set("Access-Control-Max-Age", "600");
        headers.append("Vary", "Origin");
      }
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }

    if (!["/_dev/db-check", "/_dev/schema-check", "/_dev/data-check", "/_dev/migrate"].includes(url.pathname)) {
      return new Response("Not found", { status: 404 });
    }

    const expectedMethod = url.pathname === "/_dev/migrate" ? "POST" : "GET";
    if (request.method !== expectedMethod) {
      return new Response("Method not allowed", { status: 405 });
    }

    const authError = authorizeDatabaseInspection(request);
    if (authError) return authError;

    try {
      if (url.pathname === "/_dev/migrate") {
        const migration = await withDatabase(async (client) => {
          await client.query(initialSchemaSql);
          await client.query(questionBankSchemaSql);
          const result = await client.query(`
            SELECT count(*)::int AS table_count
            FROM information_schema.tables
            WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
          `);
          const version = await client.query(
            "SELECT version, name, applied_at FROM schema_migrations WHERE version = $1",
            ["0002"],
          );
          return {
            tableCount: result.rows[0]?.table_count ?? 0,
            migration: version.rows[0] ?? null,
          };
        });

        if (!migration.migration) throw new Error("Question bank migration was not recorded");
        return Response.json({
          status: "ok",
          database: "connected",
          migration: migration.migration,
          tableCount: migration.tableCount,
          safety: "additive-idempotent-no-drop-no-truncate",
        });
      }

      if (url.pathname === "/_dev/db-check") {
        const ok = await withDatabase(async (client) => {
          const result = await client.query("SELECT 1 AS ok");
          return result.rows[0]?.ok === 1;
        });

        if (!ok) throw new Error("Unexpected database test result");

        return Response.json({ status: "ok", database: "connected" });
      }

      if (url.pathname === "/_dev/data-check") {
        const counts = await withDatabase(async (client) => {
          const tables = await client.query(
            "SELECT table_schema, table_name FROM information_schema.tables " +
            "WHERE table_schema NOT IN ('information_schema', 'pg_catalog') " +
            "AND table_schema NOT LIKE 'pg_toast%' AND table_type = 'BASE TABLE' " +
            "ORDER BY table_schema, table_name",
          );
          const rows = [];
          for (const table of tables.rows) {
            const schemaName = String(table.table_schema).replace(/"/g, '""');
            const tableName = String(table.table_name).replace(/"/g, '""');
            const count = await client.query(
              'SELECT count(*)::bigint AS row_count FROM "' + schemaName + '"."' + tableName + '"',
            );
            rows.push({ schema: table.table_schema, table: table.table_name, rowCount: Number(count.rows[0]?.row_count ?? 0) });
          }
          return rows;
        });
        return Response.json({
          status: "ok",
          database: "connected",
          inspection: "read-only-row-counts",
          tableCount: counts.length,
          totalRows: counts.reduce((sum, item) => sum + item.rowCount, 0),
          counts,
        });
      }

      // Read metadata only. No application rows or user data are selected.
      const schema = await withDatabase(async (client) => {
        const schemas = await client.query(`
          SELECT schema_name
          FROM information_schema.schemata
          WHERE schema_name NOT IN ('information_schema', 'pg_catalog')
            AND schema_name NOT LIKE 'pg_toast%'
          ORDER BY schema_name
        `);

        const tables = await client.query(`
          SELECT
            c.table_schema,
            c.table_name,
            c.column_name,
            c.ordinal_position,
            c.data_type,
            c.udt_name,
            c.is_nullable,
            EXISTS (
              SELECT 1
              FROM information_schema.table_constraints tc
              JOIN information_schema.key_column_usage kcu
                ON tc.constraint_catalog = kcu.constraint_catalog
               AND tc.constraint_schema = kcu.constraint_schema
               AND tc.constraint_name = kcu.constraint_name
               AND tc.table_schema = kcu.table_schema
               AND tc.table_name = kcu.table_name
              WHERE tc.constraint_type = 'PRIMARY KEY'
                AND tc.table_schema = c.table_schema
                AND tc.table_name = c.table_name
                AND kcu.column_name = c.column_name
            ) AS is_primary_key
          FROM information_schema.columns c
          JOIN information_schema.tables t
            ON t.table_schema = c.table_schema
           AND t.table_name = c.table_name
          WHERE c.table_schema NOT IN ('information_schema', 'pg_catalog')
            AND c.table_schema NOT LIKE 'pg_toast%'
            AND t.table_type = 'BASE TABLE'
          ORDER BY c.table_schema, c.table_name, c.ordinal_position
        `);

        const foreignKeys = await client.query(`
          SELECT
            tc.table_schema,
            tc.table_name,
            kcu.column_name,
            ccu.table_name AS referenced_table,
            ccu.column_name AS referenced_column,
            tc.constraint_name
          FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage kcu
            ON tc.constraint_catalog = kcu.constraint_catalog
           AND tc.constraint_schema = kcu.constraint_schema
           AND tc.constraint_name = kcu.constraint_name
           AND tc.table_schema = kcu.table_schema
           AND tc.table_name = kcu.table_name
          JOIN information_schema.constraint_column_usage ccu
            ON ccu.constraint_catalog = tc.constraint_catalog
           AND ccu.constraint_schema = tc.constraint_schema
           AND ccu.constraint_name = tc.constraint_name
          WHERE tc.constraint_type = 'FOREIGN KEY'
            AND tc.table_schema NOT IN ('information_schema', 'pg_catalog')
            AND tc.table_schema NOT LIKE 'pg_toast%'
          ORDER BY tc.table_schema, tc.table_name, tc.constraint_name, kcu.ordinal_position
        `);

        const grouped = new Map<string, Map<string, Array<Record<string, unknown>>>>();
        for (const row of tables.rows) {
          const schemaName = String(row.table_schema);
          const tableName = String(row.table_name);
          const schemaTables = grouped.get(schemaName) ?? new Map<string, Array<Record<string, unknown>>>();
          const columns = schemaTables.get(tableName) ?? [];
          columns.push({
            name: row.column_name,
            position: row.ordinal_position,
            dataType: row.data_type,
            databaseType: row.udt_name,
            nullable: row.is_nullable === "YES",
            primaryKey: row.is_primary_key,
          });
          schemaTables.set(tableName, columns);
          grouped.set(schemaName, schemaTables);
        }

        const tableList = Array.from(grouped, ([schemaName, schemaTables]) => ({
          schema: schemaName,
          tables: Array.from(schemaTables, ([name, columns]) => ({ name, columns })),
        }));

        return {
          schemas: schemas.rows.map((row) => row.schema_name),
          schemaCount: schemas.rowCount,
          tableCount: tables.rows.reduce((count, row, index, all) =>
            index === 0 || row.table_schema !== all[index - 1]?.table_schema ||
            row.table_name !== all[index - 1]?.table_name ? count + 1 : count, 0),
          tables: tableList,
          foreignKeys: foreignKeys.rows.map((row) => ({
            schema: row.table_schema,
            table: row.table_name,
            column: row.column_name,
            referencesTable: row.referenced_table,
            referencesColumn: row.referenced_column,
            constraint: row.constraint_name,
          })),
        };
      });

      return Response.json({
        status: "ok",
        database: "connected",
        inspection: "read-only-schema-metadata",
        ...schema,
      });
    } catch (error) {
      console.error(
        "Database inspection failed:",
        error instanceof Error ? error.message : "Unknown error",
      );

      return jsonError("DATABASE_INSPECTION_FAILED", 503);
    }
  },
} satisfies ExportedHandler;
