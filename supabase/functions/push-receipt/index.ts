import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", {
  auth: { persistSession: false, autoRefreshToken: false },
});
const allowed = new Set(["https://fiches.ecurie-initial.com", "https://rodolphamon.github.io"]);
const headers = (origin: string | null) => ({
  "Access-Control-Allow-Origin": allowed.has(origin || "") ? origin! : "https://fiches.ecurie-initial.com",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Vary": "Origin",
  "Cache-Control": "no-store",
});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function timestamp(value: unknown): string | null {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const responseHeaders = headers(origin);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: responseHeaders });
  if (req.method !== "POST" || (origin && !allowed.has(origin))) {
    return Response.json({ error: "Non autorisé" }, { status: 403, headers: responseHeaders });
  }
  const input = await req.json().catch(() => null);
  const { id, status, at, error, receivedAt, workerVersion, originalShownAt } = input || {};
  if (typeof id !== "string" || !uuid.test(id) || !["received", "shown", "error", "duplicate"].includes(status)) {
    return Response.json({ error: "Données invalides" }, { status: 400, headers: responseHeaders });
  }

  try {
    const { data: recorded, error: writeError } = await sb.rpc("ei_record_push_receipt", {
      p_id: id,
      p_status: status,
      p_at: timestamp(at),
      p_received_at: timestamp(receivedAt),
      p_error: typeof error === "string" ? error.slice(0, 90) : null,
      p_worker_version: typeof workerVersion === "string" && workerVersion.length <= 64 ? workerVersion : null,
      p_original_shown_at: timestamp(originalShownAt),
    });
    if (writeError) throw writeError;
    return Response.json({ ok: recorded === true }, { status: recorded === true ? 200 : 404, headers: responseHeaders });
  } catch (error) {
    console.error("Push receipt", error instanceof Error ? error.name : "write-error");
    return Response.json({ error: "Enregistrement indisponible" }, { status: 500, headers: responseHeaders });
  }
});
