/// Next.js instrumentation file — runs once on server startup.
/// On Vercel/serverless: no-op (the Postgres DB is the source of truth).
/// On sandbox: the local version (not this GitHub version) handles auto-restore.

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.VERCEL === "1" || process.env.DISABLE_AUTO_RESTORE === "1") {
    console.log("[startup] Serverless — auto-restore skipped (DB is source of truth).");
    return;
  }
  // On non-serverless environments, auto-restore is handled by the local
  // version of this file (the sandbox has a different instrumentation.ts
  // that imports backup.ts). This GitHub version is a stub for Vercel builds.
}
