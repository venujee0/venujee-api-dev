import { exports } from "cloudflare:workers";
import { expect, it } from "vite-plus/test";

it("returns 404 for paths outside the temporary database-check endpoint", async () => {
	const response = await exports.default.fetch(
		new Request("https://example.com/"),
	);

	expect(response.status).toBe(404);
	expect(await response.text()).toBe("Not found");
});

it("allows only GET requests to the database-check endpoint", async () => {
	const response = await exports.default.fetch(
		new Request("https://example.com/_dev/db-check", {
			method: "POST",
		}),
	);

	expect(response.status).toBe(405);
	expect(await response.text()).toBe("Method not allowed");
});

it("rejects database-check requests without a valid bearer token", async () => {
	const response = await exports.default.fetch(
		new Request("https://example.com/_dev/db-check"),
	);

	expect(response.status).toBe(401);
	expect(await response.text()).toBe("Unauthorized");
});
