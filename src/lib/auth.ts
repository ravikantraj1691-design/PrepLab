import crypto from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";

/// Password hashing using scrypt. Returns "saltHex:hashHex".
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

/// Verify a password against a stored "saltHex:hashHex" string.
export function verifyPassword(password: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, salt, 64);
  // Constant-time compare.
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/// Module-level cache for the session secret. Once fetched from the DB, it's
/// reused for the lifetime of this server instance (warm Vercel function / dev
/// server process). This avoids hitting the DB on EVERY session verification,
/// which is critical on Vercel serverless where DB connections can be flaky
/// (Neon auto-pauses after inactivity; the first connection after pause times
/// out at ~3.7s, causing SSR crashes).
let cachedSecret: string | null = null;

/// Get or create the HMAC secret used to sign session cookies.
/// Persisted in the Setting table so sessions survive restarts. Falls back to
/// the SESSION_SECRET env var if the DB is unreachable, so the app doesn't
/// crash on Vercel when Neon is waking up.
async function getSessionSecret(): Promise<string> {
  if (cachedSecret) return cachedSecret;

  try {
    const existing = await db.setting.findUnique({ where: { key: "sessionSecret" } });
    if (existing) {
      cachedSecret = existing.value;
      return cachedSecret;
    }
    const secret = crypto.randomBytes(32).toString("hex");
    await db.setting.create({ data: { key: "sessionSecret", value: secret } });
    cachedSecret = secret;
    return cachedSecret;
  } catch (err) {
    console.error("[auth] DB error fetching session secret:", (err as Error)?.message?.slice(0, 200));
    // DB unreachable — fall back to env var if set (recommended for Vercel).
    if (process.env.SESSION_SECRET) {
      cachedSecret = process.env.SESSION_SECRET;
      return cachedSecret;
    }
    // No env var and no DB — generate an ephemeral secret. Sessions won't
    // survive across instances (users get logged out when a new cold instance
    // starts), but the app won't crash to a white error page.
    cachedSecret = crypto.randomBytes(32).toString("hex");
    console.warn("[auth] No SESSION_SECRET env var and DB unreachable — using ephemeral secret. Set SESSION_SECRET on Vercel for stable sessions.");
    return cachedSecret;
  }
}

/// Public shape of a logged-in user (no password hash).
export interface SessionUser {
  id: string;
  email: string;
  role: "admin" | "expert";
  expertEmail: string | null;
}

const COOKIE_NAME = "mt_session";

/// Create a signed session cookie value for the given user.
async function signSession(user: SessionUser): Promise<string> {
  const secret = await getSessionSecret();
  const payload = JSON.stringify({
    id: user.id,
    email: user.email,
    role: user.role,
    expertEmail: user.expertEmail,
  });
  const b64 = Buffer.from(payload, "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(b64).digest("base64url");
  return `${b64}.${sig}`;
}

/// Verify a session cookie value and return the SessionUser, or null.
async function verifySession(token: string | undefined | null): Promise<SessionUser | null> {
  if (!token) return null;
  const [b64, sig] = token.split(".");
  if (!b64 || !sig) return null;
  const secret = await getSessionSecret();
  const expectedSig = crypto.createHmac("sha256", secret).update(b64).digest("base64url");
  // Constant-time compare.
  if (sig.length !== expectedSig.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
  try {
    const payload = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
    if (payload.role !== "admin" && payload.role !== "expert") return null;
    return {
      id: payload.id,
      email: payload.email,
      role: payload.role,
      expertEmail: payload.expertEmail ?? null,
    };
  } catch {
    return null;
  }
}

/// Set the session cookie on the response. Call from a Server Action or Route Handler.
export async function setSessionCookie(user: SessionUser): Promise<void> {
  const token = await signSession(user);
  const store = await cookies();
  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  });
}

/// Clear the session cookie.
export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  store.delete(COOKIE_NAME);
}

/// Read the current session user from the request cookie. Returns null if not
/// logged in, the cookie is invalid, or the DB is unreachable (in which case
/// the login screen renders instead of crashing to a white error page).
export async function getSessionUser(): Promise<SessionUser | null> {
  try {
    const store = await cookies();
    const token = store.get(COOKIE_NAME)?.value;
    return await verifySession(token);
  } catch (err) {
    console.error("[auth] getSessionUser error (returning null — login screen will show):", (err as Error)?.message?.slice(0, 200));
    return null;
  }
}

/// Return a 401 NextResponse (use in route handlers: `if (!me) return unauthorized();`).
export function unauthorized(): NextResponse {
  return NextResponse.json({ error: "Unauthorized — please log in." }, { status: 401 });
}

/// Return a 403 NextResponse.
export function forbidden(): NextResponse {
  return NextResponse.json({ error: "Forbidden — you do not have permission to do this." }, { status: 403 });
}
