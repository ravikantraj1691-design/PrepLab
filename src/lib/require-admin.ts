// Admin guard — checks if the current user is an admin.
// Used by admin-only API routes.

import { getSessionUser } from "@/lib/auth";
import { NextResponse } from "next/server";

export async function requireAdmin() {
  const user = await getSessionUser();
  if (!user) {
    return { user: null, error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  if (user.role !== "admin") {
    return { user: null, error: NextResponse.json({ error: "Forbidden — admin access required" }, { status: 403 }) };
  }
  return { user, error: null };
}
