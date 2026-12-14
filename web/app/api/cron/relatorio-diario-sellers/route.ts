/**
 * GET/POST /api/cron/relatorio-diario-sellers
 * Relatório diário dos sellers (07:40 BRT via pg_cron, add-relatorios-sellers-rpcs.sql):
 * resumo de ontem por e-mail + sino (+ WhatsApp quando o template for aprovado na Meta).
 * Dia sem movimento = silêncio (decisão Sr Stark 2026-12-14).
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { relatorioDiarioSellersOrg } from "@/lib/relatorioSellersDiario";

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
  const detalhes: { org_id: string; ok: boolean; enviados?: number; sem_movimento?: number; error?: string }[] = [];
  for (const org_id of orgIds) {
    try {
      const r = await relatorioDiarioSellersOrg(org_id);
      detalhes.push({ org_id, ok: true, enviados: r.enviados, sem_movimento: r.semMovimento });
    } catch (e: unknown) {
      detalhes.push({ org_id, ok: false, error: e instanceof Error ? e.message : "Erro" });
    }
  }
  return NextResponse.json({ ok: true, orgs: orgIds.length, detalhes });
}

export async function POST(req: Request) {
  return GET(req);
}
