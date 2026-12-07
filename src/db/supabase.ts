import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cachedClient: SupabaseClient | null = null;

/**
 * Optional Supabase Admin client (for Storage / Auth / Edge integrations).
 * Core relational data uses Prisma over Supabase PostgreSQL (DATABASE_URL + DIRECT_URL)
 * so migrating to AWS RDS later requires only updating connection strings.
 */
export function getSupabaseAdmin(): SupabaseClient | null {
  if (cachedClient) return cachedClient;

  const url = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceRoleKey) {
    return null;
  }

  cachedClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return cachedClient;
}

export function detectDbProvider(): "supabase" | "rds" | "postgres" {
  const dbUrl = (process.env.DATABASE_URL ?? "").toLowerCase();
  const supabaseUrl = (process.env.SUPABASE_URL ?? "").trim();

  if (
    dbUrl.includes("supabase.co") ||
    dbUrl.includes("supabase.com") ||
    dbUrl.includes("pooler.supabase.com") ||
    supabaseUrl.length > 0
  ) {
    return "supabase";
  }
  if (dbUrl.includes("rds.amazonaws.com")) {
    return "rds";
  }
  return "postgres";
}

