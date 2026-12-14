/**
 * GET/POST /api/cron/mensalidades-mes
 * Gera mensalidades do mês corrente (America/Sao_Paulo) para todas as orgs com sellers ou fornecedores
 * e marca inadimplentes. Agendamento: Supabase pg_cron (web/scripts/supabase-cron-jobs.sql), não Vercel Cron.
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { gerarMensalidadesParaOrgCiclo } from "@/lib/gerarMensalidadesCicloOrg";
import { cancelarMensalidadesCobertasPorTrialOrg } from "@/lib/cancelarMensalidadesCobertasPorTrial";
import { contarInadimplentes, marcarInadimplentes } from "@/lib/inadimplencia";
import { syncInadimplentesOrgAdminNotifications } from "@/lib/inadimplenciaOrgNotifications";
import { enviarEmailsMensalidadeVencida, enviarEmailsMensalidadeVencendo } from "@/lib/mensalidadeVencimentoEmail";
import {
  whatsappMensalidadeVencendo,
  whatsappMensalidadeVencida,
  whatsappResumoInadimplentesAdmins,
} from "@/lib/notifyMensalidadeWhatsApp";
import { whatsappSaudeDiariaAdmins } from "@/lib/notifyAdminsSaudeEnvios";
import { cicloMesAtualSaoPaulo } from "@/lib/mensalidadeDiaVencimento";
import { expirarConvitesNaoAceitos } from "@/lib/expirarConvitesNaoAceitos";
import { syncConvitesExpirandoOrgAdminNotifications } from "@/lib/convitesExpirandoOrgNotifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;

  const auth = req.headers.get("authorization")?.trim() ?? "";
  if (auth === `Bearer ${secret}`) return true;

  const cronHeader = req.headers.get("x-vercel-cron")?.trim();
  if (cronHeader === "1" && auth === `Bearer ${secret}`) return true;

  const manual = req.headers.get("x-cron-secret")?.trim();
  return manual === secret;
}

async function distinctOrgIds(): Promise<string[]> {
  const [{ data: s }, { data: f }] = await Promise.all([
    supabaseAdmin.from("sellers").select("org_id").not("org_id", "is", null),
    supabaseAdmin.from("fornecedores").select("org_id").not("org_id", "is", null),
  ]);
  const set = new Set<string>();
  for (const r of s ?? []) {
    const id = (r as { org_id?: string }).org_id;
    if (id) set.add(id);
  }
  for (const r of f ?? []) {
    const id = (r as { org_id?: string }).org_id;
    if (id) set.add(id);
  }
  return [...set];
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const ciclo = cicloMesAtualSaoPaulo();
  const orgIds = await distinctOrgIds();
  const detalhes: { org_id: string; ok: boolean; geradas?: number; trial_canceladas?: number; error?: string }[] = [];

  for (const org_id of orgIds) {
    try {
      await expirarConvitesNaoAceitos(supabaseAdmin, org_id);
      await syncConvitesExpirandoOrgAdminNotifications(supabaseAdmin, org_id);
      // Rede de segurança do trial (plano 2026-12-10): ANTES de marcar inadimplente e de
      // qualquer lembrete/cobrança (e-mail e WhatsApp abaixo), cancela mensalidade coberta
      // por trial ativo que tenha escapado da camada da concessão — autocorrige em até 24h.
      const trialCanceladas = await cancelarMensalidadesCobertasPorTrialOrg(supabaseAdmin, org_id);
      const marcados = await marcarInadimplentes(supabaseAdmin, org_id);
      if (marcados.length) await enviarEmailsMensalidadeVencida(marcados);
      await enviarEmailsMensalidadeVencendo(org_id);
      // WhatsApp de mensalidade sai SÓ neste cron diário (8h BRT) — nunca no horário de
      // inadimplência — pra alerta não chegar de madrugada (decisão Sr Stark 2026-12-07).
      await whatsappMensalidadeVencendo(org_id);
      await whatsappMensalidadeVencida(org_id);
      await whatsappResumoInadimplentesAdmins(org_id);
      const inad = await contarInadimplentes(supabaseAdmin, org_id);
      await syncInadimplentesOrgAdminNotifications(supabaseAdmin, org_id, inad);
      const g = await gerarMensalidadesParaOrgCiclo(org_id, ciclo);
      if (g.ok) {
        detalhes.push({ org_id, ok: true, geradas: g.geradas, ...(trialCanceladas > 0 ? { trial_canceladas: trialCanceladas } : {}) });
      } else {
        detalhes.push({ org_id, ok: false, error: g.error, ...(trialCanceladas > 0 ? { trial_canceladas: trialCanceladas } : {}) });
      }
    } catch (e: unknown) {
      detalhes.push({
        org_id,
        ok: false,
        error: e instanceof Error ? e.message : "Erro",
      });
    }
  }

  // Placar diário de saúde dos envios (decisão 2026-12-08) — fora do loop de orgs (é
  // global) e depois de tudo, pra falha aqui nunca atrapalhar a cobrança.
  try {
    await whatsappSaudeDiariaAdmins();
  } catch (e: unknown) {
    console.error("[mensalidades-mes] saúde diária falhou:", e);
  }

  const okCount = detalhes.filter((d) => d.ok).length;
  return NextResponse.json({
    ok: true,
    ciclo,
    orgs: orgIds.length,
    geradas_ok: okCount,
    detalhes,
  });
}

export async function POST(req: Request) {
  return GET(req);
}
