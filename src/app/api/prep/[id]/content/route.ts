import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import type { PrepContent } from "@/lib/prep/types";
import { getCache } from "@/lib/cache";
import { CacheKeys, CacheTTL, invalidatePrep } from "@/lib/cache-keys";

/// GET /api/prep/[id]/content?passcode=...
/// Returns the full PrepContent JSON once the doc is ready.
///
/// Caching: the parsed content is cached for 30 min (it's large + stable once
/// ready). The passcode check still hits the DB every time (cheap — only the
/// passcode column is selected), but the expensive content fetch + parse only
/// happens on a cache miss. Invalidated on regeneration.
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const passcode = req.nextUrl.searchParams.get("passcode")?.trim() || "";

  // Cheap passcode + status check (only the columns we need for auth gate).
  const doc = await db.prepDoc.findUnique({
    where: { id },
    select: { id: true, status: true, passcode: true, error: true },
  });

  if (!doc) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (passcode !== doc.passcode) {
    return NextResponse.json(
      { error: "Incorrect passcode", requiresPasscode: true },
      { status: 401 }
    );
  }

  if (doc.status !== "ready") {
    return NextResponse.json(
      {
        error: doc.status === "failed" ? (doc.error ?? "Generation failed") : "Document is not ready yet",
        status: doc.status,
      },
      { status: doc.status === "failed" ? 500 : 409 }
    );
  }

  // Cache-aside: try the parsed content cache, fall back to DB + parse.
  const cacheKey = CacheKeys.prepContent(id);
  const cache = getCache();
  let content = await cache.get<PrepContent>(cacheKey);
  if (!content) {
    const fullDoc = await db.prepDoc.findUnique({
      where: { id },
      select: { content: true },
    });
    if (!fullDoc?.content) {
      // Status said ready but content is missing — invalidate + return error.
      await invalidatePrep(id);
      return NextResponse.json({ error: "Stored content is missing" }, { status: 500 });
    }
    try {
      content = JSON.parse(fullDoc.content) as PrepContent;
    } catch {
      return NextResponse.json({ error: "Stored content is corrupt" }, { status: 500 });
    }
    await cache.set(cacheKey, content, CacheTTL.prepContent);
  }

  return NextResponse.json(content);
}