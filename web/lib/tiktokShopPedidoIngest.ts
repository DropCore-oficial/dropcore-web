/**
 * Núcleo compartilhado de ingestão de um pedido do TikTok Shop pro DropCore — espelho de
 * mercadoLivrePedidoIngest.ts, usado pelo webhook (tempo real) e pelo cron de
 * reconciliação (rede de segurança). Mesma lógica nos dois, pra não divergir.
 *
 * Diferenças vs ML que importam aqui:
 * - O TikTok manda cada UNIDADE vendida como um line_item separado (sem quantity) —
 *   `agruparLineItemsPorSku` soma as repetições pra virar {sku, quantidade}.
 * - Só ingere pedido PAGO e pronto pra despachar (AWAITING_SHIPMENT em diante). UNPAID/
 *   ON_HOLD ainda podem morrer no próprio TikTok (janela de cancelamento do comprador) —
 *   ingerir cedo demais criaria pedido/bloqueio de saldo pra venda que nunca existiu.
 * - Destinatário vem no próprio detalhe do pedido (recipient_address.district_info),
 *   sem o hop extra de shipment do ML.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  getValidTiktokShopAccessToken,
  ttsBuscarPedidoDetalhe,
  type TiktokShopLineItem,
  type TiktokShopPedidoDetalhe,
} from "@/lib/tiktokShopApiClient";
import { submitSellerErpPedido, insertPedidoPlaceholder } from "@/lib/erp/submitSellerErpPedido";
import { calcularPrazoDespachoPedido } from "@/lib/pedidoSlaDespacho";
import { notifySellerAnuncioSemSku } from "@/lib/notifySellerAnuncioSemSku";
import { resolverFornecedoresAtivosDoSeller } from "@/lib/sellerFornecedoresCdAtivos";

/** Status do TikTok que significam "venda paga, despachar" — é quando o pedido entra no
 * DropCore. CANCELLED é tratado em cancelamentoTiktokReconciliacao.ts, nunca aqui. */
const STATUS_INGERIVEIS = new Set(["AWAITING_SHIPMENT", "PARTIALLY_SHIPPING", "AWAITING_COLLECTION"]);

export type IngerirPedidoTiktokResultado =
  | {
      ok: true;
      status:
        | "novo"
        | "duplicado"
        | "bloqueado"
        | "pendente_estoque"
        | "produto_nao_vinculado"
        | "anuncio_sem_sku"
        | "ignorado_anterior_conexao"
        | "ignorado_nao_pago";
    }
  | { ok: false; retryable: boolean; motivo: string };

/** Agrupa os line_items (1 por unidade no TikTok) em {sku, quantidade} — exportada pura
 * pra teste. Item sem seller_sku fica de fora (vira o caminho anuncio_sem_sku). */
export function agruparLineItemsPorSku(lineItems: TiktokShopLineItem[]): { sku: string; quantidade: number }[] {
  const porSku = new Map<string, number>();
  for (const li of lineItems) {
    const sku = li.seller_sku?.trim();
    if (!sku) continue;
    porSku.set(sku, (porSku.get(sku) ?? 0) + Math.max(1, Number(li.quantity ?? 1)));
  }
  return [...porSku.entries()].map(([sku, quantidade]) => ({ sku, quantidade }));
}

/** Cidade/UF do district_info (níveis de endereço do TikTok; nomes variam por país — no
 * Brasil L1=estado, L2=cidade). Best-effort igual ao destinatário do ML: null se não achar. */
export function extrairCidadeUf(order: TiktokShopPedidoDetalhe): { cidade: string | null; uf: string | null } {
  const niveis = order.recipient_address?.district_info ?? [];
  const porNivel = new Map<string, string>();
  for (const n of niveis) {
    const nome = n.address_level_name?.trim().toLowerCase();
    const valor = n.address_name?.trim();
    if (nome && valor) porNivel.set(nome, valor);
  }
  const uf = porNivel.get("state") ?? porNivel.get("estado") ?? porNivel.get("l1") ?? null;
  const cidade = porNivel.get("city") ?? porNivel.get("cidade") ?? porNivel.get("municipality") ?? porNivel.get("l2") ?? null;
  return { cidade, uf };
}

