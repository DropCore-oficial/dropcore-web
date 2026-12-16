/**
 * GET/POST /api/cron/etiqueta-ml-retry — retry dedicado da etiqueta real de envio
 * (Mercado Livre). O webhook só ingere o pedido novo; a etiqueta em si nunca é buscada de
 * novo sem este cron (ver comentário em web/lib/etiquetaMlRetry.ts). Agendamento: Supabase
 * pg_cron a cada 15 min (web/scripts/add-etiqueta-ml-retry-cron.sql).
 *
 * Também roda o retry equivalente de "Meus Pedidos" (venda direta do fornecedor na própria
 * conta ML, `fornecedor_pedidos_ml` — ver web/lib/etiquetaMlRetryFornecedor.ts), achado
 * 2026-12-04: sem isso, pedido travado em buffer só era rechecado quando o fornecedor abria
 * a tela manualmente.
 */
import { NextResponse } from "next/server";
import { runEtiquetaMlRetry } from "@/lib/etiquetaMlRetry";
import { runEtiquetaMlRetryFornecedor } from "@/lib/etiquetaMlRetryFornecedor";
import { runEtiquetaTiktokRetry } from "@/lib/etiquetaTiktokRetry";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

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

  const { data: gotLock, error: lockErr } = await supabaseAdmin.rpc("dropcore_try_etiqueta_ml_retry_lock");
  if (lockErr) {
    const msg = String(lockErr.message ?? "").toLowerCase();
    if (msg.includes("dropcore_try_etiqueta_ml_retry_lock") || lockErr.code === "42883") {
      console.warn("[cron/etiqueta-ml-retry] lock RPC ausente — rode add-etiqueta-ml-retry-cron.sql");
    } else {
      console.error("[cron/etiqueta-ml-retry] lock:", lockErr.message);
    }
  } else if (gotLock === false) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: "retry_anterior_ainda_em_andamento",
    });
  }

  try {
    // TikTok Shop no mesmo ritmo/lock (2026-12-16, Fase 5): a etiqueta do TikTok também só
    // existe via retry — webhook de pedido não avisa quando o documento libera.
    const [result, resultFornecedor, resultTiktok] = await Promise.all([
      runEtiquetaMlRetry(),
      runEtiquetaMlRetryFornecedor(),
      runEtiquetaTiktokRetry(),
    ]);
    return NextResponse.json({ ok: true, ...result, fornecedor: resultFornecedor, tiktok: resultTiktok });
  } catch (e: unknown) {
    console.error("[cron/etiqueta-ml-retry]", e);
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "Erro inesperado no retry de etiqueta ML." },
      { status: 500 },
    );
  } finally {
    try {
      await supabaseAdmin.rpc("dropcore_release_etiqueta_ml_retry_lock");
    } catch {
      /* ignore */
    }
  }
}

export async function POST(req: Request) {
  return GET(req);
}
