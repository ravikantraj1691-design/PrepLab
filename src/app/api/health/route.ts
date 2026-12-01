import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCache } from "@/lib/cache";

/// GET /api/health
/// Health check endpoint for load balancers (Nginx, AWS ALB, Vercel).
/// Returns 200 if the app + DB are reachable; 503 otherwise. Lightweight —
/// no auth, no heavy queries, safe to hit every few seconds.
///
/// The load balancer should be configured to:
///   - Hit /api/health every 5-10s
///   - Route traffic only to instances returning 200
///   - Remove an instance after 3 consecutive failures
///   - Re-add after 2 consecutive successes
export async function GET() {
  const results: { name: string; ok: boolean; latencyMs?: number }[] = [{ name: "app", ok: true }];

  // DB check (cheap COUNT).
  const dbStart = Date.now();
  try {
    await db.prepDoc.count({ where: { id: "health-check-nonexistent" } });
    results.push({ name: "db", ok: true, latencyMs: Date.now() - dbStart });
  } catch {
    results.push({ name: "db", ok: false, latencyMs: Date.now() - dbStart });
  }

  // Cache check (the in-process cache is always available; Redis check would
  // go here when wired).
  results.push({ name: "cache", ok: true });

  const allOk = results.every((r) => r.ok);
  return NextResponse.json(
    { status: allOk ? "healthy" : "degraded", checks: results, timestamp: new Date().toISOString() },
    { status: allOk ? 200 : 503 }
  );
}
