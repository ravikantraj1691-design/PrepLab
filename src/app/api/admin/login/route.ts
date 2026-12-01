import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyPassword, setSessionCookie, SessionUser } from "@/lib/auth";
import { checkRateLimit, recordFailure, recordSuccess, getClientIP } from "@/lib/rate-limit";
import { auditLog } from "@/lib/audit-log";

/// POST /api/admin/login — admin-only login. Body: { email, password }.
///
/// Security:
/// - Only accepts accounts with role="admin". Expert accounts are rejected
///   (they must use the public /api/auth/login).
/// - Rate-limited per (IP, email) with exponential backoff after 5 failures.
/// - Every attempt (success + failure) is recorded in the admin audit log.
/// - The admin login page is at /admin/login (not linked from the public UI).
/// - Backend RBAC on every admin API independently verifies the session role,
///   so knowing the /admin/login URL alone is not sufficient — valid admin
///   credentials are required.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const ip = getClientIP(req);

  if (!email || !password) {
    return NextResponse.json({ error: "Email and password are required" }, { status: 400 });
  }

  // Rate limit check (stricter bucket prefix "admin:" so admin attempts don't
  // mix with expert attempts on the same IP).
  const bucketKey = `admin:${email}`;
  const rl = checkRateLimit(ip, bucketKey);
  if (rl.locked) {
    const secs = Math.ceil(rl.retryAfterMs / 1000);
    auditLog({
      actor: email, action: "admin.login.locked", ip,
      outcome: "failure", detail: `Rate-limited, retry in ${secs}s`,
    });
    return NextResponse.json(
      { error: `Too many failed attempts. Try again in ${secs}s.` },
      { status: 429, headers: { "Retry-After": String(secs) } }
    );
  }

  let user;
  try {
    user = await db.user.findUnique({ where: { email } });
  } catch (dbErr) {
    console.error("[admin/login] DB error:", (dbErr as Error)?.message?.slice(0, 200));
    return NextResponse.json(
      { error: "The database is temporarily unavailable (this happens when Neon auto-pauses after inactivity). Please try again in a few seconds — the first request wakes it up." },
      { status: 503 }
    );
  }
  if (!user || !verifyPassword(password, user.passwordHash)) {
    recordFailure(ip, bucketKey);
    auditLog({
      actor: email, action: "admin.login", ip,
      outcome: "failure", detail: "Invalid credentials",
    });
    return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
  }

  // Reject non-admin accounts on the admin endpoint.
  if (user.role !== "admin") {
    recordFailure(ip, bucketKey);
    auditLog({
      actor: email, action: "admin.login.blocked-nonadmin", ip,
      outcome: "failure", detail: "Non-admin account attempted admin login",
    });
    return NextResponse.json(
      { error: "This account does not have admin access." },
      { status: 403 }
    );
  }

  recordSuccess(ip, bucketKey);
  auditLog({
    actor: email, action: "admin.login", ip,
    outcome: "success",
  });
  const sessionUser: SessionUser = {
    id: user.id,
    email: user.email,
    role: "admin",
    expertEmail: user.expertEmail,
  };
  await setSessionCookie(sessionUser);
  return NextResponse.json({ user: sessionUser });
}
