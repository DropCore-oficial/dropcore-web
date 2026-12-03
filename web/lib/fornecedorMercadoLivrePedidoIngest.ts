/**
 * "Meus Pedidos" do fornecedor — pull dos pedidos de venda direta do fornecedor na própria
 * conta Mercado Livre pra dentro do DropCore, só pra ele conseguir imprimir a etiqueta de lá
 * (pedido do Sr Stark 2026-12-02). Fase 1: sem CD, sem cobrança, sem tocar no financeiro da
 * DropCore — tabela própria (`fornecedor_pedidos_ml`), nada disso passa por `pedidos`.
 * Reaproveita o mesmo cliente ML genérico (`mercadoLivreApiClient.ts`) que o seller já usa —
 * só muda o token (`getValidMercadoLivreAccessTokenFornecedor`).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getValidMercadoLivreAccessTokenFornecedor } from "@/lib/mercadoLivreApiClientFornecedor";
import {
  mlBuscarOrderDetalheBruto,
  mlBuscarShipmentDetalheBruto,
  mlBuscarIdsPedidosRecentesPorSeller,
  mlBuscarEtiquetaPdf,
  type MercadoLivreAuthContext,
} from "@/lib/mercadoLivreApiClient";
import type { ItemInfoEtiqueta } from "@/lib/etiquetaInfoPagePdf";

type MlOrderDetalheFornecedor = {
  id?: number | string;
  status?: string;
  date_created?: string;
  total_amount?: number;
  pack_id?: number | string | null;
  shipping?: { id?: number | string | null } | null;
  order_items?: Array<{
    item?: {
      title?: string | null;
      seller_sku?: string | null;
      variation_attributes?: Array<{ value_name?: string | null }>;
    };
    quantity?: number;
  }>;
};

function mapearItens(order: MlOrderDetalheFornecedor): ItemInfoEtiqueta[] {
  return (order.order_items ?? []).map((oi) => {
    const variacao =
      (oi.item?.variation_attributes ?? [])
        .map((a) => a.value_name)
        .filter(Boolean)
        .join(" · ") || null;
    return {
      sku: oi.item?.seller_sku ?? null,
      nome_produto: oi.item?.title ?? null,
      cor: null,
      tamanho: variacao,
      quantidade: Number(oi.quantity ?? 1),
    };
  });
}

/** Mesmo racional de `buscarDestinatarioReal` em `mercadoLivrePedidoIngest.ts` (seller):
 * `buyer.nickname` é mascarado, o nome/cidade/UF de entrega de verdade vem do shipment.
 * Também devolve `shipment.status` (pending/handling/ready_to_ship/shipped/delivered/
 * not_delivered/cancelled) — vira as abas de status da tela "Meus Pedidos". */
async function buscarDestinatarioEStatusEnvio(
  shippingId: number | string | null | undefined,
  ctx: MercadoLivreAuthContext
): Promise<{ nome: string | null; cidade: string | null; uf: string | null; statusEnvio: string | null }> {
  if (shippingId == null) return { nome: null, cidade: null, uf: null, statusEnvio: null };
  try {
    const shipment = await mlBuscarShipmentDetalheBruto(String(shippingId), ctx);
    const endereco = (shipment as { receiver_address?: unknown })?.receiver_address as
      | { receiver_name?: string | null; city?: { name?: string | null } | null; state?: { id?: string | null; name?: string | null } | null }
      | undefined;
    const statusEnvio = (shipment as { status?: string | null } | null)?.status ?? null;
    return {
      nome: endereco?.receiver_name?.trim() || null,
      cidade: endereco?.city?.name?.trim() || null,
      uf: endereco?.state?.id?.trim() || endereco?.state?.name?.trim() || null,
      statusEnvio,
    };
  } catch (e) {
    console.warn("[fornecedorMercadoLivrePedidoIngest] falha ao buscar destinatário/status de envio:", e);
    return { nome: null, cidade: null, uf: null, statusEnvio: null };
  }
}

export type IngerirPedidoMlFornecedorResultado = { ok: true } | { ok: false; motivo: string };

/** Busca 1 pedido específico no ML e grava/atualiza em `fornecedor_pedidos_ml` — usado tanto
 * pelo webhook (tempo real) quanto pelo pull manual. */
