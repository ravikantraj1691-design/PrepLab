// Backup utilities — STUB for Vercel deployment.
// Exports both the old function names (restoreFromBackup, listBackups) and
// the new names (restoreBackup) so old API routes on GitHub don't break.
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

// New name
export async function restoreBackup(data: BackupData): Promise<{ candidates: number; users: number }> {
  return { candidates: 0, users: 0 };
}

// Old name (alias — old API routes import this)
export async function restoreFromBackup(filepath: string): Promise<{ candidates: number; users: number }> {
  return { candidates: 0, users: 0 };
}

// Old name (old API routes import this)
export async function listBackups(): Promise<{ filename: string; createdAt: string; size: number }[]> {
  return [];
}

export async function deleteBackup(filename: string): Promise<void> {}
