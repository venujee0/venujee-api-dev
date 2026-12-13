import { expect, it } from "vite-plus/test";
import { handleApiRequest } from "../src/api.ts";

const fakeClient = { query: async () => ({ rows: [] }) };
const fakeDb = (async (work: (client: never) => Promise<unknown>) =>
  work(fakeClient as never)) as unknown as Parameters<typeof handleApiRequest>[1];

it("answers API preflight without opening a database connection", async () => {
  const response = await handleApiRequest(
    new Request("https://example.com/api/v1/health", { method: "OPTIONS" }),
    (async () => { throw new Error("Database should not be accessed"); }) as unknown as Parameters<typeof handleApiRequest>[1],
  );
  expect(response?.status).toBe(204);
});

it("rejects unauthenticated access to the current-account endpoint", async () => {
  const response = await handleApiRequest(
    new Request("https://example.com/api/v1/auth/me"),
    fakeDb,
  );
  expect(response?.status).toBe(401);
  expect(await response?.json()).toEqual({ error: "UNAUTHENTICATED" });
});

it("rejects unauthenticated feedback submissions", async () => {
  const response = await handleApiRequest(
    new Request("https://example.com/api/v1/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: "site", message: "Test feedback" }),
    }),
    fakeDb,
  );
  expect(response?.status).toBe(401);
});
