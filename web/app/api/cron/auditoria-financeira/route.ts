/**
 * GET/POST /api/cron/auditoria-financeira
 * Robô auditor financeiro diário (07:30 BRT via pg_cron, add-auditoria-financeira-diaria.sql):
 * recalcula invariantes do financeiro por org e alerta admins se alguma conta não fechar.
 * Só leitura + notificação — nunca corrige dado sozinho (decisão é sempre do admin).
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { auditoriaFinanceiraOrg } from "@/lib/auditoriaFinanceiraDiaria";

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

async function distinctOrgIds(): Promise<string[]> {
  const { data } = await supabaseAdmin.from("sellers").select("org_id").not("org_id", "is", null);
  return [...new Set((data ?? []).map((r) => r.org_id as string))];
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const orgIds = await distinctOrgIds();
  const detalhes: { org_id: string; ok: boolean; problemas?: number; error?: string }[] = [];

  for (const org_id of orgIds) {
    try {
      const r = await auditoriaFinanceiraOrg(org_id);
      detalhes.push({ org_id, ok: true, problemas: r.problemas });
    } catch (e: unknown) {
      detalhes.push({ org_id, ok: false, error: e instanceof Error ? e.message : "Erro" });
    }
  }

  return NextResponse.json({ ok: true, orgs: orgIds.length, detalhes });
}

export async function POST(req: Request) {
  return GET(req);
}
