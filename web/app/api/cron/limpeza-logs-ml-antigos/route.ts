/**
 * GET/POST /api/cron/limpeza-logs-ml-antigos — limpeza diária de `ml_sync_log` (>7 dias) e
 * `ml_sync_falhas` resolvido (>30 dias). Achado 2026-11-26: nenhuma das duas tinha limpeza
 * — ml_sync_log já tinha 517 mil linhas / 186 MB em só 7 dias (a tela admin só mostra as
 * últimas 50). Ver `scripts/add-limpeza-logs-ml-antigos-cron.sql`.
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const auth = req.headers.get("authorization")?.trim() ?? "";
  if (auth === `Bearer ${secret}`) return true;
  const manual = req.headers.get("x-cron-secret")?.trim();
  return manual === secret;
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const { data, error } = await supabaseAdmin.rpc("fn_limpar_logs_ml_antigos").single();
  if (error) {
    console.error("[cron/limpeza-logs-ml-antigos]", error.message);
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, ...(data as Record<string, unknown>) });
}

export async function POST(req: Request) {
  return GET(req);
}
