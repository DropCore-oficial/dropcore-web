/**
 * GET/POST /api/cron/disputas-fornecedor-varredura — rede de segurança pra disputa
 * fornecedor x seller, mesmo princípio já usado em `ml-devolucao-varredura`.
 *
 * Achado real 2026-11-26: `detectarDisputasFornecedor` (reclamação real do ML com evidência
 * anexada pelo comprador, dinheiro de verdade decidindo quem arca com o custo) só rodava
 * dentro do gestor de IA "Amanda", atrás do add-on pago `gestores_ia_addon_ativo` — nenhum
 * seller sem o add-on tinha disputa nenhuma detectada. Agora o webhook "claims" chama direto
 * (ver `app/api/webhooks/mercadolivre/route.ts`), independente de add-on — essa rotina é só
 * a rede de segurança pro caso o webhook nunca chegar, igual já existe pra devolução.
 *
 * Agendamento: Supabase pg_cron, 1x/dia (ver
 * web/scripts/add-disputas-fornecedor-varredura-cron.sql).
 */
import { NextResponse } from "next/server";
import { varrerDisputasFornecedorTodosSellers } from "@/lib/ai/gestorDisputasFornecedorDados";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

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

  const { data: gotLock, error: lockErr } = await supabaseAdmin.rpc("dropcore_try_disputas_fornecedor_varredura_lock");
  if (lockErr) {
    const msg = String(lockErr.message ?? "").toLowerCase();
    if (msg.includes("dropcore_try_disputas_fornecedor_varredura_lock") || lockErr.code === "42883") {
      console.warn("[cron/disputas-fornecedor-varredura] lock RPC ausente — rode add-disputas-fornecedor-varredura-cron.sql");
    } else {
      console.error("[cron/disputas-fornecedor-varredura] lock:", lockErr.message);
    }
  } else if (gotLock === false) {
    return NextResponse.json({ ok: true, skipped: true, reason: "varredura_anterior_ainda_em_andamento" });
  }

  try {
    const resultado = await varrerDisputasFornecedorTodosSellers();
    return NextResponse.json({ ok: true, ...resultado });
  } catch (e: unknown) {
    console.error("[cron/disputas-fornecedor-varredura]", e);
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "Erro inesperado na varredura de disputas fornecedor." },
      { status: 500 },
    );
  } finally {
    try {
      await supabaseAdmin.rpc("dropcore_release_disputas_fornecedor_varredura_lock");
    } catch {
      /* ignore */
    }
  }
}

export async function POST(req: Request) {
  return GET(req);
}
