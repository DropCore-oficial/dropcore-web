/**
 * Devoluções do TikTok Shop (Fase 7, 2026-12-16) — mesmo registro, trava financeira,
 * telas e fluxo humano do ML (seller_ml_devolucoes_detectadas + fn_devolucao_*), com o
 * claim id prefixado `tts:{return_id}` (as varreduras do ML pulam esse prefixo e
 * vice-versa). Diferença a favor: a API do TikTok é EXPLÍCITA (return_type/return_status)
 * — nada da heurística repentant/sem_evidencia do ML; criterio registrado: "tts_return".
 *
 * Desfechos (espelho dos passos 3/4 da varredura ML, allowlist conservadora):
 * - RETURN_RECEIVED/SUCCESS com peça voltando (RETURN_AND_REFUND) → carimba a entrega
 *   (fn_devolucao_marcar_entrega_confirmada_ml) e o fornecedor ganha as 72h normais.
 * - REJECT/CANCEL (pedido de devolução negado/desistido) → venda mantida
 *   (fn_devolucao_venda_mantida_liberar) — volta pro fluxo de repasse.
 * - SUCCESS com type REFUND (reembolso SEM a peça voltar): caso sem equivalente no ML
 *   (lá a cobertura sai do bolso do ML; aqui sai do settlement do seller) — NÃO tem
 *   desfecho automático de propósito: fica travado pro admin decidir na tela, até o Sr
 *   Stark definir a regra comercial. Qualquer status desconhecido idem (só loga).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  getValidTiktokShopAccessToken,
  ttsBuscarReturnsPorPedido,
  type TiktokShopReturn,
} from "@/lib/tiktokShopApiClient";
import { registrarDevolucaoPosRepasse } from "@/lib/devolucaoPosRepasse";
import { notifySellerPedidoAtencao } from "@/lib/notifySellerPedidoAtencao";
import { notifyAdminsDevolucaoMl } from "@/lib/notifyAdminsDevolucaoMl";
import { notifyFornecedorDevolucao } from "@/lib/notifyFornecedorDevolucao";
import { notifyFornecedorEntregaDevolucaoConfirmada } from "@/lib/notifyFornecedorEntregaDevolucaoConfirmada";

const PRAZO_CONFIRMACAO_HORAS = 72;

/** Tipos que significam devolução/reembolso de venda concluída — CANCEL é pré-envio e
 * pertence ao fluxo de cancelamento (cancelamentoTiktokReconciliacao). */
const TYPES_DEVOLUCAO = new Set(["REFUND", "RETURN_AND_REFUND"]);

/** Pedido de devolução morto na origem — nunca registra nem trava nada. */
const STATUS_NEGADA = new Set(["RETURN_OR_REFUND_REQUEST_REJECT", "RETURN_OR_REFUND_REQUEST_CANCEL"]);

function claimIdTts(returnId: string): string {
  return `tts:${returnId}`;
}

export function ehDevolucaoTtsAtiva(r: TiktokShopReturn): boolean {
  if (!TYPES_DEVOLUCAO.has(r.return_type ?? "")) return false;
  return !STATUS_NEGADA.has(r.return_status ?? "");
}

/**
 * Detecta devoluções de UM pedido do TikTok (webhook tipo 2 em tempo real; a varredura de
 * desfechos cobre o que o webhook perder). Registra 1x por return_id e trava o dinheiro
 * pelo mesmo caminho do ML (auto_travar; ledger já PAGO vira débito pós-repasse).
 */
export async function detectarDevolucaoTiktokPorPedido(params: {
  sellerId: string;
  orgId: string;
  orderId: string;
}): Promise<void> {
  const ctx = await getValidTiktokShopAccessToken(params.sellerId);
  if (!ctx) return;

  const returns = await ttsBuscarReturnsPorPedido(params.orderId, ctx);
  if (!returns || returns.length === 0) return;

  const ativas = returns.filter(ehDevolucaoTtsAtiva);
  if (ativas.length === 0) return;

  const claimIds = ativas.map((r) => claimIdTts(r.return_id));
  const { data: existentes } = await supabaseAdmin.rpc("fn_ml_devolucao_detectada_claim_ids_existentes", {
    p_ml_claim_ids: claimIds,
  });
  const jaConhecidos = new Set((existentes ?? []) as string[]);

  const { data: sellerRow } = await supabaseAdmin
    .from("sellers")
    .select("nome")
    .eq("id", params.sellerId)
    .maybeSingle();

  for (const r of ativas) {
    if (jaConhecidos.has(claimIdTts(r.return_id))) continue;
    await registrarDevolucaoTts(r, params.sellerId, params.orgId, sellerRow?.nome ?? null);
  }
}

