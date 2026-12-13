import { expect, it } from "vite-plus/test";
import { answersMatch, handleApiRequest } from "../src/api.ts";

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

it("compares single-choice answers exactly", () => {
  expect(answersMatch("B", "B", "single_choice")).toBe(true);
  expect(answersMatch("B", "C", "single_choice")).toBe(false);
});

it("compares multiple-choice answer sets without depending on option order", () => {
  expect(answersMatch(["A", "C"], ["C", "A"], "multiple_choice")).toBe(true);
  expect(answersMatch(["A", "C"], ["A", "B"], "multiple_choice")).toBe(false);
});

it("uses a small relative tolerance for numerical answers", () => {
  expect(answersMatch(2.5, 2.5000001, "numerical")).toBe(true);
  expect(answersMatch(2.5, 2.6, "numerical")).toBe(false);
});

it("requires exact integer answers", () => {
  expect(answersMatch(7, 7, "integer")).toBe(true);
  expect(answersMatch(7, 7.01, "integer")).toBe(false);
});
