// scripts/sync-schema-provider.mjs
//
// Rewrites the `provider = "..."` line in prisma/schema.prisma to match the
// DATABASE_URL scheme:
//   - DATABASE_URL starts with "file:"      → provider = "sqlite"
//   - DATABASE_URL starts with "postgres"    → provider = "postgresql"
//   - DATABASE_URL unset                     → keep "postgresql" (production-safe default)
//
// Runs on `postinstall` (see package.json) so that when Vercel builds with a
// Postgres DATABASE_URL, Prisma generates the correct client automatically.
// Idempotent: safe to run any number of times.

import fs from "node:fs";
import path from "node:path";

const SCHEMA = path.resolve("prisma/schema.prisma");
const url = process.env.DATABASE_URL || "";

// Default to "postgresql" (production-safe) — only switch to "sqlite" when
// DATABASE_URL explicitly starts with "file:". This ensures Vercel always
// generates a Postgres-compatible client even if DATABASE_URL is not available
// during the postinstall phase.
let provider = "postgresql";
if (url.startsWith("file:")) {
  provider = "sqlite";
}
// If DATABASE_URL starts with "postgres", keep "postgresql" (already the default).

const original = fs.readFileSync(SCHEMA, "utf8");
const lines = original.split("\n");
let inDatasource = false;
let replaced = false;
for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  if (/^datasource\s+\w+\s*\{/.test(line)) {
    inDatasource = true;
    continue;
  }
  if (inDatasource) {
    if (line.includes("}")) {
      inDatasource = false;
      continue;
    }
    const m = line.match(/^(\s*provider\s*=\s*)"[^"]*"/);
    if (m) {
      lines[i] = `${m[1]}"${provider}"`;
      replaced = true;
      break;
    }
  }
}

if (!replaced) {
  console.error("[sync-provider] Could not find provider line in datasource block. Aborting.");
  process.exit(1);
}

fs.writeFileSync(SCHEMA, lines.join("\n"), "utf8");
console.log(`[sync-provider] schema.prisma provider set to "${provider}" (DATABASE_URL=${url ? url.slice(0, 15) + "..." : "<unset>"})`);
