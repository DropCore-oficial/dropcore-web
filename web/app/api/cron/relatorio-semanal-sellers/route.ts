/**
 * GET/POST /api/cron/relatorio-semanal-sellers
 * Relatório semanal (segunda 07:40 BRT via pg_cron, add-relatorios-sellers-rpcs.sql):
 * e-mail rico completo pro seller (semana seg→dom + comparativo) e consolidado da
 * operação pros admins (sempre sai, mesmo zerado).
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { relatorioSemanalSellersOrg } from "@/lib/relatorioSellersSemanal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const auth = req.headers.get("authorization")?.trim() ?? "";
  if (auth === `Bearer ${secret}`) return true;
  return req.headers.get("x-cron-secret")?.trim() === secret;
}

async function distinctOrgIds(): Promise<string[]> {
  const { data } = await supabaseAdmin.from("sellers").select("org_id").not("org_id", "is", null);
  return [...new Set((data ?? []).map((r) => r.org_id as string))];
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  const orgIds = await distinctOrgIds();
  const detalhes: { org_id: string; ok: boolean; sellers?: number; admin?: boolean; error?: string }[] = [];
  for (const org_id of orgIds) {
    try {
      const r = await relatorioSemanalSellersOrg(org_id);
      detalhes.push({ org_id, ok: true, sellers: r.sellers, admin: r.adminEnviado });
    } catch (e: unknown) {
      detalhes.push({ org_id, ok: false, error: e instanceof Error ? e.message : "Erro" });
    }
  }
  return NextResponse.json({ ok: true, orgs: orgIds.length, detalhes });
}

export async function POST(req: Request) {
  return GET(req);
}
