/**
 * POST /api/webhooks/tiktokshop — notificações em tempo real do TikTok Shop (configurar
 * em "Gerenciar webhook" no Partner Center do app DropCore depois do deploy). Espelho do
 * webhook do ML: responde 200 rápido e trabalha em `after()`; NUNCA confia no payload pra
 * decidir o que mudou — só usa shop_id pra achar o seller e order_id pra rebuscar o
 * pedido na API com o token dele.
 *
 * Diferença de segurança vs ML: o TikTok ASSINA cada webhook (header Authorization =
 * HMAC-SHA256 de app_key+corpo com o app_secret) — payload com assinatura inválida é
 * descartado de cara, coisa que o ML não oferece.
 *
 * type 1 = mudança de status de pedido. Status pago/pronto → ingere; CANCELLED →
 * reconcilia cancelamento (estorna saldo bloqueado se o pedido já existia aqui).
 * type 5 = mudança de status de produto — alerta de anúncio derrubado pela plataforma.
 */
import { NextResponse, after } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { tiktokShopWebhookSignatureValida } from "@/lib/tiktokShopApiClient";
import { getTiktokShopAppCredentials } from "@/lib/tiktokShopOAuth";
import { ingerirPedidoTiktokShopPorSeller } from "@/lib/tiktokShopPedidoIngest";
import { reconciliarCancelamentoPedidoTiktok } from "@/lib/cancelamentoTiktokReconciliacao";
import { processarStatusPedidoTiktok } from "@/lib/tiktokShopPostadoSync";
import { detectarDevolucaoTiktokPorPedido } from "@/lib/tiktokShopDevolucaoDeteccao";
import { processarStatusProdutoTiktok } from "@/lib/tiktokShopProdutoStatusAlerta";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const TYPE_ORDER_STATUS_CHANGE = 1;
/** Atualização de status de reversão (devolução/reembolso) — tópico 2 do Partner Center. */
const TYPE_REVERSAL_UPDATE = 2;
/** Mudança de status de produto (PRODUCT_STATUS_CHANGE) — tópico 5 do Partner Center. */
const TYPE_PRODUCT_STATUS_CHANGE = 5;

const STATUS_QUE_INGEREM = new Set(["AWAITING_SHIPMENT", "PARTIALLY_SHIPPING", "AWAITING_COLLECTION"]);

/** Pacote coletado/entregue — promove o pedido (enviado → aguardando_repasse → entregue)
 * pelo MESMO núcleo do ML (Fase 6, ver tiktokShopPostadoSync.ts). */
const STATUS_QUE_PROMOVEM = new Set(["IN_TRANSIT", "DELIVERED", "COMPLETED"]);

async function processarPorShopId(shopId: string, orderId: string, orderStatus: string): Promise<void> {
  try {
    const { data } = await supabaseAdmin.rpc("fn_seller_tiktokshop_integracao_por_shop_id", {
      p_shop_id: shopId,
    });
    const row = (Array.isArray(data) ? data[0] : data) as { seller_id?: string } | null;
    if (!row?.seller_id) return;

    if (orderStatus === "CANCELLED") {
      await reconciliarCancelamentoPedidoTiktok(row.seller_id, orderId);
      return;
    }
    // O ingest rebusca o pedido e confere o status real — o status do payload é só o
    // filtro barato pra não gastar chamada com UNPAID/ON_HOLD etc.
    if (STATUS_QUE_INGEREM.has(orderStatus)) {
      await ingerirPedidoTiktokShopPorSeller({ sellerId: row.seller_id, orderId });
      return;
    }
    if (STATUS_QUE_PROMOVEM.has(orderStatus)) {
      await processarStatusPedidoTiktok({ sellerId: row.seller_id, orderId });
    }
  } catch (e) {
    console.error("[webhook tiktokshop] erro ao processar:", e);
  }
}

export async function POST(req: Request) {
  // Corpo CRU antes de qualquer parse — a assinatura é sobre o texto exato.
  const rawBody = await req.text().catch(() => "");

  let appKey = "";
  let appSecret = "";
  try {
    ({ appKey, appSecret } = getTiktokShopAppCredentials());
  } catch {
    // Sem credenciais configuradas não dá pra validar nada — 200 sem processar (500
    // faria o TikTok desativar o webhook por falhas repetidas).
    return NextResponse.json({ received: true });
  }

  if (!tiktokShopWebhookSignatureValida(appKey, appSecret, rawBody, req.headers.get("authorization"))) {
    // Assinatura inválida = não veio do TikTok (ou secret rotacionado) — descarta.
    return NextResponse.json({ error: "Assinatura inválida." }, { status: 401 });
  }

  let body: {
    type?: number;
    shop_id?: string;
    data?: { order_id?: string; order_status?: string; product_id?: string };
  } = {};
  try {
    body = JSON.parse(rawBody) as typeof body;
  } catch {
    return NextResponse.json({ received: true });
  }

  const shopId = String(body.shop_id ?? "").trim();
  const orderId = String(body.data?.order_id ?? "").trim();
  const orderStatus = String(body.data?.order_status ?? "").trim();

  if (body.type === TYPE_ORDER_STATUS_CHANGE && shopId && orderId) {
    after(() => processarPorShopId(shopId, orderId, orderStatus));
  }

  // Devolução/reembolso (Fase 7): detecta e trava o dinheiro em tempo real — o payload
  // só aponta o pedido; o detalhe real vem da API de returns com o token do seller.
  if (body.type === TYPE_REVERSAL_UPDATE && shopId && orderId) {
    after(async () => {
      try {
        const { data } = await supabaseAdmin.rpc("fn_seller_tiktokshop_integracao_por_shop_id", {
          p_shop_id: shopId,
        });
        const row = (Array.isArray(data) ? data[0] : data) as { seller_id?: string; org_id?: string } | null;
        if (!row?.seller_id || !row.org_id) return;
        await detectarDevolucaoTiktokPorPedido({ sellerId: row.seller_id, orgId: row.org_id, orderId });
      } catch (e) {
        console.error("[webhook tiktokshop] devolucao:", e);
      }
    });
  }

  // Anúncio derrubado pela plataforma: o payload só aponta o produto; o status real vem
  // da API com o token do seller (seller desativando o próprio anúncio não alerta).
  const productId = String(body.data?.product_id ?? "").trim();
  if (body.type === TYPE_PRODUCT_STATUS_CHANGE && shopId && productId) {
    after(async () => {
      try {
        const { data } = await supabaseAdmin.rpc("fn_seller_tiktokshop_integracao_por_shop_id", {
          p_shop_id: shopId,
        });
        const row = (Array.isArray(data) ? data[0] : data) as { seller_id?: string; org_id?: string } | null;
        if (!row?.seller_id || !row.org_id) return;
        await processarStatusProdutoTiktok({ sellerId: row.seller_id, orgId: row.org_id, productId });
      } catch (e) {
        console.error("[webhook tiktokshop] status produto:", e);
      }
    });
  }

  return NextResponse.json({ received: true });
}