export async function ingerirPedidoMlDoFornecedor(params: {
  fornecedorId: string;
  orgId: string;
  orderId: string;
}): Promise<IngerirPedidoMlFornecedorResultado> {
  const ctx = await getValidMercadoLivreAccessTokenFornecedor(params.fornecedorId);
  if (!ctx) return { ok: false, motivo: "Fornecedor sem conexão Mercado Livre válida." };

  const order = (await mlBuscarOrderDetalheBruto(params.orderId, ctx)) as MlOrderDetalheFornecedor | null;
  if (!order) return { ok: false, motivo: "Pedido não encontrado no Mercado Livre." };

  const destinatario = await buscarDestinatarioEStatusEnvio(order.shipping?.id, ctx);
  const itens = mapearItens(order);

  const { error } = await supabaseAdmin.rpc("fn_fornecedor_pedido_ml_upsert", {
    p_org_id: params.orgId,
    p_fornecedor_id: params.fornecedorId,
    p_marketplace_numero: String(order.id ?? params.orderId),
    p_marketplace_pack_id: order.pack_id != null ? String(order.pack_id) : null,
    p_status_ml: order.status ?? null,
    p_status_envio_ml: destinatario.statusEnvio,
    p_comprador_nome: destinatario.nome,
    p_comprador_cidade: destinatario.cidade,
    p_comprador_uf: destinatario.uf,
    p_valor_total: order.total_amount ?? null,
    p_itens: itens,
    p_criado_em_ml: order.date_created ?? null,
  });
  if (error) return { ok: false, motivo: error.message };

  // Busca a etiqueta ANTES do fornecedor pedir, só pra pedido ainda não despachado (aba
  // "Buffer"/"Pra enviar") — é o que diferencia essas duas abas de verdade: "Buffer" é
  // quando o Mercado Livre ainda não liberou (`NOT_PRINTABLE_STATUS`), "Pra enviar" é quando
  // já liberou mas o fornecedor ainda não clicou em imprimir. Pedido já enviado/entregue/
  // cancelado não precisa mais disso. Busca best-effort — falha aqui não derruba a ingestão
  // do pedido em si, só fica sem etiqueta pré-buscada (o botão individual ainda cobre).
  const statusEnvio = destinatario.statusEnvio;
  const aindaNaoDespachado = statusEnvio == null || ["pending", "handling", "ready_to_ship"].includes(statusEnvio);
  if (aindaNaoDespachado && order.status !== "cancelled") {
    await buscarEGravarEtiquetaFornecedor({ fornecedorId: params.fornecedorId, marketplaceNumero: String(order.id ?? params.orderId) });
  }

  return { ok: true };
}

/** Pull manual (botão "Atualizar") — varre pedidos dos últimos 30 dias e ingere 1 a 1.
 * Idempotente (upsert por marketplace_numero), seguro de rodar quantas vezes quiser. */
export async function sincronizarPedidosMlDoFornecedor(params: {
  fornecedorId: string;
  orgId: string;
}): Promise<{ ok: true; processados: number } | { ok: false; motivo: string }> {
  const ctx = await getValidMercadoLivreAccessTokenFornecedor(params.fornecedorId);
  if (!ctx) return { ok: false, motivo: "Fornecedor sem conexão Mercado Livre válida." };

  const agora = new Date();
  const trintaDiasAtras = new Date(agora.getTime() - 30 * 24 * 60 * 60 * 1000);
  const orderIds = await mlBuscarIdsPedidosRecentesPorSeller(ctx, trintaDiasAtras.toISOString(), agora.toISOString());

  let processados = 0;
  for (const orderId of orderIds) {
    const r = await ingerirPedidoMlDoFornecedor({ fornecedorId: params.fornecedorId, orgId: params.orgId, orderId });
    if (r.ok) processados++;
  }
  return { ok: true, processados };
}

/** Busca a etiqueta oficial do ML (mesmo pipeline do seller: crop + rotação física já
 * aplicados dentro de `mlBuscarEtiquetaPdf`) e grava em `fornecedor_pedidos_ml`. Em caso de
 * falha (ex: NOT_PRINTABLE_STATUS = ainda em buffer do próprio ML), registra o motivo em
 * `etiqueta_erro` — é o que diferencia a aba "Buffer" de "nunca tentou buscar ainda". */
export async function buscarEGravarEtiquetaFornecedor(params: {
  fornecedorId: string;
  marketplaceNumero: string;
}): Promise<{ ok: true; pdfBase64: string } | { ok: false; motivo: string }> {
  const ctx = await getValidMercadoLivreAccessTokenFornecedor(params.fornecedorId);
  if (!ctx) return { ok: false, motivo: "Fornecedor sem conexão Mercado Livre válida." };

  const { pdfBase64, erro } = await mlBuscarEtiquetaPdf(ctx, params.marketplaceNumero);
  if (!pdfBase64) {
    const motivo = erro ?? "Etiqueta ainda não disponível no Mercado Livre.";
    await supabaseAdmin.rpc("fn_fornecedor_pedido_ml_etiqueta_erro_set", {
      p_fornecedor_id: params.fornecedorId,
      p_marketplace_numero: params.marketplaceNumero,
      p_erro: motivo,
    });
    return { ok: false, motivo };
  }

  const { error } = await supabaseAdmin.rpc("fn_fornecedor_pedido_ml_etiqueta_set", {
    p_fornecedor_id: params.fornecedorId,
    p_marketplace_numero: params.marketplaceNumero,
    p_etiqueta_pdf_base64: pdfBase64,
  });
  if (error) return { ok: false, motivo: error.message };
  return { ok: true, pdfBase64 };
}

/** Marca que a etiqueta foi efetivamente servida/impressa pro fornecedor — chamado pelas
 * rotas de etiqueta (individual e em lote) depois de devolver o PDF. Separado da busca em si
 * (ver fn_fornecedor_pedido_ml_etiqueta_marcar_impressa): é o que diferencia "Pra enviar"
 * (etiqueta pronta, ainda não pediu pra imprimir) de "Para retirar" (já imprimiu, falta só
 * postar) — reemitir continua liberado em ambas até o pedido virar "Enviado" de verdade. */
export async function marcarEtiquetaImpressaFornecedor(params: { fornecedorId: string; marketplaceNumero: string }): Promise<void> {
  const { error } = await supabaseAdmin.rpc("fn_fornecedor_pedido_ml_etiqueta_marcar_impressa", {
    p_fornecedor_id: params.fornecedorId,
    p_marketplace_numero: params.marketplaceNumero,
  });
  if (error) console.error("[fornecedorMercadoLivrePedidoIngest] marcar etiqueta impressa:", error.message);
}
