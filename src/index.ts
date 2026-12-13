import { Client } from "pg";
import { env } from "cloudflare:workers";

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // This test is restricted to local development only.
    if (
      url.hostname !== "localhost" &&
      url.hostname !== "127.0.0.1"
    ) {
      return new Response("Not found", { status: 404 });
    }

    if (url.pathname !== "/_dev/db-check") {
      return new Response("Not found", { status: 404 });
    }

    const client = new Client({
      connectionString: env.HYPERDRIVE.connectionString,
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
