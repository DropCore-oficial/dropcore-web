/**
 * GET/POST /api/cron/nota-fiscal-pendente
 * Alerta diário (9h BRT = 12:00 UTC via pg_cron), dois públicos na mesma janela:
 * 1) seller com pedido ML travado aguardando a nota fiscal DELE — sino + WhatsApp;
 * 2) owners/admins — resumo único de TODOS os pedidos travados 24h+ (NF vs falha),
 *    via template genérico dropcore_alerta (aprovado 2026-12-07);
 * 3) owners/admins — devoluções contestadas aguardando decisão (lembrete diário até
 *    decidir, mesmo dropcore_alerta).
 * Agendamento: Supabase pg_cron (web/scripts/add-cron-nota-fiscal-pendente-9h-brt.sql).
 */
import { NextResponse } from "next/server";
import { notificarSellersNotaFiscalPendente } from "@/lib/notifySellerNotaFiscalPendente";
import { whatsappPedidosTravadosResumoAdmins } from "@/lib/notifyAdminsPedidosTravadosResumo";
import { whatsappContestacoesPendentesAdmins } from "@/lib/notifyAdminsContestacoesPendentesWhatsApp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;

  const auth = req.headers.get("authorization")?.trim() ?? "";
  if (auth === `Bearer ${secret}`) return true;

  const manual = req.headers.get("x-cron-secret")?.trim();
  return manual === secret;
}

async function handle(req: Request): Promise<NextResponse> {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }
  const avisados = await notificarSellersNotaFiscalPendente();
  await whatsappPedidosTravadosResumoAdmins();
  await whatsappContestacoesPendentesAdmins();
  return NextResponse.json({ ok: true, sellers_avisados: avisados });
}

export async function GET(req: Request) {
  return handle(req);
}

export async function POST(req: Request) {
  return handle(req);
}
