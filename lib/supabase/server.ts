import { createServerClient as createSupabaseServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import ws from "ws";

import type { Database } from "./types";

export async function createServerClient() {
  const cookieStore = await cookies();

  return createSupabaseServerClient<Database, "ads">(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      db: { schema: "ads" },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Called from a Server Component. Middleware handles refresh.
          }
        },
      },
    }
  );
}

export function createAdminClient() {
  // Node < 22 lacks a global WebSocket; supabase-js Realtime requires a transport
  // for client construction even when Realtime is unused by admin scripts.
  const needsWsTransport = typeof WebSocket === "undefined";

  return createClient<Database, "ads">(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      db: { schema: "ads" },
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      ...(needsWsTransport
        ? { realtime: { transport: ws as unknown as typeof WebSocket } }
        : {}),
      // Bypass Next.js Data Cache so Accept-Profile: ads is always sent on GETs.
      // Cached GETs replayed public-schema 404s while PATCHes (uncached) hit ads.
      global: {
        fetch: (input, init) =>
          fetch(input, { ...init, cache: "no-store" }),
      },
    }
  );
}
