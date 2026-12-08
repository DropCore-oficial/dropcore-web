/**
 * Alertas de mensalidade via WhatsApp (1º caso real do canal — templates aprovados pelo Sr
 * Stark em 2026-12-07, espelhando o formato que a operação já usava via app terceiro).
 * Cadência aprovada: "vencendo" 1x só (até 3 dias antes do vencimento), "vencida" escalonada
 * (D0 do bloqueio → +3d → +7d → 1x/semana — nunca diário infinito, pra não derrubar a
 * qualidade do número oficial na Meta), resumo de inadimplentes pro admin 1x/dia.
 * Roda dentro do cron diário de mensalidades (app/api/cron/mensalidades-mes) — falha aqui
 * nunca derruba o cron (notifyUserWhatsApp engole tudo).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";
import { getUserIdParaEntidade } from "@/lib/entidadeUserId";
import { qtdFornecedorCdExtraCobravel, valorAddonCdFornecedorExtra } from "@/lib/cdFornecedorExtraAddonPrecos";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const LANG = "pt_BR";

/** Gaps da cadência escalonada da "vencida": D0 → +3d → +7d → semanal. */
const GAPS_VENCIDA_DIAS = [3, 4, 7];
const GAP_VENCIDA_SEMANAL_DIAS = 7;

function formatDataBR(ymd: string | null): string {
  if (!ymd) return "";
  const [ano, mes, dia] = ymd.split("-");
  return `${dia}/${mes}/${ano}`;
}

/** Capitaliza o primeiro nome — cadastro tem nome todo em minúsculo (ex. "athos rafael..."). */
function primeiroNomeCapitalizado(nomeCompleto: string): string {
  const primeiro = nomeCompleto.trim().split(/\s+/)[0] || "";
  return primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase();
}

/** Nome pra personalizar a mensagem ("🚨 Athos, ..."): responsável do seller, senão o nome da loja/empresa. */
async function nomeParaEntidade(tipo: "seller" | "fornecedor", entidadeId: string): Promise<string> {
  if (tipo === "seller") {
    const { data } = await supabaseAdmin
      .from("sellers")
      .select("nome, nome_responsavel")
      .eq("id", entidadeId)
      .maybeSingle();
    return primeiroNomeCapitalizado(data?.nome_responsavel?.trim() || data?.nome || "Seller");
  }
  const { data } = await supabaseAdmin.from("fornecedores").select("nome").eq("id", entidadeId).maybeSingle();
  return primeiroNomeCapitalizado(data?.nome || "Fornecedor");
}

/**
 * Linha "Assinatura" detalhada (pedido 2026-12-07: seller com fornecedor extra do CD tem
 * que VER que paga por ele): "R$ 197,90 (plano) + 1 fornecedor extra do CD (R$ 49,90)".
 * O detalhamento é recalculado na hora do envio com a MESMA função da geração da
 * mensalidade (qtdFornecedorCdExtraCobravel); se a conta não bater com o total realmente
 * cobrado (vínculo mudou no meio do mês), mostra só o total — nunca inventa parcela.
 */
async function assinaturaDetalhada(
  tipo: "seller" | "fornecedor",
  entidadeId: string,
  orgId: string,
  total: number
): Promise<string> {
  if (tipo !== "seller") return BRL.format(total);

  const { data } = await supabaseAdmin
    .from("seller_fornecedor_vinculos")
    .select("vinculado_em, cortesia, cortesia_ate, fornecedores(opera_no_cd)")
    .eq("org_id", orgId)
    .eq("seller_id", entidadeId)
    .is("desvinculado_em", null);

  type VinculoRow = {
    vinculado_em: string;
    cortesia: boolean;
    cortesia_ate: string | null;
    fornecedores: { opera_no_cd: boolean } | null;
  };
  const cdVinculos = ((data ?? []) as unknown as VinculoRow[]).filter((v) => v.fornecedores?.opera_no_cd === true);
  const hojeYmd = new Date().toISOString().slice(0, 10);
  const qtdExtra = qtdFornecedorCdExtraCobravel(cdVinculos, hojeYmd);
  const valorExtra = valorAddonCdFornecedorExtra(qtdExtra);
  if (valorExtra <= 0 || valorExtra >= total) return BRL.format(total);

  const base = Math.round((total - valorExtra) * 100) / 100;
  const rotuloExtra = qtdExtra === 1 ? "1 fornecedor extra do CD" : `${qtdExtra} fornecedores extras do CD`;
  return `${BRL.format(base)} (plano) + ${rotuloExtra} (${BRL.format(valorExtra)})`;
}

/** "10/12/2026 — daqui a 3 dias" / "— amanhã" / "— vence HOJE" (contagem regressiva no {{4}} do template). */
function vencimentoComContagem(ymd: string, diasRestantes: number): string {
  const data = formatDataBR(ymd);
  if (diasRestantes <= 0) return `${data} — vence HOJE`;
  if (diasRestantes === 1) return `${data} — amanhã`;
  return `${data} — daqui a ${diasRestantes} dias`;
}

