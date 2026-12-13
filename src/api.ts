import type { Client } from "pg";

type DbRunner = <T>(work: (client: Client) => Promise<T>) => Promise<T>;
type PublicUser = {
  id: string; email: string; display_name: string; class_level: number | null;
  role: "student" | "admin"; auth_provider: string; email_verified_at: string | null; created_at: string;
};

const encoder = new TextEncoder();
const PBKDF2_ITERATIONS = 210_000;
const SESSION_DAYS = 30;

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
async function sha256(value: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}
async function passwordHash(password: string, saltHex?: string): Promise<string> {
  const salt = saltHex
    ? Uint8Array.from(saltHex.match(/.{2}/g) ?? [], (part) => Number.parseInt(part, 16))
    : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS }, key, 256,
  );
  return "pbkdf2-sha256$" + PBKDF2_ITERATIONS + "$" + toHex(salt) + "$" + toHex(new Uint8Array(bits));
}
async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, iterations, salt, expected] = stored.split("$");
  if (scheme !== "pbkdf2-sha256" || Number(iterations) !== PBKDF2_ITERATIONS || !salt || !expected) return false;
  const actualHash = (await passwordHash(password, salt)).split("$")[3] ?? "";
  if (actualHash.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ actualHash.charCodeAt(i);
  return difference === 0;
}
function validEmail(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}
async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get("Content-Length") ?? 0);
  if (length > 16_384) return null;
  try {
    const value: unknown = await request.json();
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}
async function applyRateLimit(client: Client, request: Request, scope: string, limit: number): Promise<boolean> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const key = scope + ":" + await sha256(ip);
  const result = await client.query(
    "INSERT INTO api_rate_limits(rate_key, window_started_at, request_count) VALUES ($1, now(), 1) " +
    "ON CONFLICT (rate_key) DO UPDATE SET " +
    "request_count = CASE WHEN api_rate_limits.window_started_at < now() - interval '15 minutes' THEN 1 ELSE api_rate_limits.request_count + 1 END, " +
    "window_started_at = CASE WHEN api_rate_limits.window_started_at < now() - interval '15 minutes' THEN now() ELSE api_rate_limits.window_started_at END, " +
    "updated_at = now() RETURNING request_count",
    [key],
  );
  return Number(result.rows[0]?.request_count ?? limit + 1) <= limit;
}
async function currentUser(client: Client, request: Request): Promise<PublicUser | null> {
  const authorization = request.headers.get("Authorization") ?? "";
  const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(authorization);
  if (!match) return null;
  const result = await client.query(
    "SELECT u.id, u.email, u.display_name, u.class_level, u.role, u.auth_provider, u.email_verified_at, u.created_at " +
    "FROM auth_sessions s JOIN users u ON u.id = s.user_id " +
    "WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.status = 'active' LIMIT 1",
    [await sha256(match[1])],
  );
  return (result.rows[0] as PublicUser | undefined) ?? null;
}
async function createSession(client: Client, userId: string, request: Request): Promise<string> {
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  await client.query(
    "INSERT INTO auth_sessions(user_id, token_hash, user_agent, expires_at) VALUES ($1, $2, $3, now() + ($4 || ' days')::interval)",
    [userId, await sha256(token), (request.headers.get("User-Agent") ?? "").slice(0, 500), String(SESSION_DAYS)],
  );
  await client.query("UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1", [userId]);
  await client.query("INSERT INTO user_activity(user_id, event_type, details) VALUES ($1, 'login', '{\"method\":\"password\"}'::jsonb)", [userId]);
  return token;
}
async function audit(client: Client, userId: string, action: string, resourceType: string, resourceId?: string): Promise<void> {
  await client.query("INSERT INTO audit_logs(actor_user_id, action, resource_type, resource_id) VALUES ($1, $2, $3, $4)",
    [userId, action, resourceType, resourceId ?? null]);
}

