import { neon } from "@neondatabase/serverless";
import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import * as schema from "./schema";

let cachedDb: NeonHttpDatabase<typeof schema> | null = null;
let cachedDatabaseUrl: string | null = null;

export function getDb(): NeonHttpDatabase<typeof schema> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL environment variable is not set");
  }

  if (cachedDb && cachedDatabaseUrl === databaseUrl) return cachedDb;

  const sql = neon(databaseUrl);
  cachedDb = drizzle(sql, { schema });
  cachedDatabaseUrl = databaseUrl;
  return cachedDb;
}

export type Database = NeonHttpDatabase<typeof schema>;
export * from "./schema";