/** Dias-antes-do-vencimento em que o lembrete sai: espaçado longe, diário perto
 * (cadência aprovada 2026-12-07: aviso cedo aos 7 dias, pressão só na reta final). */
const DIAS_LEMBRETE_VENCENDO = new Set([7, 3, 2, 1, 0]);

/**
 * "Vencendo": contagem regressiva nos dias 7 → 3 → 2 → 1 → HOJE antes do vencimento
 * (pedido Sr Stark 2026-12-07: "quero a contagem regressiva"; dias 6-4 em silêncio de
 * propósito — 8 mensagens seguidas antes de vencer viraria spam e derrubaria a qualidade
 * do número na Meta). wa_vencendo_enviado_em é "último envio": a trava é 1x/dia (o cron
 * roda 1x às 8h BRT, mas um retry manual do cron no mesmo dia não pode duplicar).
 * O e-mail diário continua por conta própria em mensalidadeVencimentoEmail.ts.
 */
export async function whatsappMensalidadeVencendo(orgId: string): Promise<void> {
  const hoje = new Date();
  const hojeStr = hoje.toISOString().slice(0, 10);
  const em7 = new Date(hoje);
  em7.setDate(em7.getDate() + 7);
  const em7Str = em7.toISOString().slice(0, 10);

  const { data: rows } = await supabaseAdmin
    .from("financial_mensalidades")
    .select("id, tipo, entidade_id, valor, vencimento_em, wa_vencendo_enviado_em")
    .eq("org_id", orgId)
    .eq("status", "pendente")
    .not("vencimento_em", "is", null)
    .gte("vencimento_em", hojeStr)
    .lte("vencimento_em", em7Str);
  if (!rows?.length) return;

  const inicioHoje = new Date();
  inicioHoje.setHours(0, 0, 0, 0);

  for (const r of rows) {
    if (r.wa_vencendo_enviado_em && new Date(r.wa_vencendo_enviado_em as string) >= inicioHoje) continue;

    const vencimento = r.vencimento_em as string;
    const diasRestantes = Math.round(
      (new Date(`${vencimento}T00:00:00Z`).getTime() - new Date(`${hojeStr}T00:00:00Z`).getTime()) /
        (24 * 60 * 60 * 1000)
    );
    if (!DIAS_LEMBRETE_VENCENDO.has(diasRestantes)) continue;

    const tipo = r.tipo as "seller" | "fornecedor";
    const userId = await getUserIdParaEntidade(tipo, r.entidade_id as string);
    if (!userId) continue;

    // "dropcore_mensalidade_lembrete" substituiu o "dropcore_mensalidade_vencendo"
    // original: a Meta recategorizou o 1º texto (com "evite o bloqueio") de UTILITY pra
    // MARKETING (~8x mais caro). Lembrete de pagamento seco permanece UTILITY.
    const total = Number(r.valor);
    const { enviado } = await notifyUserWhatsApp({
      userId,
      tipo: "mensalidade_vencendo",
      templateName: "dropcore_mensalidade_lembrete",
      languageCode: LANG,
      bodyParams: [
        await nomeParaEntidade(tipo, r.entidade_id as string),
        await assinaturaDetalhada(tipo, r.entidade_id as string, orgId, total),
        BRL.format(total),
        vencimentoComContagem(vencimento, diasRestantes),
      ],
    });
    // Só marca quando o WhatsApp saiu de verdade — pulado/falhou tenta de novo no
    // próximo cron (bug 2026-12-08: marcava como avisado sem ter enviado nada).
    if (enviado) {
      await supabaseAdmin.rpc("fn_mensalidade_wa_marcar", { p_id: r.id, p_evento: "vencendo" });
    }
  }
}

async function enviarVencida(
  orgId: string,
  m: {
    id: string;
    tipo: "seller" | "fornecedor";
    entidade_id: string;
    valor: number;
    vencimento_em: string | null;
  }
): Promise<void> {
  const userId = await getUserIdParaEntidade(m.tipo, m.entidade_id);
  if (!userId) return;

  const total = Number(m.valor);
  const { enviado } = await notifyUserWhatsApp({
    userId,
    tipo: "mensalidade_vencida",
    templateName: "dropcore_mensalidade_vencida",
    languageCode: LANG,
    bodyParams: [
      await nomeParaEntidade(m.tipo, m.entidade_id),
      formatDataBR(m.vencimento_em),
      await assinaturaDetalhada(m.tipo, m.entidade_id, orgId, total),
      BRL.format(total),
    ],
  });
  // Só marca quando o WhatsApp saiu de verdade — pulado/falhou mantém a mensalidade
  // elegível pro próximo cron (bug 2026-12-08: marcava como avisado sem ter enviado).
  if (enviado) {
    await supabaseAdmin.rpc("fn_mensalidade_wa_marcar", { p_id: m.id, p_evento: "vencida" });
  }
}

