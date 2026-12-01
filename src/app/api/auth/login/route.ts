import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { verifyPassword, setSessionCookie, SessionUser } from "@/lib/auth";
import { checkRateLimit, recordFailure, recordSuccess, getClientIP } from "@/lib/rate-limit";
import { auditLog } from "@/lib/audit-log";

/// POST /api/auth/login — expert login. Body: { email, password }.
/// Admin accounts CANNOT log in here — they must use /api/admin/login. This
/// prevents admin credential brute-force through the public endpoint.
/// Rate-limited per (IP, email) with exponential backoff after 5 failures.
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

  // Rate limit check.
  const rl = checkRateLimit(ip, email);
  if (rl.locked) {
    const secs = Math.ceil(rl.retryAfterMs / 1000);
    return NextResponse.json(
      { error: `Too many failed attempts. Try again in ${secs}s.` },
      { status: 429, headers: { "Retry-After": String(secs) } }
    );
  }

  let user;
  try {
    user = await db.user.findUnique({ where: { email } });
  } catch (dbErr) {
    console.error("[auth/login] DB error:", (dbErr as Error)?.message?.slice(0, 200));
    return NextResponse.json(
      { error: "The database is temporarily unavailable (this happens when Neon auto-pauses after inactivity). Please try again in a few seconds — the first request wakes it up." },
      { status: 503 }
    );
  }
  if (!user || !verifyPassword(password, user.passwordHash)) {
    recordFailure(ip, email);
    // Don't reveal whether the email exists.
    return NextResponse.json({ error: "Invalid email or password" }, { status: 401 });
  }

  // Reject admin accounts on the public endpoint — they must use /admin/login.
  if (user.role === "admin") {
    recordFailure(ip, email);
    auditLog({
      actor: email, action: "expert.login.blocked-admin", ip,
      outcome: "failure", detail: "Admin account attempted login via public endpoint",
    });
    return NextResponse.json(
      { error: "This account cannot sign in here. Please use the admin login page." },
      { status: 403 }
    );
  }

  recordSuccess(ip, email);
  const sessionUser: SessionUser = {
    id: user.id,
    email: user.email,
    role: user.role as "admin" | "expert",
    expertEmail: user.expertEmail,
  };
  await setSessionCookie(sessionUser);
  return NextResponse.json({ user: sessionUser });
}