export async function ingerirPedidoTiktokShopPorSeller(params: {
  sellerId: string;
  orderId: string;
}): Promise<IngerirPedidoTiktokResultado> {
  const { data: sellerRow, error: sellerErr } = await supabaseAdmin
    .from("sellers")
    .select("id, org_id, plano")
    .eq("id", params.sellerId)
    .maybeSingle();
  if (sellerErr) return { ok: false, retryable: true, motivo: `Falha ao buscar seller: ${sellerErr.message}` };
  if (!sellerRow) return { ok: false, retryable: false, motivo: "Seller não encontrado." };

  const fornecedorIdsAtivos = await resolverFornecedoresAtivosDoSeller({
    seller_id: sellerRow.id,
    org_id: sellerRow.org_id,
  });
  if (fornecedorIdsAtivos.length === 0) return { ok: false, retryable: false, motivo: "Seller sem fornecedor vinculado." };

  const ctx = await getValidTiktokShopAccessToken(sellerRow.id);
  if (!ctx) return { ok: false, retryable: true, motivo: "Sem token válido do TikTok Shop." };

  const orderRes = await ttsBuscarPedidoDetalhe(params.orderId, ctx);
  if (!orderRes.ok) {
    return { ok: false, retryable: true, motivo: `Falha ao buscar pedido ${params.orderId} na API do TikTok Shop: ${orderRes.erro}` };
  }
  const order = orderRes.order;
  if (!order) return { ok: false, retryable: false, motivo: `Pedido ${params.orderId} não existe na loja conectada.` };

  if (!STATUS_INGERIVEIS.has(order.status)) {
    return { ok: true, status: "ignorado_nao_pago" };
  }

  // Pedido criado ANTES do seller conectar a loja não é desta operação — mesma lição do
  // ML de 2026-09-26 (conta reconectada vazou histórico de outra empresa). Ignora.
  const { data: integData } = await supabaseAdmin.rpc("fn_seller_tiktokshop_integracao_get", {
    p_seller_id: sellerRow.id,
  });
  const integRow = (Array.isArray(integData) ? integData[0] : integData) as { created_at?: string } | null;
  if (integRow?.created_at && order.create_time) {
    const conectadoEm = new Date(integRow.created_at).getTime();
    const pedidoEm = order.create_time * 1000;
    if (!Number.isNaN(conectadoEm) && pedidoEm < conectadoEm) {
      return { ok: true, status: "ignorado_anterior_conexao" };
    }
  }

  const compradorNome = order.recipient_address?.name?.trim() || null;
  const { cidade, uf } = extrairCidadeUf(order);
  const precoVenda = Number(order.payment?.total_amount ?? 0) || null;

  const items = agruparLineItemsPorSku(order.line_items ?? []);

  if (items.length === 0) {
    // Produto do TikTok sem o SKU do DropCore preenchido — placeholder visível pro seller
    // em vez de descartar (mesmo raciocínio do incidente Galileus, ver submitSellerErpPedido).
    const titulo = order.line_items?.[0]?.product_name?.trim();
    const nomeProduto = titulo || `Produto do TikTok Shop (pedido ${params.orderId})`;
    const slaPrazoDespacho = await calcularPrazoDespachoPedido({
      canalVenda: "tiktok_shop",
      etiquetaImpressaEm: null,
      sellerId: sellerRow.id,
      marketplaceNumero: params.orderId,
    }).catch(() => null);

    const motivoSeller = `O produto "${nomeProduto}" não tem nenhum SKU do DropCore cadastrado no TikTok Shop. Essa venda não gera saldo nem despacho automático — preencha o campo "SKU do vendedor" do produto no TikTok com o SKU do DropCore pra ela entrar automaticamente.`;

    const placeholderResult = await insertPedidoPlaceholder({
      org_id: sellerRow.org_id,
      seller_id: sellerRow.id,
      fornecedor_id: fornecedorIdsAtivos[0]!,
      referencia_externa: `tts:${params.orderId}`,
      tracking_codigo: null,
      metodo_envio: null,
      meta: {
        nome_produto: nomeProduto,
        marketplace_numero: params.orderId,
        comprador_nome: compradorNome,
        comprador_cidade: cidade,
        comprador_uf: uf,
        canal_venda: "tiktok_shop",
        preco_venda: precoVenda,
      },
      valor_fornecedor: 0,
      valor_dropcore: 0,
      valor_total: 0,
      items: [],
      skuRows: [],
      status: "anuncio_sem_sku",
      motivo_bloqueio: motivoSeller,
      motivo_bloqueio_responsavel: "seller",
      sla_prazo_despacho: slaPrazoDespacho ? slaPrazoDespacho.toISOString() : null,
      evento: {
        tipo: "anuncio_sem_sku",
        descricao: `Pedido do TikTok Shop sem SKU cadastrado no produto (order ${params.orderId}).`,
      },
      notify: (pedido_id) =>
        notifySellerAnuncioSemSku({
          org_id: sellerRow.org_id,
          seller_id: sellerRow.id,
          pedido_id,
          nome_produto: nomeProduto,
          sla_prazo_despacho: slaPrazoDespacho ? slaPrazoDespacho.toISOString() : null,
          urgente: false,
        }),
    });

    if (placeholderResult.ok) return { ok: true, status: "anuncio_sem_sku" };
    if (placeholderResult.error_code === "PEDIDO_DUPLICADO") return { ok: true, status: "duplicado" };
    return {
      ok: false,
      retryable: placeholderResult.error_code === "INTERNAL_ERROR",
      motivo: placeholderResult.error_message,
    };
  }

  const result = await submitSellerErpPedido({
    org_id: sellerRow.org_id,
    seller: {
      id: sellerRow.id,
      plano: sellerRow.plano,
    },
    referencia_externa: `tts:${params.orderId}`,
    items,
    meta: {
      marketplace_numero: params.orderId,
      comprador_nome: compradorNome,
      comprador_cidade: cidade,
      comprador_uf: uf,
      canal_venda: "tiktok_shop",
      preco_venda: precoVenda,
    },
  });

  if (result.ok) {
    const status =
      result.status === "bloqueado" || result.status === "pendente_estoque" || result.status === "produto_nao_vinculado"
        ? result.status
        : "novo";
    return { ok: true, status };
  }
  if (result.error_code === "PEDIDO_DUPLICADO") return { ok: true, status: "duplicado" };

  return { ok: false, retryable: result.error_code === "INTERNAL_ERROR", motivo: result.error_message };
}
