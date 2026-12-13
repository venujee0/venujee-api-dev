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
async function readBody(request: Request, maxBytes = 16_384): Promise<Record<string, unknown> | null> {
  const declaredLength = Number(request.headers.get("Content-Length") ?? 0);
  if (declaredLength > maxBytes || !request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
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


function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, stableValue(item)]));
  }
  return value;
}
export function answersMatch(expected: unknown, actual: unknown, type: string): boolean {
  if (expected === null || expected === undefined || actual === null || actual === undefined) return false;
  if (type === "numerical" || type === "integer") {
    const a = Number(expected);
    const b = Number(actual);
    return Number.isFinite(a) && Number.isFinite(b) &&
      (type === "integer" ? a === b : Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)));
  }
  return JSON.stringify(stableValue(expected)) === JSON.stringify(stableValue(actual));
}

export async function handleApiRequest(request: Request, withDatabase: DbRunner): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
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
      if (!(await applyRateLimit(client, request, "api:" + user.id, 300))) return json({ error: "RATE_LIMITED" }, 429);




      if (path === "/api/v1/auth/change-password" && request.method === "POST") {
        const body = await readBody(request);
        const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
        const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";
        if (newPassword.length < 12 || newPassword.length > 128) {
          return json({ error: "INVALID_NEW_PASSWORD", message: "New password must contain 12–128 characters." }, 400);
        }
        const account = await client.query("SELECT password_hash FROM users WHERE id = $1 AND status = 'active'", [user.id]);
        if (!account.rows[0]?.password_hash) return json({ error: "PASSWORD_LOGIN_NOT_ENABLED" }, 409);
        if (!(await verifyPassword(currentPassword, String(account.rows[0].password_hash)))) {
          return json({ error: "CURRENT_PASSWORD_INCORRECT" }, 401);
        }
        const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(request.headers.get("Authorization") ?? "");
        if (!match) return json({ error: "UNAUTHENTICATED" }, 401);
        const currentTokenHash = await sha256(match[1]);
        await client.query("UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2", [await passwordHash(newPassword), user.id]);
        await client.query("UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND token_hash <> $2 AND revoked_at IS NULL", [user.id, currentTokenHash]);
        await audit(client, user.id, "auth.password.change", "user", user.id);
        return json({ status: "password_changed", otherSessionsRevoked: true });
      }

      if (path === "/api/v1/auth/sessions" && request.method === "GET") {
        const result = await client.query(
          "SELECT id, user_agent, expires_at, revoked_at, created_at, last_seen_at FROM auth_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50",
          [user.id],
        );
        return json({ sessions: result.rows });
      }

      const ownSessionRevoke = /^\/api\/v1\/auth\/sessions\/([0-9a-f-]{36})$/.exec(path);
      if (ownSessionRevoke && request.method === "DELETE") {
        const result = await client.query(
          "UPDATE auth_sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id",
          [ownSessionRevoke[1], user.id],
        );
        return result.rows[0] ? json({ status: "revoked" }) : json({ error: "SESSION_NOT_FOUND" }, 404);
      }

      if (path === "/api/v1/profile" && request.method === "GET") {
        return json({ user });
      }

      if (path === "/api/v1/profile" && request.method === "PATCH") {
        const body = await readBody(request);
        const displayName = typeof body?.displayName === "string" ? body.displayName.trim() : user.display_name;
        const classLevel = body?.classLevel === null ? null :
          body?.classLevel === 11 || body?.classLevel === 12 ? body.classLevel : user.class_level;
        if (displayName.length < 2 || displayName.length > 80) return json({ error: "INVALID_PROFILE" }, 400);
        const result = await client.query(
          "UPDATE users SET display_name = $1, class_level = $2, updated_at = now() WHERE id = $3 " +
          "RETURNING id, email, display_name, class_level, role, auth_provider, email_verified_at, created_at",
          [displayName, classLevel, user.id],
        );
        await audit(client, user.id, "profile.update", "user", user.id);
        return json({ user: result.rows[0] });
      }

      if (path === "/api/v1/my/attempts" && request.method === "GET") {
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 30));
        const [tests, pyqs] = await Promise.all([
          client.query("SELECT id, test_id, attempt_type, status, started_at, submitted_at, score, max_score, correct_count, incorrect_count, unanswered_count FROM test_attempts WHERE user_id = $1 ORDER BY started_at DESC LIMIT $2", [user.id, limit]),
          client.query("SELECT id, exam, exam_year, session_label, subject, chapter_id, question_id, is_correct, time_taken_seconds, attempted_at FROM pyq_attempts WHERE user_id = $1 ORDER BY attempted_at DESC LIMIT $2", [user.id, limit]),
        ]);
        return json({ testAttempts: tests.rows, pyqAttempts: pyqs.rows });
      }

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



      if (path === "/api/v1/question-bank" && request.method === "GET") {
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 30));
        const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
        const filters: string[] = [];
        const values: unknown[] = [];
        const addFilter = (column: string, value: unknown) => {
          if (typeof value !== "string" || !value.trim()) return;
          values.push(value.trim());
          filters.push(column + " = $" + values.length);
        };
        addFilter("subject", url.searchParams.get("subject"));
        addFilter("chapter_id", url.searchParams.get("chapterId"));
        addFilter("topic_id", url.searchParams.get("topicId"));
        addFilter("difficulty", url.searchParams.get("difficulty"));
        addFilter("exam", url.searchParams.get("exam"));
        if (url.searchParams.get("classLevel") === "11" || url.searchParams.get("classLevel") === "12") {
          values.push(Number(url.searchParams.get("classLevel")));
          filters.push("class_level = $" + values.length);
        }
        if (url.searchParams.get("pyq") === "true") filters.push("is_pyq = true");
        values.push(limit);
        const limitParam = values.length;
        values.push(offset);
        const result = await client.query(
          "SELECT id, external_id, class_level, subject, chapter_id, topic_id, exam, exam_year, session_label, question_type, question, options, difficulty, source, is_pyq, marks, negative_marks " +
          "FROM question_bank_items " + (filters.length ? "WHERE " + filters.join(" AND ") : "") +
          " ORDER BY created_at DESC LIMIT $" + limitParam + " OFFSET $" + values.length,
          values,
        );
        return json({ questions: result.rows, limit, offset });
      }

      const bankQuestion = /^\/api\/v1\/question-bank\/([0-9a-f-]{36})$/.exec(path);
      if (bankQuestion && request.method === "GET") {
        const result = await client.query(
          "SELECT id, external_id, class_level, subject, chapter_id, topic_id, exam, exam_year, session_label, question_type, question, options, difficulty, source, is_pyq, marks, negative_marks FROM question_bank_items WHERE id = $1",
          [bankQuestion[1]],
        );
        return result.rows[0] ? json({ question: result.rows[0] }) : json({ error: "QUESTION_NOT_FOUND" }, 404);
      }

      const bankAnswer = /^\/api\/v1\/question-bank\/([0-9a-f-]{36})\/answer$/.exec(path);
      if (bankAnswer && request.method === "POST") {
        const body = await readBody(request);
        if (body?.selectedAnswer === undefined) return json({ error: "ANSWER_REQUIRED" }, 400);
        const item = await client.query(
          "SELECT id, external_id, exam, exam_year, session_label, subject, chapter_id, question_type, answer_key, explanation, marks, negative_marks FROM question_bank_items WHERE id = $1",
          [bankAnswer[1]],
        );
        const q = item.rows[0];
        if (!q) return json({ error: "QUESTION_NOT_FOUND" }, 404);
        const isCorrect = answersMatch(q.answer_key, body.selectedAnswer, q.question_type);
        const timeTaken = Number.isInteger(body.timeTakenSeconds) && Number(body.timeTakenSeconds) >= 0
          ? Number(body.timeTakenSeconds) : null;
        const attempt = await client.query(
          "INSERT INTO pyq_attempts(user_id, exam, exam_year, session_label, subject, chapter_id, question_id, selected_answer, is_correct, time_taken_seconds) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) RETURNING id, attempted_at",
          [user.id, q.exam ?? "Practice", q.exam_year, q.session_label, q.subject, q.chapter_id,
            q.external_id, JSON.stringify(body.selectedAnswer), isCorrect, timeTaken],
        );
        return json({
          attempt: attempt.rows[0],
          result: { isCorrect, score: isCorrect ? Number(q.marks) : -Number(q.negative_marks), correctAnswer: q.answer_key, explanation: q.explanation },
        }, 201);
      }

      if (path === "/api/v1/admin/question-bank/import" && request.method === "POST") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const body = await readBody(request, 1_000_000);
        if (!Array.isArray(body?.records) || body.records.length < 1 || body.records.length > 500) {
          return json({ error: "INVALID_IMPORT_BATCH", message: "Submit between 1 and 500 records per batch." }, 400);
        }
        const batch = await client.query(
          "INSERT INTO question_bank_import_batches(source_system, source_file, total_records, started_by, metadata) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING id",
          [typeof body.sourceSystem === "string" ? body.sourceSystem.slice(0, 80) : "manual",
            typeof body.sourceFile === "string" ? body.sourceFile.slice(0, 240) : null,
            body.records.length, user.id, JSON.stringify(body.metadata && typeof body.metadata === "object" ? body.metadata : {})],
        );
        const batchId = batch.rows[0].id;
        let imported = 0;
        let skipped = 0;
        let failed = 0;
        for (const raw of body.records) {
          const q = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
          const externalId = typeof q.externalId === "string" ? q.externalId.trim().slice(0, 180) : "";
          const questionType = typeof q.questionType === "string" ? q.questionType : "";
          if (!externalId || typeof q.subject !== "string" || !q.question || q.answerKey === undefined ||
              !["single_choice", "multiple_choice", "numerical", "integer", "assertion_reason", "comprehension"].includes(questionType)) {
            failed++;
            continue;
          }
          try {
            const inserted = await client.query(
              "INSERT INTO question_bank_items(external_id, class_level, subject, chapter_id, topic_id, exam, exam_year, session_label, question_type, question, options, answer_key, explanation, difficulty, source, is_pyq, marks, negative_marks, import_batch_id, created_by) " +
              "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb,$14,$15,$16,$17,$18,$19,$20) " +
              "ON CONFLICT (external_id) DO NOTHING RETURNING id",
              [externalId, q.classLevel === 11 || q.classLevel === 12 ? q.classLevel : null,
                q.subject.slice(0, 40), typeof q.chapterId === "string" ? q.chapterId.slice(0, 120) : null,
                typeof q.topicId === "string" ? q.topicId.slice(0, 120) : null,
                typeof q.exam === "string" ? q.exam.slice(0, 60) : null,
                Number.isInteger(q.examYear) ? q.examYear : null,
                typeof q.sessionLabel === "string" ? q.sessionLabel.slice(0, 60) : null,
                questionType, JSON.stringify(q.question), q.options === undefined ? null : JSON.stringify(q.options),
                JSON.stringify(q.answerKey), q.explanation === undefined ? null : JSON.stringify(q.explanation),
                typeof q.difficulty === "string" ? q.difficulty : null,
                typeof q.source === "string" ? q.source.slice(0, 160) : null, q.isPyq === true,
                Number(q.marks) || 4, Number(q.negativeMarks) || 1, batchId, user.id],
            );
            if (inserted.rowCount) imported++;
            else skipped++;
          } catch {
            failed++;
          }
        }
        const status = failed > 0 ? "completed_with_errors" : "completed";
        await client.query(
          "UPDATE question_bank_import_batches SET imported_records=$1, skipped_records=$2, failed_records=$3, status=$4, completed_at=now() WHERE id=$5",
          [imported, skipped, failed, status, batchId],
        );
        await audit(client, user.id, "question_bank.import", "import_batch", batchId);
        return json({ batchId, total: body.records.length, imported, skipped, failed, status }, 201);
      }

      if (path === "/api/v1/admin/question-bank/imports" && request.method === "GET") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const result = await client.query(
          "SELECT id, source_system, source_file, total_records, imported_records, skipped_records, failed_records, status, started_at, completed_at FROM question_bank_import_batches ORDER BY started_at DESC LIMIT 100",
        );
        return json({ imports: result.rows });
      }

      if (path === "/api/v1/tests" && request.method === "GET") {
        const result = await client.query(
          "SELECT id, title, description, class_level, subject, duration_seconds, total_marks, negative_marks, question_count, language, published_at FROM mock_tests WHERE status = 'published' ORDER BY published_at DESC LIMIT 100",
        );
        return json({ tests: result.rows });
      }

      const testMatch = /^\/api\/v1\/tests\/([0-9a-f-]{36})(?:\/(start|submit))?$/.exec(path);
      if (testMatch) {
        const testId = testMatch[1];
        const action = testMatch[2] ?? "detail";
        if (action === "detail" && request.method === "GET") {
          const test = await client.query(
            "SELECT id, title, description, class_level, subject, duration_seconds, total_marks, negative_marks, question_count, language FROM mock_tests WHERE id = $1 AND status = 'published'",
            [testId],
          );
          if (!test.rows[0]) return json({ error: "TEST_NOT_FOUND" }, 404);
          const questions = await client.query(
            "SELECT id, position, question_type, subject, chapter_id, topic_id, question, options, marks, negative_marks FROM mock_test_questions WHERE test_id = $1 ORDER BY position",
            [testId],
          );
          return json({ test: test.rows[0], questions: questions.rows });
        }
        if (action === "start" && request.method === "POST") {
          const test = await client.query("SELECT id FROM mock_tests WHERE id = $1 AND status = 'published'", [testId]);
          if (!test.rows[0]) return json({ error: "TEST_NOT_FOUND" }, 404);
          const result = await client.query(
            "INSERT INTO test_attempts(user_id, test_id, attempt_type, status) VALUES ($1, $2, 'mock', 'in_progress') RETURNING id, started_at",
            [user.id, testId],
          );
          await client.query("INSERT INTO user_activity(user_id, event_type, details) VALUES ($1, 'test_started', jsonb_build_object('testId', $2))",
            [user.id, testId]);
          return json({ attempt: result.rows[0] }, 201);
        }
        if (action === "submit" && request.method === "POST") {
          const body = await readBody(request);
          const attemptId = typeof body?.attemptId === "string" ? body.attemptId : "";
          const answers = body?.answers && typeof body.answers === "object" && !Array.isArray(body.answers)
            ? body.answers as Record<string, unknown> : null;
          if (!/^[0-9a-f-]{36}$/i.test(attemptId) || !answers) return json({ error: "INVALID_SUBMISSION" }, 400);
          await client.query("BEGIN");
          try {
            const attempt = await client.query(
              "SELECT a.id, a.started_at, t.duration_seconds FROM test_attempts a JOIN mock_tests t ON t.id = a.test_id WHERE a.id = $1 AND a.test_id = $2 AND a.user_id = $3 AND a.status = 'in_progress' FOR UPDATE OF a",
              [attemptId, testId, user.id],
            );
            if (!attempt.rows[0]) {
              await client.query("ROLLBACK");
              return json({ error: "ATTEMPT_NOT_FOUND_OR_ALREADY_SUBMITTED" }, 409);
            }
            const elapsedSeconds = Math.max(0, Math.floor((Date.now() - new Date(attempt.rows[0].started_at).getTime()) / 1000));
            const durationSeconds = Number(attempt.rows[0].duration_seconds);
            const timeExpired = elapsedSeconds > durationSeconds;
            const questions = await client.query(
              "SELECT id, question_type, answer_key, explanation, marks, negative_marks FROM mock_test_questions WHERE test_id = $1 ORDER BY position",
              [testId],
            );
            let score = 0;
            let correct = 0;
            let incorrect = 0;
            let unanswered = 0;
            const review = [];
            for (const question of questions.rows) {
              const selected = answers[String(question.id)];
              const hasAnswer = selected !== undefined && selected !== null && selected !== "";
              if (!hasAnswer) unanswered++;
              else if (answersMatch(question.answer_key, selected, question.question_type)) {
                correct++;
                score += Number(question.marks);
              } else {
                incorrect++;
                score -= Number(question.negative_marks);
              }
              review.push({
                questionId: question.id,
                selectedAnswer: hasAnswer ? selected : null,
                correctAnswer: question.answer_key,
                explanation: question.explanation,
                isCorrect: hasAnswer ? answersMatch(question.answer_key, selected, question.question_type) : false,
              });
            }
            const summary = { correct, incorrect, unanswered, total: questions.rows.length };
            const maxScore = questions.rows.reduce((sum, q) => sum + Number(q.marks), 0);
            const elapsed = await client.query(
              "UPDATE test_attempts SET status = $1, submitted_at = now(), time_taken_seconds = $2, score = $3, max_score = $4, correct_count = $5, incorrect_count = $6, unanswered_count = $7, answers = $8::jsonb, result_summary = $9::jsonb WHERE id = $10 RETURNING submitted_at, time_taken_seconds",
              [timeExpired ? "expired" : "evaluated", Math.min(elapsedSeconds, durationSeconds), score, maxScore,
                correct, incorrect, unanswered, JSON.stringify(answers), JSON.stringify(summary), attemptId],
            );
            await client.query("INSERT INTO user_activity(user_id, event_type, details) VALUES ($1, 'test_submitted', jsonb_build_object('testId', $2, 'attemptId', $3, 'score', $4))",
              [user.id, testId, attemptId, score]);
            await client.query("COMMIT");
            return json({ result: { attemptId, score, maxScore, status: timeExpired ? "expired" : "evaluated", timeExpired, ...summary, ...elapsed.rows[0] }, review });
          } catch (error) {
            await client.query("ROLLBACK").catch(() => {});
            throw error;
          }
        }
        return json({ error: "METHOD_NOT_ALLOWED" }, 405);
      }

      if (path === "/api/v1/pyq/attempts" && request.method === "POST") {
        const body = await readBody(request);
        const exam = typeof body?.exam === "string" ? body.exam.slice(0, 60) : "JEE Main";
        const examYear = Number.isInteger(body?.examYear) ? Number(body?.examYear) : null;
        const sessionLabel = typeof body?.sessionLabel === "string" ? body.sessionLabel.slice(0, 60) : null;
        const subject = typeof body?.subject === "string" ? body.subject.slice(0, 40) : "";
        const chapterId = typeof body?.chapterId === "string" ? body.chapterId.slice(0, 100) : null;
        const questionId = typeof body?.questionId === "string" ? body.questionId.slice(0, 160) : "";
        const selectedAnswer = body?.selectedAnswer === undefined ? null : JSON.stringify(body.selectedAnswer);
        const timeTaken = Number.isInteger(body?.timeTakenSeconds) && Number(body.timeTakenSeconds) >= 0
          ? Number(body.timeTakenSeconds) : null;
        if (!subject || !questionId) return json({ error: "INVALID_PYQ_ATTEMPT" }, 400);
        const result = await client.query(
          "INSERT INTO pyq_attempts(user_id, exam, exam_year, session_label, subject, chapter_id, question_id, selected_answer, time_taken_seconds) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) RETURNING id, attempted_at",
          [user.id, exam, examYear, sessionLabel, subject, chapterId, questionId, selectedAnswer, timeTaken],
        );
        return json({ attempt: result.rows[0] }, 201);
      }

      if (path === "/api/v1/admin/tests" && request.method === "POST") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const body = await readBody(request);
        const title = typeof body?.title === "string" ? body.title.trim().slice(0, 180) : "";
        const duration = Number(body?.durationSeconds);
        const classLevel = body?.classLevel === 11 || body?.classLevel === 12 ? body.classLevel : null;
        if (title.length < 3 || !Number.isInteger(duration) || duration < 60 || duration > 14400) {
          return json({ error: "INVALID_TEST" }, 400);
        }
        const result = await client.query(
          "INSERT INTO mock_tests(title, description, class_level, subject, duration_seconds, total_marks, negative_marks, language, status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9) RETURNING id, title, status, created_at",
          [title, typeof body?.description === "string" ? body.description.slice(0, 2000) : null,
            classLevel, typeof body?.subject === "string" ? body.subject.slice(0, 40) : null, duration,
            Number(body?.totalMarks) || 0, Number(body?.negativeMarks) || 0,
            ["hi", "en", "bilingual"].includes(String(body?.language)) ? body?.language : "bilingual", user.id],
        );
        await audit(client, user.id, "test.create", "mock_test", result.rows[0].id);
        return json({ test: result.rows[0] }, 201);
      }

      const adminQuestionMatch = /^\/api\/v1\/admin\/tests\/([0-9a-f-]{36})\/questions$/.exec(path);
      if (adminQuestionMatch && request.method === "POST") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const body = await readBody(request);
        if (!Array.isArray(body?.questions) || body.questions.length < 1 || body.questions.length > 500) {
          return json({ error: "INVALID_QUESTION_BATCH" }, 400);
        }
        await client.query("BEGIN");
        try {
          const testId = adminQuestionMatch[1];
          for (let i = 0; i < body.questions.length; i++) {
            const q = body.questions[i] as Record<string, unknown>;
            const type = String(q.questionType ?? "");
            if (!["single_choice", "multiple_choice", "numerical", "integer"].includes(type) ||
                typeof q.subject !== "string" || !q.question || q.answerKey === undefined) {
              throw new Error("Invalid question payload at index " + i);
            }
            await client.query(
              "INSERT INTO mock_test_questions(test_id, position, question_type, subject, chapter_id, topic_id, question, options, answer_key, explanation, marks, negative_marks) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12)",
              [testId, i + 1, type, q.subject.slice(0, 40),
                typeof q.chapterId === "string" ? q.chapterId.slice(0, 120) : null,
                typeof q.topicId === "string" ? q.topicId.slice(0, 120) : null,
                JSON.stringify(q.question), q.options === undefined ? null : JSON.stringify(q.options),
                JSON.stringify(q.answerKey), q.explanation === undefined ? null : JSON.stringify(q.explanation),
                Number(q.marks) || 4, Number(q.negativeMarks) || 1],
            );
          }
          await client.query("UPDATE mock_tests SET question_count = (SELECT count(*) FROM mock_test_questions WHERE test_id = $1), updated_at = now() WHERE id = $1", [testId]);
          await audit(client, user.id, "test.questions.import", "mock_test", testId);
          await client.query("COMMIT");
          return json({ status: "ok", imported: body.questions.length }, 201);
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          return json({ error: "QUESTION_IMPORT_FAILED", message: error instanceof Error ? error.message : "Invalid question batch" }, 400);
        }
      }

      if (path === "/api/v1/admin/tests/publish" && request.method === "POST") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const body = await readBody(request);
        const testId = typeof body?.testId === "string" ? body.testId : "";
        const result = await client.query(
          "UPDATE mock_tests SET status = 'published', published_at = now(), updated_at = now() WHERE id = $1 AND status = 'draft' AND question_count > 0 RETURNING id, title, status, published_at",
          [testId],
        );
        if (!result.rows[0]) return json({ error: "TEST_NOT_FOUND_OR_EMPTY" }, 409);
        await audit(client, user.id, "test.publish", "mock_test", testId);
        return json({ test: result.rows[0] });
      }

      if (path === "/api/v1/notifications" && request.method === "GET") {
        const result = await client.query("SELECT id, title, body, payload, read_at, created_at FROM notifications WHERE user_id = $1 OR user_id IS NULL ORDER BY created_at DESC LIMIT 100", [user.id]);
        return json({ notifications: result.rows });
      }



      const notificationRead = /^\/api\/v1\/notifications\/([0-9a-f-]{36})\/read$/.exec(path);
      if (notificationRead && request.method === "PATCH") {
        const result = await client.query(
          "UPDATE notifications SET read_at = now() WHERE id = $1 AND (user_id = $2 OR user_id IS NULL) RETURNING id, read_at",
          [notificationRead[1], user.id],
        );
        return result.rows[0] ? json({ notification: result.rows[0] }) : json({ error: "NOTIFICATION_NOT_FOUND" }, 404);
      }

      if (path === "/api/v1/my/requests" && request.method === "GET") {
        const [feedbackRows, helpRows, reportRows] = await Promise.all([
          client.query("SELECT id, category, message, status, admin_response, created_at, updated_at FROM feedback WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50", [user.id]),
          client.query("SELECT id, subject, message, status, resolution, created_at, updated_at FROM help_requests WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50", [user.id]),
          client.query("SELECT id, report_type, target_type, target_id, details, status, created_at FROM reports WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50", [user.id]),
        ]);
        return json({ feedback: feedbackRows.rows, helpRequests: helpRows.rows, reports: reportRows.rows });
      }

      if (path === "/api/v1/admin/queues" && request.method === "GET") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const [feedbackRows, helpRows, reportRows] = await Promise.all([
          client.query("SELECT id, user_id, category, message, status, created_at FROM feedback ORDER BY created_at DESC LIMIT 100"),
          client.query("SELECT id, user_id, subject, message, status, created_at FROM help_requests ORDER BY created_at DESC LIMIT 100"),
          client.query("SELECT id, user_id, report_type, target_type, target_id, details, status, created_at FROM reports ORDER BY created_at DESC LIMIT 100"),
        ]);
        return json({ feedback: feedbackRows.rows, helpRequests: helpRows.rows, reports: reportRows.rows });
      }

      if (path === "/api/v1/admin/notifications" && request.method === "POST") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const body = await readBody(request);
        const title = typeof body?.title === "string" ? body.title.trim().slice(0, 160) : "";
        const message = typeof body?.body === "string" ? body.body.trim().slice(0, 2000) : "";
        const targetUser = typeof body?.userId === "string" ? body.userId : null;
        if (title.length < 2 || message.length < 2) return json({ error: "INVALID_NOTIFICATION" }, 400);
        const result = await client.query(
          "INSERT INTO notifications(user_id, title, body, payload) VALUES ($1,$2,$3,$4::jsonb) RETURNING id, title, created_at",
          [targetUser, title, message, JSON.stringify(body?.payload && typeof body.payload === "object" ? body.payload : {})],
        );
        await audit(client, user.id, "notification.create", "notification", result.rows[0].id);
        return json({ notification: result.rows[0] }, 201);
      }

      const queueMatch = /^\/api\/v1\/admin\/(feedback|help-requests|reports)\/([0-9a-f-]{36})$/.exec(path);
      if (queueMatch && request.method === "PATCH") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const body = await readBody(request);
        const type = queueMatch[1];
        const id = queueMatch[2];
        const status = typeof body?.status === "string" ? body.status : "";
        const rules: Record<string, string[]> = {
          feedback: ["open", "reviewing", "resolved", "rejected"],
          "help-requests": ["open", "in_progress", "resolved", "closed"],
          reports: ["open", "reviewing", "resolved", "dismissed"],
        };
        if (!rules[type]?.includes(status)) return json({ error: "INVALID_STATUS" }, 400);
        const table = type === "help-requests" ? "help_requests" : type;
        const result = await client.query(
          "UPDATE " + table + " SET status = $1" +
          (table === "reports" ? ", reviewed_by = $2, reviewed_at = now()" : ", updated_at = now()") +
          " WHERE id = $" + (table === "reports" ? "3" : "2") + " RETURNING id, status",
          table === "reports" ? [status, user.id, id] : [status, id],
        );
        if (!result.rows[0]) return json({ error: "ITEM_NOT_FOUND" }, 404);
        await audit(client, user.id, type + ".status", type, id);
        return json({ item: result.rows[0] });
      }

      if (path === "/api/v1/admin/users" && request.method === "GET") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
        const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
        const result = await client.query(
          "SELECT id, email, display_name, class_level, role, auth_provider, status, last_login_at, created_at FROM users ORDER BY created_at DESC LIMIT $1 OFFSET $2",
          [limit, offset],
        );
        return json({ users: result.rows, limit, offset });
      }



      const adminUserRole = /^\/api\/v1\/admin\/users\/([0-9a-f-]{36})\/role$/.exec(path);
      if (adminUserRole && request.method === "PATCH") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const body = await readBody(request);
        const role = body?.role;
        if (!["student", "admin"].includes(String(role))) return json({ error: "INVALID_ROLE" }, 400);
        if (role === "student") {
          const adminCount = await client.query("SELECT count(*)::int AS count FROM users WHERE role = 'admin' AND status = 'active'");
          const target = await client.query("SELECT role FROM users WHERE id = $1", [adminUserRole[1]]);
          if (target.rows[0]?.role === "admin" && Number(adminCount.rows[0]?.count ?? 0) <= 1) {
            return json({ error: "CANNOT_DEMOTE_LAST_ADMIN" }, 409);
          }
        }
        const result = await client.query(
          "UPDATE users SET role = $1, updated_at = now() WHERE id = $2 RETURNING id, email, role",
          [role, adminUserRole[1]],
        );
        if (!result.rows[0]) return json({ error: "USER_NOT_FOUND" }, 404);
        await audit(client, user.id, "user.role", "user", adminUserRole[1]);
        return json({ user: result.rows[0] });
      }

      const adminUserDetail = /^\/api\/v1\/admin\/users\/([0-9a-f-]{36})$/.exec(path);
      if (adminUserDetail && request.method === "GET") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const targetId = adminUserDetail[1];
        const [profile, sessions, activity, attempts, pyqs] = await Promise.all([
          client.query("SELECT id, email, display_name, class_level, role, auth_provider, status, last_login_at, created_at FROM users WHERE id = $1", [targetId]),
          client.query("SELECT id, user_agent, expires_at, revoked_at, created_at, last_seen_at FROM auth_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30", [targetId]),
          client.query("SELECT id, event_type, details, created_at FROM user_activity WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50", [targetId]),
          client.query("SELECT id, test_id, attempt_type, status, started_at, submitted_at, score, max_score FROM test_attempts WHERE user_id = $1 ORDER BY started_at DESC LIMIT 30", [targetId]),
          client.query("SELECT id, exam, exam_year, subject, chapter_id, question_id, is_correct, attempted_at FROM pyq_attempts WHERE user_id = $1 ORDER BY attempted_at DESC LIMIT 30", [targetId]),
        ]);
        if (!profile.rows[0]) return json({ error: "USER_NOT_FOUND" }, 404);
        return json({ user: profile.rows[0], sessions: sessions.rows, activity: activity.rows, testAttempts: attempts.rows, pyqAttempts: pyqs.rows });
      }

      const adminUserStatus = /^\/api\/v1\/admin\/users\/([0-9a-f-]{36})\/status$/.exec(path);
      if (adminUserStatus && request.method === "PATCH") {
        if (user.role !== "admin") return json({ error: "FORBIDDEN" }, 403);
        const body = await readBody(request);
        const status = body?.status;
        if (!["active", "suspended"].includes(String(status))) return json({ error: "INVALID_STATUS" }, 400);
        const result = await client.query(
          "UPDATE users SET status = $1, updated_at = now() WHERE id = $2 AND role <> 'admin' RETURNING id, status",
          [status, adminUserStatus[1]],
        );
        if (!result.rows[0]) return json({ error: "STUDENT_NOT_FOUND" }, 404);
        if (status === "suspended") {
          await client.query("UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [adminUserStatus[1]]);
        }
        await audit(client, user.id, "user.status", "user", adminUserStatus[1]);
        return json({ user: result.rows[0] });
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
          "(SELECT count(*)::int FROM pyq_attempts) AS pyq_attempts, " +
          "(SELECT count(*)::int FROM mock_tests WHERE status = 'published') AS published_tests, " +
          "(SELECT count(*)::int FROM question_bank_items) AS question_bank_items, " +
          "(SELECT count(*)::int FROM question_bank_import_batches) AS question_bank_import_batches",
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
