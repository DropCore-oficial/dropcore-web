/**
 * Reconciliação de cancelamento no TikTok Shop — espelho de cancelamentoMlReconciliacao.ts
 * (lição de 2026-10-09: pedido cancelado no marketplace sem o DropCore saber deixa o
 * financial_ledger BLOQUEADO pra sempre). Chamado pelo webhook quando chega
 * order_status CANCELLED. Nunca decide pelo payload — sempre rebusca o status real na API
 * com o token do seller antes de cancelar/estornar.
 */
import { getValidTiktokShopAccessToken, ttsBuscarPedidoDetalhe } from "@/lib/tiktokShopApiClient";
import { cancelarPedidoEEstornar } from "@/lib/pedidoCancelarEstorno";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

type PedidoParaConferir = {
  id: string;
  org_id: string;
};

async function buscarPedidoTiktokPendente(
  sellerId: string,
  marketplaceNumero: string
): Promise<PedidoParaConferir | null> {
  const { data } = await supabaseAdmin
    .from("pedidos")
    .select("id, org_id")
    .eq("seller_id", sellerId)
    .eq("marketplace_numero", marketplaceNumero)
    .eq("canal_venda", "tiktok_shop")
    .eq("status", "enviado")
    .eq("e_teste", false)
    .maybeSingle();
  return data ?? null;
}

/**
 * Confirma no TikTok que o pedido foi cancelado e, se sim, cancela no DropCore e estorna
 * o saldo bloqueado do seller. Idempotente — a RPC de estorno confere o status antes de agir.
 */
export async function reconciliarCancelamentoPedidoTiktok(
  sellerId: string,
  marketplaceNumero: string
): Promise<{ cancelado: boolean }> {
  try {
    const pedido = await buscarPedidoTiktokPendente(sellerId, marketplaceNumero);
    if (!pedido) return { cancelado: false };

    const ctx = await getValidTiktokShopAccessToken(sellerId);
    if (!ctx) return { cancelado: false };

    const res = await ttsBuscarPedidoDetalhe(marketplaceNumero, ctx);
    if (!res.ok || res.order?.status !== "CANCELLED") return { cancelado: false };

    const resultado = await cancelarPedidoEEstornar({
      pedido_id: pedido.id,
      org_id: pedido.org_id,
      canal_label: "TikTok Shop",
      motivo_tecnico: "tts_sem_sync",
      motivo_seller: "O TikTok Shop cancelou este pedido — o saldo bloqueado foi devolvido.",
    });

    return { cancelado: resultado.cancelado };
  } catch (e) {
    console.error("[cancelamentoTiktokReconciliacao] erro:", e);
    return { cancelado: false };
  }
}
