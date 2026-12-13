import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

it("returns 404 for paths outside the temporary database inspection endpoints", async () => {
  const response = await exports.default.fetch(new Request("https://example.com/"));
  expect(response.status).toBe(404);
  expect(await response.text()).toBe("Not found");
});

it("allows only GET requests to the database-check endpoint", async () => {
  const response = await exports.default.fetch(new Request("https://example.com/_dev/db-check", { method: "POST" }));
  expect(response.status).toBe(405);
  expect(await response.text()).toBe("Method not allowed");
});

it("allows only GET requests to the schema-check endpoint", async () => {
  const response = await exports.default.fetch(new Request("https://example.com/_dev/schema-check", { method: "POST" }));
  expect(response.status).toBe(405);
  expect(await response.text()).toBe("Method not allowed");
});

it("reports when the database-check token binding is not configured", async () => {
  const response = await exports.default.fetch(new Request("https://example.com/_dev/db-check"));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    status: "error",
    code: "DB_CHECK_TOKEN_NOT_CONFIGURED",
  });
});

it("reports when the schema-check token binding is not configured", async () => {
  const response = await exports.default.fetch(new Request("https://example.com/_dev/schema-check"));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    status: "error",
    code: "DB_CHECK_TOKEN_NOT_CONFIGURED",
  });
});

it("allows only POST requests to the migration endpoint", async () => {
  const response = await exports.default.fetch(new Request("https://example.com/_dev/migrate"));
  expect(response.status).toBe(405);
  expect(await response.text()).toBe("Method not allowed");
});

it("requires the protected migration token", async () => {
  const response = await exports.default.fetch(new Request("https://example.com/_dev/migrate", { method: "POST" }));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    status: "error",
    code: "DB_CHECK_TOKEN_NOT_CONFIGURED",
  });
});

it("handles VenuJEE API preflight requests with the configured website origin", async () => {
  const response = await exports.default.fetch(new Request("https://example.com/api/v1/health", {
    method: "OPTIONS",
    headers: { Origin: "https://venujee0.github.io", "Access-Control-Request-Method": "POST" },
  }));
  expect(response.status).toBe(204);
  expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://venujee0.github.io");
  expect(response.headers.get("Access-Control-Allow-Headers")).toBe("Authorization, Content-Type");
  expect(response.headers.get("Access-Control-Allow-Methods")).toContain("DELETE");
});

it("allows only GET requests to the data-count endpoint", async () => {
  const response = await exports.default.fetch(new Request("https://example.com/_dev/data-check", { method: "POST" }));
  expect(response.status).toBe(405);
  expect(await response.text()).toBe("Method not allowed");
});

it("requires the protected token for the data-count endpoint", async () => {
  const response = await exports.default.fetch(new Request("https://example.com/_dev/data-check"));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    status: "error",
    code: "DB_CHECK_TOKEN_NOT_CONFIGURED",
  });
});
