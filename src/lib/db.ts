import { PrismaClient } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

// Only log queries in development — in production (incl. Vercel serverless)
// query logging is noisy and slow, and we want connection reuse across
// invocations via the global cache.
const log = process.env.NODE_ENV === 'production' ? [] : ['query']

// The canonical @prisma/client in this repo is generated for SQLite (local
// dev). On Vercel, scripts/sync-schema-provider.mjs rewrites the schema to
// provider = "postgresql" and regenerates @prisma/client at build time, so the
// same `import { PrismaClient } from '@prisma/client'` resolves to a
// postgres-compatible client there.
//
// In the sandbox, when a process needs to talk to the Postgres (Neon) DB —
// e.g. the background prep worker (scripts/prep-worker.ts) — the SQLite-compiled
// @prisma/client can't connect to Postgres. We detect that situation by
// inspecting the datasource provider baked into the loaded client: if it says
// provider = "sqlite" but DATABASE_URL is a postgres URL, we fall back to a
// separately generated postgres client (prisma/pg-worker/ →
// node_modules/.prisma/pg-client).
//
// On Vercel this fallback is never triggered (the loaded client is already
// postgres), so the require() below is never executed in a serverless bundle.
function createClient(): PrismaClient {
  const url = process.env.DATABASE_URL || ''
  const isPostgresUrl = url.startsWith('postgres')

  let loadedProvider = ''
  if (isPostgresUrl) {
    try {
      // The generated client bakes the datasource provider into a few places;
      // inlineSchema is the most reliable to introspect.
      const PrismaNS = require('@prisma/client').Prisma as {
        inlineSchema?: string
      }
      const schema = PrismaNS.inlineSchema ?? ''
      loadedProvider =
        schema.match(/datasource\s+\w+\s*\{[\s\S]*?provider\s*=\s*"(\w+)"/)?.[1] ?? ''
    } catch {
      loadedProvider = ''
    }
  }
  const loadedIsPostgres = loadedProvider === 'postgresql'

  if (isPostgresUrl && !loadedIsPostgres) {
    // Sandbox talking to Neon with a sqlite-compiled client: use the
    // separately generated postgres client instead. Resolve relative to
    // this file so it works regardless of cwd. This branch only runs in the
    // sandbox worker process, never on Vercel.
    const path = require('node:path')
    const fs = require('node:fs')
    // Try a couple of likely locations: relative to this source file (when
    // run via tsx in the sandbox) and the canonical node_modules path.
    const candidates = [
      path.resolve(__dirname, '../../node_modules/.prisma/pg-client/index.js'),
      path.resolve(process.cwd(), 'node_modules/.prisma/pg-client/index.js'),
    ]
    const pgClientPath = candidates.find((p) => {
      try { return fs.existsSync(p) } catch { return false }
    })
    if (pgClientPath) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const pgModule = require(pgClientPath) as {
        PrismaClient: new (opts?: { log?: unknown[] }) => PrismaClient
      }
      return new pgModule.PrismaClient({ log: log as never })
    }
    // Fallback: try the canonical client anyway (Vercel build path).
  }

  return new PrismaClient({
    log: log as ConstructorParameters<typeof PrismaClient>[0] extends { log?: infer L } ? L : never,
  })
}

export const db = globalForPrisma.prisma ?? createClient()

// Cache the client on the global object so HMR in dev and warm serverless
// invocations reuse the same connection pool instead of opening new ones.
if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db
else globalForPrisma.prisma = globalForPrisma.prisma ?? db
