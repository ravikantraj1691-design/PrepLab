// Backup utilities — STUB for Vercel deployment.
// The real backup logic (with filesystem access) is in the sandbox version.
// This stub avoids dynamic filesystem access that causes the Next.js bundler
// to trace the entire project, exceeding Vercel's 250MB function size limit.
// On Vercel, the Postgres database is the source of truth — no file backups needed.

export interface BackupData {
  version: 1;
  exportedAt: string;
  candidates: unknown[];
  users: unknown[];
  settings: unknown[];
}

export async function autoRestoreOnStartup(): Promise<{ restored: boolean; candidates: number; users: number; from: string } | null> {
  return null;
}

export async function createBackup(): Promise<string> {
  return "Backup not available on serverless (DB is source of truth).";
}

export async function restoreBackup(data: BackupData): Promise<{ candidates: number; users: number }> {
  return { candidates: 0, users: 0 };
}

export async function listBackups(): Promise<{ filename: string; createdAt: string; size: number }[]> {
  return [];
}

export async function deleteBackup(filename: string): Promise<void> {}
