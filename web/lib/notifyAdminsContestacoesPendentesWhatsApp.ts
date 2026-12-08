/**
 * Lembrete diário via WhatsApp (cron 9h BRT, mesma rota do alerta de NF pendente) pros
 * owners/admins: devoluções CONTESTADAS pelo fornecedor aguardando decisão do admin
 * (ledger EM_DEVOLUCAO + fornecedor_contestou_em). Espelha o lembrete de e-mail/sino que
 * já existe (devolucaoContestadaLembrete.ts) — 3º canal, 1 mensagem agrupada por dia,
 * para sozinho quando decidir. Usa o template genérico `dropcore_alerta` (APPROVED).
 * Motivação: caso real de 2026-12-07 — contestação ficou 22 dias parada com e-mail diário
 * apontando pra lista onde ela não aparecia (bug do filtro client-side, corrigido junto:
 * todos os canais agora apontam pra /admin/pedidos?status=em_devolucao&contestadas=1).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";

const TIPO = "contestacoes_pendentes_resumo";
const MAX_ITENS = 5;
const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

type ContestacaoRow = {
  org_id: string;
  pedido_id: string | null;
  fornecedor_id: string | null;
  valor_total: number | null;
  fornecedor_contestou_em: string;
};

function diasDesde(iso: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / (24 * 60 * 60 * 1000)));
}

export async function whatsappContestacoesPendentesAdmins(): Promise<void> {
  const { data: rows } = await supabaseAdmin
    .from("financial_ledger")
    .select("org_id, pedido_id, fornecedor_id, valor_total, fornecedor_contestou_em")
    .eq("status", "EM_DEVOLUCAO")
    .not("fornecedor_contestou_em", "is", null);
  if (!rows?.length) return;

  const porOrg = new Map<string, ContestacaoRow[]>();
  for (const r of rows as ContestacaoRow[]) {
    const lista = porOrg.get(r.org_id) ?? [];
    lista.push(r);
    porOrg.set(r.org_id, lista);
  }

  const inicioHoje = new Date();
  inicioHoje.setHours(0, 0, 0, 0);

  for (const [orgId, itens] of porOrg) {
    const pedidoIds = itens.map((i) => i.pedido_id).filter(Boolean) as string[];
    const fornIds = [...new Set(itens.map((i) => i.fornecedor_id).filter(Boolean))] as string[];
    const [{ data: pedidos }, { data: fornecedores }] = await Promise.all([
      pedidoIds.length
        ? supabaseAdmin.from("pedidos").select("id, marketplace_numero").in("id", pedidoIds)
        : Promise.resolve({ data: [] as { id: string; marketplace_numero: string | null }[] }),
      fornIds.length
        ? supabaseAdmin.from("fornecedores").select("id, nome").in("id", fornIds)
        : Promise.resolve({ data: [] as { id: string; nome: string | null }[] }),
    ]);
    const numPorPedido = new Map((pedidos ?? []).map((p) => [p.id as string, p.marketplace_numero as string | null]));
    const nomeForn = new Map((fornecedores ?? []).map((f) => [f.id as string, (f.nome as string)?.trim() || "fornecedor"]));

    const descreve = (i: ContestacaoRow) => {
      const num = (i.pedido_id && numPorPedido.get(i.pedido_id)) || "s/nº";
      const forn = (i.fornecedor_id && nomeForn.get(i.fornecedor_id)) || "fornecedor";
      const dias = diasDesde(i.fornecedor_contestou_em);
      return `#${num} (${forn}, há ${dias} dia(s), ${BRL.format(Number(i.valor_total ?? 0))})`;
    };

    const texto =
      itens.length === 1
        ? `⚖️ Devolução contestada aguardando a sua decisão: ${descreve(itens[0])}. A liberação automática fica travada até você decidir`
        : `⚖️ ${itens.length} devoluções contestadas aguardando a sua decisão: ${itens
            .slice(0, MAX_ITENS)
            .map(descreve)
            .join(", ")}${itens.length > MAX_ITENS ? ` e mais ${itens.length - MAX_ITENS}` : ""}`;

    const { data: admins } = await supabaseAdmin
      .from("org_members")
      .select("user_id")
      .eq("org_id", orgId)
      .in("role_base", ["owner", "admin"])
      .is("fornecedor_id", null)
      .is("seller_id", null)
      .not("telefone", "is", null);
    if (!admins?.length) continue;

    for (const a of admins) {
      const { data: ultimo } = await supabaseAdmin.rpc("fn_whatsapp_ultimo_envio", {
        p_user_id: a.user_id,
        p_tipo: TIPO,
      });
      if (ultimo && new Date(ultimo as string) >= inicioHoje) continue;

      await notifyUserWhatsApp({
        userId: a.user_id as string,
        tipo: TIPO,
        templateName: "dropcore_alerta",
        languageCode: "pt_BR",
        bodyParams: [texto],
      });
    }
  }
}
