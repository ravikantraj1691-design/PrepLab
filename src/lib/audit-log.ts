// Admin activity audit log.
//
// Records important admin actions (login, backup, restore, user management,
// config changes) to the Setting table as a structured JSON log. Each entry
// includes the actor email, action, target, IP, timestamp, and outcome.
//
// This is a lightweight audit trail — for high-volume environments, swap the
// Setting-table backing for a dedicated log table or external log sink.

import { db } from "@/lib/db";

const LOG_KEY = "adminAuditLog";
const MAX_ENTRIES = 500; // keep the last 500 entries to bound the row size

export interface AuditEntry {
  at: string; // ISO timestamp
  actor: string; // admin email
  action: string; // e.g. "admin.login", "backup.create"
  target?: string; // what was acted on (candidate id, user id, etc.)
  ip: string;
  outcome: "success" | "failure";
  detail?: string;
}

/// Append an audit entry. Non-blocking (fire-and-forget) — logging must never
/// break the request flow.
export function auditLog(entry: Omit<AuditEntry, "at">): void {
  const full: AuditEntry = { ...entry, at: new Date().toISOString() };
  void (async () => {
    try {
      const existing = await db.setting.findUnique({ where: { key: LOG_KEY } });
      const log: AuditEntry[] = existing ? safeParse(existing.value) : [];
      log.push(full);
      // Trim to last MAX_ENTRIES.
      const trimmed = log.slice(-MAX_ENTRIES);
      const value = JSON.stringify(trimmed);
      if (existing) {
        await db.setting.update({ where: { key: LOG_KEY }, data: { value } });
      } else {
        await db.setting.create({ data: { key: LOG_KEY, value } });
      }
    } catch (err) {
      console.error("[audit] failed to write log:", (err as Error)?.message);
    }
  })();
}

/// Read the audit log (most recent first). Admin-only — caller must verify.
export async function getAuditLog(limit = 100): Promise<AuditEntry[]> {
  const existing = await db.setting.findUnique({ where: { key: LOG_KEY } });
  if (!existing) return [];
  const log = safeParse(existing.value);
  return log.slice(-limit).reverse();
}

function safeParse(raw: string): AuditEntry[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
