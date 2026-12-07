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
 * "Vencendo": mensalidades pendentes vencendo em até 3 dias, 1 única mensagem por
 * mensalidade (wa_vencendo_enviado_em como trava — o e-mail diário continua por conta
 * própria em mensalidadeVencimentoEmail.ts).
 */
export async function whatsappMensalidadeVencendo(orgId: string): Promise<void> {
  const hoje = new Date();
  const hojeStr = hoje.toISOString().slice(0, 10);
  const em3 = new Date(hoje);
  em3.setDate(em3.getDate() + 3);
  const em3Str = em3.toISOString().slice(0, 10);

  const { data: rows } = await supabaseAdmin
    .from("financial_mensalidades")
    .select("id, tipo, entidade_id, valor, vencimento_em")
    .eq("org_id", orgId)
    .eq("status", "pendente")
    .is("wa_vencendo_enviado_em", null)
    .not("vencimento_em", "is", null)
    .gte("vencimento_em", hojeStr)
    .lte("vencimento_em", em3Str);
  if (!rows?.length) return;

  for (const r of rows) {
    const tipo = r.tipo as "seller" | "fornecedor";
    const userId = await getUserIdParaEntidade(tipo, r.entidade_id as string);
    if (!userId) continue;

    // "dropcore_mensalidade_lembrete" substituiu o "dropcore_mensalidade_vencendo"
    // original: a Meta recategorizou o 1º texto (com "evite o bloqueio") de UTILITY pra
    // MARKETING (~8x mais caro). Lembrete de pagamento seco permanece UTILITY.
    const valor = BRL.format(Number(r.valor));
    await notifyUserWhatsApp({
      userId,
      tipo: "mensalidade_vencendo",
      templateName: "dropcore_mensalidade_lembrete",
      languageCode: LANG,
      bodyParams: [
        await nomeParaEntidade(tipo, r.entidade_id as string),
        valor,
        valor,
        formatDataBR(r.vencimento_em as string),
      ],
    });
    await supabaseAdmin.rpc("fn_mensalidade_wa_marcar", { p_id: r.id, p_evento: "vencendo" });
  }
}

async function enviarVencida(m: {
  id: string;
  tipo: "seller" | "fornecedor";
  entidade_id: string;
  valor: number;
  vencimento_em: string | null;
}): Promise<void> {
  const userId = await getUserIdParaEntidade(m.tipo, m.entidade_id);
  if (!userId) return;

  const valor = BRL.format(Number(m.valor));
  await notifyUserWhatsApp({
    userId,
    tipo: "mensalidade_vencida",
    templateName: "dropcore_mensalidade_vencida",
    languageCode: LANG,
    bodyParams: [await nomeParaEntidade(m.tipo, m.entidade_id), formatDataBR(m.vencimento_em), valor, valor],
  });
  await supabaseAdmin.rpc("fn_mensalidade_wa_marcar", { p_id: m.id, p_evento: "vencida" });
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

    await enviarVencida({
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

  const nomes: string[] = [];
  let totalGeral = 0;
  for (const e of porEntidade.values()) {
    totalGeral += e.total;
    const tabela = e.tipo === "seller" ? "sellers" : "fornecedores";
    const { data } = await supabaseAdmin.from(tabela).select("nome").eq("id", e.entidade_id).maybeSingle();
    nomes.push(data?.nome?.trim() || "Sem nome");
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