async function registrarDevolucaoTts(
  r: TiktokShopReturn,
  sellerId: string,
  orgId: string,
  sellerNome: string | null
): Promise<void> {
  // No TikTok o vínculo com o pedido é direto (order_id no return) — sem o hop de
  // resource/shipment do ML.
  const { data: pedido } = await supabaseAdmin
    .from("pedidos")
    .select("id, ledger_id, fornecedor_id")
    .eq("seller_id", sellerId)
    .eq("marketplace_numero", r.order_id)
    .eq("canal_venda", "tiktok_shop")
    .eq("e_teste", false)
    .maybeSingle();

  const fornecedorId = (pedido?.fornecedor_id as string | null) ?? null;

  // Mesma regra do ML pra pedido multi-fornecedor: resolve a linha do fornecedor real,
  // não o ledger representativo do pedido.
  let ledgerIdDoFornecedor: string | null = (pedido?.ledger_id as string | null) ?? null;
  if (pedido?.id && fornecedorId) {
    const { data: ledgerMatch } = await supabaseAdmin
      .from("financial_ledger")
      .select("id")
      .eq("pedido_id", pedido.id)
      .eq("fornecedor_id", fornecedorId)
      .in("tipo", ["BLOQUEIO", "VENDA"])
      .order("data_evento", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (ledgerMatch?.id) ledgerIdDoFornecedor = ledgerMatch.id;
  }

  const { data: registro } = await supabaseAdmin
    .rpc("fn_ml_devolucao_detectada_registrar", {
      p_org_id: orgId,
      p_seller_id: sellerId,
      p_ml_claim_id: claimIdTts(r.return_id),
      p_ml_resource: "order",
      p_ml_resource_id: r.order_id,
      p_ml_reason_id: r.return_reason ?? r.return_type ?? "tts",
      p_ml_rules_engine_triage: [],
      p_criterio: "tts_return",
      p_pedido_id: pedido?.id ?? null,
      p_ledger_id: ledgerIdDoFornecedor,
      p_fornecedor_id: fornecedorId,
    })
    .single();

  const linha = registro as { ja_existia: boolean; devolucao_id: string } | null;
  if (!linha || linha.ja_existia) return;

  let devolucaoPosRepasseRegistrada = false;
  if (ledgerIdDoFornecedor) {
    const { data: travaResultado } = await supabaseAdmin
      .rpc("fn_devolucao_auto_travar", { p_ledger_id: ledgerIdDoFornecedor })
      .single();
    const travou = (travaResultado as { ok: boolean } | null)?.ok ?? false;

    // Mesmo fallback do ML (achado 2026-11-11): repasse já saiu → débito a descontar.
    if (!travou && fornecedorId) {
      const { data: ledgerAtual } = await supabaseAdmin
        .from("financial_ledger")
        .select("status")
        .eq("id", ledgerIdDoFornecedor)
        .maybeSingle();
      if (ledgerAtual?.status === "PAGO") {
        const resultado = await registrarDevolucaoPosRepasse(orgId, ledgerIdDoFornecedor);
        if (resultado.ok) devolucaoPosRepasseRegistrada = true;
        else console.error("[tiktokShopDevolucaoDeteccao] pós-repasse:", ledgerIdDoFornecedor, resultado.error);
      }
    }
  }

  await Promise.all([
    notifySellerPedidoAtencao({
      org_id: orgId,
      seller_id: sellerId,
      pedido_id: pedido?.id ?? null,
      tipo: "devolucao_ml_provavel_seller",
      motivo:
        r.return_type === "REFUND"
          ? "O comprador abriu um pedido de reembolso no TikTok Shop (sem devolver a peça)."
          : "O comprador abriu uma devolução no TikTok Shop — a peça deve voltar pro fornecedor.",
    }),
    notifyAdminsDevolucaoMl({
      org_id: orgId,
      seller_id: sellerId,
      seller_nome: sellerNome,
      pedido_id: pedido?.id ?? null,
      ml_claim_id: claimIdTts(r.return_id),
      criterio: "tts_return",
    }),
    fornecedorId && ledgerIdDoFornecedor && !devolucaoPosRepasseRegistrada
      ? notifyFornecedorDevolucao({ org_id: orgId, fornecedor_id: fornecedorId, ledger_id: ledgerIdDoFornecedor })
      : Promise.resolve(),
  ]);

  await supabaseAdmin.rpc("fn_ml_devolucao_detectada_marcar_notificado", { p_id: linha.devolucao_id });
}

/**
 * Varredura de desfechos das devoluções TikTok travadas (espelho dos passos 3/4 do ML) —
 * roda na reconciliação de 15 min. Linha contestada/confirmada pelo fornecedor nunca é
 * tocada (fluxo humano).
 */
export async function processarDesfechosDevolucaoTiktok(): Promise<{
  verificadas: number;
  entregasCarimbadas: number;
  vendasMantidas: number;
  erros: number;
}> {
  const resumo = { verificadas: 0, entregasCarimbadas: 0, vendasMantidas: 0, erros: 0 };

  const { data: pendentes, error } = await supabaseAdmin
    .from("seller_ml_devolucoes_detectadas")
    .select("ml_claim_id, ml_resource_id, seller_id, org_id, ledger_id, fornecedor_id")
    .not("ledger_id", "is", null)
    .like("ml_claim_id", "tts:%");
  if (error) {
    console.error("[tiktokShopDevolucaoDeteccao] listar pendentes:", error.message);
    return { ...resumo, erros: 1 };
  }
  if (!pendentes?.length) return resumo;

  const ledgerIds = [...new Set(pendentes.map((p) => p.ledger_id as string))];
  const { data: ledgers } = await supabaseAdmin
    .from("financial_ledger")
    .select("id")
    .in("id", ledgerIds)
    .eq("status", "EM_DEVOLUCAO")
    .is("em_devolucao_entrega_confirmada_ml_em", null)
    .is("fornecedor_confirmou_recebimento_em", null)
    .is("fornecedor_contestou_em", null);
  const elegiveis = new Set((ledgers ?? []).map((l) => l.id as string));
  const alvo = pendentes.filter((p) => elegiveis.has(p.ledger_id as string));

  const ctxCache = new Map<string, Awaited<ReturnType<typeof getValidTiktokShopAccessToken>>>();

  for (const row of alvo) {
    const sellerId = row.seller_id as string;
    try {
      let ctx = ctxCache.get(sellerId);
      if (ctx === undefined) {
        ctx = await getValidTiktokShopAccessToken(sellerId);
        ctxCache.set(sellerId, ctx);
      }
      if (!ctx) continue;

      resumo.verificadas++;
      const returns = await ttsBuscarReturnsPorPedido(String(row.ml_resource_id), ctx);
      const retorno = (returns ?? []).find((r) => claimIdTts(r.return_id) === row.ml_claim_id);
      if (!retorno) continue;

      const status = retorno.return_status ?? "";

      if (STATUS_NEGADA.has(status)) {
        // Devolução negada/desistida — venda mantida, dinheiro volta pro fluxo de repasse.
        await supabaseAdmin.rpc("fn_devolucao_venda_mantida_liberar", {
          p_ledger_id: row.ledger_id,
          p_motivo: `Devolução ${row.ml_claim_id} negada/cancelada no TikTok Shop (${status}).`,
        });
        resumo.vendasMantidas++;
        continue;
      }

      const pecaVoltou =
        retorno.return_type === "RETURN_AND_REFUND" &&
        (status === "RETURN_RECEIVED" || status === "RETURN_OR_REFUND_REQUEST_SUCCESS");
      if (pecaVoltou) {
        const { data: marcado } = await supabaseAdmin
          .rpc("fn_devolucao_marcar_entrega_confirmada_ml", { p_ledger_id: row.ledger_id })
          .single();
        const resultado = marcado as { ok: boolean; ja_confirmada: boolean } | null;
        if (resultado?.ok && !resultado.ja_confirmada) {
          resumo.entregasCarimbadas++;
          if (row.fornecedor_id) {
            await notifyFornecedorEntregaDevolucaoConfirmada({
              org_id: row.org_id as string,
              fornecedor_id: row.fornecedor_id as string,
              ledger_id: row.ledger_id as string,
              prazoHoras: PRAZO_CONFIRMACAO_HORAS,
            });
          }
        }
      }
      // REFUND concluído sem peça voltar (e qualquer status desconhecido): fica travado
      // de propósito pro admin — ver comentário do cabeçalho.
    } catch (e) {
      resumo.erros++;
      console.error(`[tiktokShopDevolucaoDeteccao] desfecho ${row.ml_claim_id}:`, e);
    }
  }

  return resumo;
}