/**
 * "Vencida": toda inadimplente em aberto, na cadência D0 → +3d → +7d → semanal.
 * 1º aviso = wa_vencida_envios 0 (independe de QUANDO virou inadimplente — o cron horário
 * de inadimplência pode marcar a qualquer hora, mas o WhatsApp só sai aqui, às 8h).
 */
export async function whatsappMensalidadeVencida(orgId: string): Promise<void> {
  const { data: rows } = await supabaseAdmin
    .from("financial_mensalidades")
    .select("id, tipo, entidade_id, valor, vencimento_em, wa_vencida_envios, wa_vencida_ultimo_em")
    .eq("org_id", orgId)
    .eq("status", "inadimplente");
  if (!rows?.length) return;

  const agora = Date.now();
  for (const r of rows) {
    const envios = Number(r.wa_vencida_envios ?? 0);
    if (envios > 0) {
      const gapDias = GAPS_VENCIDA_DIAS[envios - 1] ?? GAP_VENCIDA_SEMANAL_DIAS;
      const ultimoMs = r.wa_vencida_ultimo_em ? new Date(r.wa_vencida_ultimo_em as string).getTime() : 0;
      if (agora - ultimoMs < gapDias * 24 * 60 * 60 * 1000) continue;
    }

    await enviarVencida(orgId, {
      id: r.id as string,
      tipo: r.tipo as "seller" | "fornecedor",
      entidade_id: r.entidade_id as string,
      valor: Number(r.valor),
      vencimento_em: r.vencimento_em as string | null,
    });
  }
}

/**
 * Resumo diário de inadimplentes pros admins/colaboradores da org (owner/admin sem vínculo
 * a seller/fornecedor, com telefone em org_members). 1 mensagem com TODOS os inadimplentes
 * — nunca um alerta por seller (decisão explícita do Sr Stark: economizar). Trava 1x/dia
 * via fn_whatsapp_ultimo_envio.
 */
export async function whatsappResumoInadimplentesAdmins(orgId: string): Promise<void> {
  const { data: rows } = await supabaseAdmin
    .from("financial_mensalidades")
    .select("tipo, entidade_id, valor")
    .eq("org_id", orgId)
    .eq("status", "inadimplente");
  if (!rows?.length) return;

  // 1 entidade pode ter mais de uma mensalidade em aberto — agrupa por entidade.
  const porEntidade = new Map<string, { tipo: "seller" | "fornecedor"; entidade_id: string; total: number }>();
  for (const r of rows) {
    const key = `${r.tipo}:${r.entidade_id}`;
    const atual = porEntidade.get(key) ?? {
      tipo: r.tipo as "seller" | "fornecedor",
      entidade_id: r.entidade_id as string,
      total: 0,
    };
    atual.total += Number(r.valor);
    porEntidade.set(key, atual);
  }

  // Cada item sai com o valor em aberto ao lado ("Djulios (R$ 197,90)") — pedido
  // 2026-12-07: o admin vê quanto cada um deve direto na mensagem, sem abrir o painel.
  const nomes: string[] = [];
  let totalGeral = 0;
  for (const e of porEntidade.values()) {
    totalGeral += e.total;
    const tabela = e.tipo === "seller" ? "sellers" : "fornecedores";
    const { data } = await supabaseAdmin.from(tabela).select("nome").eq("id", e.entidade_id).maybeSingle();
    nomes.push(`${data?.nome?.trim() || "Sem nome"} (${BRL.format(e.total)})`);
  }

  // Parâmetro de template não aceita quebra de linha — lista em linha única, cortada se longa.
  const MAX_NOMES = 8;
  const lista =
    nomes.length <= MAX_NOMES
      ? nomes.join(", ")
      : `${nomes.slice(0, MAX_NOMES).join(", ")} e +${nomes.length - MAX_NOMES}`;

  const { data: admins } = await supabaseAdmin
    .from("org_members")
    .select("user_id")
    .eq("org_id", orgId)
    .in("role_base", ["owner", "admin"])
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .not("telefone", "is", null);
  if (!admins?.length) return;

  const inicioHoje = new Date();
  inicioHoje.setHours(0, 0, 0, 0);

  for (const a of admins) {
    const { data: ultimo } = await supabaseAdmin.rpc("fn_whatsapp_ultimo_envio", {
      p_user_id: a.user_id,
      p_tipo: "inadimplentes_resumo",
    });
    if (ultimo && new Date(ultimo as string) >= inicioHoje) continue;

    await notifyUserWhatsApp({
      userId: a.user_id as string,
      tipo: "inadimplentes_resumo",
      templateName: "dropcore_inadimplentes_resumo",
      languageCode: LANG,
      bodyParams: [String(porEntidade.size), lista, BRL.format(totalGeral)],
    });
  }
}