export async function handleApiRequest(request: Request, withDatabase: DbRunner): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/api/v1/")) return null;
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });

  try {
    return await withDatabase(async (client) => {
      if (path === "/api/v1/health" && request.method === "GET") {
        await client.query("SELECT 1");
        return json({ status: "ok", database: "connected", apiVersion: "v1" });
      }

      if (path === "/api/v1/auth/register" && request.method === "POST") {
        if (!(await applyRateLimit(client, request, "register", 8))) return json({ error: "RATE_LIMITED" }, 429);
        const body = await readBody(request);
        const email = typeof body?.email === "string" ? body.email.trim() : "";
        const displayName = typeof body?.displayName === "string" ? body.displayName.trim() : "";
        const password = typeof body?.password === "string" ? body.password : "";
        const classLevel = body?.classLevel === 11 || body?.classLevel === 12 ? body.classLevel : null;
        if (!validEmail(email) || displayName.length < 2 || displayName.length > 80 || password.length < 12 || password.length > 128) {
          return json({ error: "INVALID_REGISTRATION", message: "Provide a valid email, name, and password of 12–128 characters." }, 400);
        }
        const hash = await passwordHash(password);
        try {
          const created = await client.query(
            "INSERT INTO users(email, display_name, class_level, password_hash, auth_provider) VALUES ($1, $2, $3, $4, 'password') " +
            "RETURNING id, email, display_name, class_level, role, auth_provider, email_verified_at, created_at",
            [email, displayName, classLevel, hash],
          );
          const user = created.rows[0] as PublicUser;
          const token = await createSession(client, user.id, request);
          await audit(client, user.id, "auth.register", "user", user.id);
          return json({ user, token, tokenType: "Bearer", expiresIn: SESSION_DAYS * 86400 }, 201);
        } catch (error) {
          if (error && typeof error === "object" && "code" in error && error.code === "23505") {
            return json({ error: "EMAIL_ALREADY_REGISTERED" }, 409);
          }
          throw error;
        }
      }

      if (path === "/api/v1/auth/login" && request.method === "POST") {
        if (!(await applyRateLimit(client, request, "login", 15))) return json({ error: "RATE_LIMITED" }, 429);
        const body = await readBody(request);
        const email = typeof body?.email === "string" ? body.email.trim() : "";
        const password = typeof body?.password === "string" ? body.password : "";
        if (!validEmail(email) || password.length < 1 || password.length > 128) return json({ error: "INVALID_CREDENTIALS" }, 400);
        const found = await client.query(
          "SELECT id, email, display_name, class_level, role, auth_provider, email_verified_at, created_at, password_hash, status " +
          "FROM users WHERE email_normalized = lower(trim($1)) LIMIT 1",
          [email],
        );
        const row = found.rows[0];
        if (!row || row.status !== "active" || !row.password_hash ||
            !(await verifyPassword(password, String(row.password_hash)))) return json({ error: "INVALID_CREDENTIALS" }, 401);
        const user: PublicUser = {
          id: row.id, email: row.email, display_name: row.display_name, class_level: row.class_level,
          role: row.role, auth_provider: row.auth_provider, email_verified_at: row.email_verified_at, created_at: row.created_at,
        };
        const token = await createSession(client, user.id, request);
        return json({ user, token, tokenType: "Bearer", expiresIn: SESSION_DAYS * 86400 });
      }

      if (path === "/api/v1/auth/logout" && request.method === "POST") {
        const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(request.headers.get("Authorization") ?? "");
        if (!match) return json({ error: "UNAUTHENTICATED" }, 401);
        await client.query("UPDATE auth_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [await sha256(match[1])]);
        return json({ status: "ok" });
      }

      if (path === "/api/v1/auth/me" && request.method === "GET") {
        const user = await currentUser(client, request);
        return user ? json({ user }) : json({ error: "UNAUTHENTICATED" }, 401);
      }

      const user = await currentUser(client, request);
      if (!user) return json({ error: "UNAUTHENTICATED" }, 401);

      if (path === "/api/v1/activity" && request.method === "POST") {
        const body = await readBody(request);
        const eventType = typeof body?.eventType === "string" ? body.eventType.trim() : "";
        const allowed = new Set(["page_view", "profile_confirmed", "study_opened", "test_started", "test_submitted"]);
        if (!allowed.has(eventType)) return json({ error: "INVALID_EVENT_TYPE" }, 400);
        const details = body?.details && typeof body.details === "object" && !Array.isArray(body.details)
          ? JSON.stringify(body.details).slice(0, 4000) : "{}";
        await client.query("INSERT INTO user_activity(user_id, event_type, details) VALUES ($1, $2, $3::jsonb)", [user.id, eventType, details]);
        return json({ status: "recorded" }, 201);
      }

      if (path === "/api/v1/feedback" && request.method === "POST") {
        const body = await readBody(request);
        const category = typeof body?.category === "string" ? body.category.trim().slice(0, 60) : "";
        const message = typeof body?.message === "string" ? body.message.trim() : "";
        if (!category || message.length < 5 || message.length > 5000) return json({ error: "INVALID_FEEDBACK" }, 400);
        const result = await client.query("INSERT INTO feedback(user_id, category, message) VALUES ($1, $2, $3) RETURNING id, status, created_at",
          [user.id, category, message]);
        return json({ feedback: result.rows[0] }, 201);
      }

      if (path === "/api/v1/help-requests" && request.method === "POST") {
        const body = await readBody(request);
        const subject = typeof body?.subject === "string" ? body.subject.trim().slice(0, 160) : "";
        const message = typeof body?.message === "string" ? body.message.trim() : "";
        if (subject.length < 3 || message.length < 5 || message.length > 5000) return json({ error: "INVALID_HELP_REQUEST" }, 400);
        const result = await client.query("INSERT INTO help_requests(user_id, subject, message) VALUES ($1, $2, $3) RETURNING id, status, created_at",
          [user.id, subject, message]);
        return json({ request: result.rows[0] }, 201);
      }

      if (path === "/api/v1/reports" && request.method === "POST") {
        const body = await readBody(request);
        const reportType = typeof body?.reportType === "string" ? body.reportType.trim().slice(0, 60) : "";
        const details = typeof body?.details === "string" ? body.details.trim() : "";
        const targetType = typeof body?.targetType === "string" ? body.targetType.slice(0, 60) : null;
        const targetId = typeof body?.targetId === "string" ? body.targetId.slice(0, 160) : null;
        if (!reportType || details.length < 5 || details.length > 5000) return json({ error: "INVALID_REPORT" }, 400);
        const result = await client.query("INSERT INTO reports(user_id, report_type, target_type, target_id, details) VALUES ($1, $2, $3, $4, $5) RETURNING id, status, created_at",
          [user.id, reportType, targetType, targetId, details]);
        return json({ report: result.rows[0] }, 201);
      }

      if (path === "/api/v1/notifications" && request.method === "GET") {
        const result = await client.query("SELECT id, title, body, payload, read_at, created_at FROM notifications WHERE user_id = $1 OR user_id IS NULL ORDER BY created_at DESC LIMIT 100", [user.id]);
        return json({ notifications: result.rows });
      }

      if (path === "/api/v1/admin/overview" && request.method === "GET") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const counts = await client.query(
          "SELECT (SELECT count(*)::int FROM users WHERE status = 'active') AS active_users, " +
          "(SELECT count(*)::int FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > now()) AS active_sessions, " +
          "(SELECT count(*)::int FROM feedback WHERE status IN ('open', 'reviewing')) AS open_feedback, " +
          "(SELECT count(*)::int FROM help_requests WHERE status IN ('open', 'in_progress')) AS open_help_requests, " +
          "(SELECT count(*)::int FROM reports WHERE status IN ('open', 'reviewing')) AS open_reports, " +
          "(SELECT count(*)::int FROM test_attempts) AS test_attempts, " +
          "(SELECT count(*)::int FROM pyq_attempts) AS pyq_attempts",
        );
        return json({ overview: counts.rows[0] });
      }

      return json({ error: "NOT_FOUND" }, 404);
    });
  } catch (error) {
    console.error("VenuJEE API request failed:", error instanceof Error ? error.message : "Unknown error");
    return json({ error: "INTERNAL_ERROR" }, 500);
  }
}
