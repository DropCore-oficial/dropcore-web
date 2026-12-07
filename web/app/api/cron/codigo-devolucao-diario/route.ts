/**
 * GET/POST /api/cron/codigo-devolucao-diario
 * Rotina diária (7:30 BRT = 10:30 UTC via pg_cron) pedindo a todo seller ativo a
 * "liberação de hoje" do Mercado Livre pra devolução poder ser recebida no CD — só
 * WhatsApp, sem sino/e-mail (decisão 2026-12-07). Agendamento:
 * web/scripts/add-cron-codigo-devolucao-730-brt.sql.
 */
import { NextResponse } from "next/server";
import { whatsappCodigoDevolucaoDiario } from "@/lib/notifySellerCodigoDevolucaoDiario";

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
  const avisados = await whatsappCodigoDevolucaoDiario();
  return NextResponse.json({ ok: true, sellers_avisados: avisados });
}

export async function GET(req: Request) {
  return handle(req);
}

export async function POST(req: Request) {
  return handle(req);
}
