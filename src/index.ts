import { Client } from "pg";
import { env } from "cloudflare:workers";

type WorkerEnv = typeof env & {
  DB_CHECK_TOKEN?: string;
};

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname !== "/_dev/db-check") {
      return new Response("Not found", { status: 404 });
    }

    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405 });
    }

    const expectedToken = (env as WorkerEnv).DB_CHECK_TOKEN;

    if (!expectedToken) {
      return Response.json(
        { status: "error", code: "DB_CHECK_TOKEN_NOT_CONFIGURED" },
        { status: 503 },
      );
    }

    const authorization = request.headers.get("Authorization");
    if (authorization !== `Bearer ${expectedToken}`) {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(expectedToken),
      );
      const expectedFingerprint = Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");

      return Response.json(
        {
          status: "error",
          code: "INVALID_DB_CHECK_TOKEN",
          authorizationHeaderPresent: authorization !== null,
          authorizationHeaderLength: authorization?.length ?? 0,
          tokenFingerprintMatches:
            request.headers.get("X-DB-Check-Fingerprint") === expectedFingerprint,
        },
        { status: 401 },
      );
    }

    const client = new Client({
      connectionString: env.HYPERDRIVE.connectionString,
      connectionTimeoutMillis: 10000,
    });

    try {
      await client.connect();
      const result = await client.query("SELECT 1 AS ok");

      if (result.rows[0]?.ok !== 1) {
        throw new Error("Unexpected database test result");
      }

      return Response.json({
        status: "ok",
        database: "connected",
      });
    } catch (error) {
      console.error(
        "Database test failed:",
        error instanceof Error ? error.message : "Unknown error",
      );

      return Response.json(
        { status: "error", message: "Database connection test failed" },
        { status: 503 },
      );
    } finally {
      await client.end().catch(() => {});
    }
  },
} satisfies ExportedHandler;
