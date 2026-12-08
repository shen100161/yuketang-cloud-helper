import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePg, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite, type PgliteDatabase } from 'drizzle-orm/pglite';
import { Pool } from 'pg';
import * as schema from './schema.js';

export type AppDb = NodePgDatabase<typeof schema>;

export interface DatabaseHandle {
  db: AppDb;
  driver: 'postgres' | 'pglite';
  close(): Promise<void>;
}

export async function createDatabase(options: {
  databaseUrl?: string;
  pgliteDir?: string;
  inMemory?: boolean;
}): Promise<DatabaseHandle> {
  if (options.databaseUrl && options.databaseUrl.trim()) {
    const pool = new Pool({
      connectionString: options.databaseUrl.trim(),
      max: 15,
    });
    const db = drizzlePg(pool, { schema });
    return {
      db,
      driver: 'postgres',
      async close() {
        await pool.end();
      },
    };
  }

  let client: PGlite;
  if (options.inMemory) {
    client = new PGlite();
  } else {
    const dir = options.pgliteDir || './data/pglite';
    fs.mkdirSync(dir, { recursive: true });
    client = new PGlite(dir);
  }
  await client.waitReady;
  const db = drizzlePglite(client, { schema }) as unknown as AppDb;
  return {
    db,
    driver: 'pglite',
    async close() {
      await client.close();
    },
  };
}
