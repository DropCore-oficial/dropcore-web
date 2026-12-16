/**
 * GET/POST /api/cron/alertas-envio-falhas — varre falhas de envio de aviso (WhatsApp em
 * `whatsapp_mensagens`, e-mail em `email_logs`) da última hora e avisa o admin no
 * WhatsApp, agrupado (decisão 2026-12-08: "se algo falhar você fica sabendo na hora no
 * celular"). Agendamento: pg_cron a cada hora aos :10
 * (web/scripts/add-email-logs-e-saude-envios.sql).
 */
import { NextResponse } from "next/server";
import { whatsappAlertaEnvioFalhasAdmins } from "@/lib/notifyAdminsSaudeEnvios";
import { monitorarPedidosProducao } from "@/lib/monitorPedidosProducao";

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

async function handle(req: Request): Promise<NextResponse> {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Não autorizado" }, { status: 401 });
  }
  const avisados = await whatsappAlertaEnvioFalhasAdmins();
  // Vigia de produção do fluxo de pedidos (2026-12-16): cancelamentos em rajada e
  // "zero pedido novo há 20h+" — pega a classe dos incidentes de 21/11 e 23/11 em horas,
  // não em dias. Mesmo ritmo horário deste cron, trava própria de 6h.
  const producao = await monitorarPedidosProducao();
  return NextResponse.json({ ok: true, admins_avisados: avisados, producao });
}

export async function GET(req: Request) {
  return handle(req);
}

export async function POST(req: Request) {
  return handle(req);
}
