/**
 * Trial concedido cancela cobrança coberta pelo teste (plano aprovado 2026-12-10, após o
 * incidente Smooth Modas: mensalidade de dezembro gerada em 02/12, trial de 60d registrado
 * depois — a cobrança ficou órfã e ainda disparou lembrete de WhatsApp; foi cancelada na mão
 * via fix-cancela-mensalidade-smooth-modas-trial-60d.sql).
 *
 * Regra: mensalidade `pendente` OU `inadimplente` com vencimento ESTRITAMENTE ANTES do fim
 * do teste (fuso São Paulo) é cancelada — durante o trial não existe cobrança efetiva.
 * `inadimplente` entra porque conceder trial a quem tem dívida em aberto senão deixaria a
 * cadência de WhatsApp "vencida" disparando pra sempre (o bloqueio já não vale em trial,
 * ver isInadimplente em lib/inadimplencia.ts).
 *
 * O `<` estrito protege a ÚNICA linha legítima durante trial: a que
 * `gerarMensalidadesParaOrgCiclo` cria com vencimento = data exata do fim do teste
 * (decisão 2026-12-02) — essa nunca é cancelada aqui.
 *
 * Isto NÃO é a volta do antigo `cancelarMensalidadesDuranteTrial` (que cancelava tudo de
 * quem estivesse em trial, removido em 2026-12-02): aqui só cai a cobrança cujo vencimento
 * o teste cobre, e a linha intencional do fim do teste fica de pé.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { hojeYmdSaoPaulo } from "@/lib/mensalidadeDiaVencimento";

/**
 * Cancela as mensalidades da entidade cobertas pelo trial. Retorna quantas cancelou
 * (0 se o trial é nulo/ inválido/ já expirado — nunca lança, pra não derrubar concessão
 * de trial nem cron por causa da limpeza).
 */
export async function cancelarMensalidadesCobertasPorTrial(
  sb: SupabaseClient,
  tipo: "seller" | "fornecedor",
  entidadeId: string,
  trialValidoAte: string | null | undefined,
): Promise<number> {
  if (!trialValidoAte) return 0;
  const fim = new Date(trialValidoAte);
  if (Number.isNaN(fim.getTime()) || fim.getTime() <= Date.now()) return 0;
  const fimTesteYmd = hojeYmdSaoPaulo(fim);

  const { data, error } = await sb
    .from("financial_mensalidades")
    .update({ status: "cancelado" })
    .eq("tipo", tipo)
    .eq("entidade_id", entidadeId)
    .in("status", ["pendente", "inadimplente"])
    .lt("vencimento_em", fimTesteYmd)
    .select("id");

  if (error) {
    console.error(
      `[trial-cancela-mensalidade] Erro ao cancelar mensalidades cobertas (${tipo} ${entidadeId}):`,
      error.message,
    );
    return 0;
  }
  return data?.length ?? 0;
}

/**
 * Rede de segurança do cron diário (8h BRT): varre toda entidade da org com trial ativo e
 * cancela qualquer mensalidade coberta que tenha escapado da camada da concessão —
 * autocorrige furo futuro em até 24h, antes de marcar inadimplente e disparar
 * lembrete/cobrança (e-mail e WhatsApp). Retorna o total cancelado na org.
 */
export async function cancelarMensalidadesCobertasPorTrialOrg(sb: SupabaseClient, orgId: string): Promise<number> {
  const now = new Date().toISOString();
  const [{ data: sellers }, { data: fornecedores }] = await Promise.all([
    sb.from("sellers").select("id, trial_valido_ate").eq("org_id", orgId).gt("trial_valido_ate", now),
    sb.from("fornecedores").select("id, trial_valido_ate").eq("org_id", orgId).gt("trial_valido_ate", now),
  ]);

  let total = 0;
  for (const s of (sellers ?? []) as { id: string; trial_valido_ate: string | null }[]) {
    total += await cancelarMensalidadesCobertasPorTrial(sb, "seller", s.id, s.trial_valido_ate);
  }
  for (const f of (fornecedores ?? []) as { id: string; trial_valido_ate: string | null }[]) {
    total += await cancelarMensalidadesCobertasPorTrial(sb, "fornecedor", f.id, f.trial_valido_ate);
  }
  return total;
}
