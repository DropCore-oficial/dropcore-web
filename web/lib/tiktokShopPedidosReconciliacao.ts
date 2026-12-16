/**
 * Rede de segurança pro webhook do TikTok Shop — espelho de
 * mercadoLivrePedidosReconciliacao.ts (webhook sozinho não é confiável: notificação pode
 * não chegar, API instável, deploy no meio, token renovando). Varre pedidos recentes
 * AWAITING_SHIPMENT de cada seller conectado e importa o que o webhook perdeu.
 * Mesma janela/ritmo do ML (24h, cron a cada 15 min) — ingestão é idempotente
 * (PEDIDO_DUPLICADO vira "duplicado"), rever o mesmo pedido é barato.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getValidTiktokShopAccessToken, ttsBuscarPedidosRecentes } from "@/lib/tiktokShopApiClient";
import { ingerirPedidoTiktokShopPorSeller } from "@/lib/tiktokShopPedidoIngest";

const JANELA_HORAS = 24;
const MAX_PEDIDOS_POR_SELLER = 50;

export type TiktokShopReconciliacaoSummary = {
  sellers_verificados: number;
  pedidos_encontrados: number;
  pedidos_novos: number;
  pedidos_ja_existentes: number;
  falhas: number;
};

export async function runTiktokShopPedidosReconciliacao(): Promise<TiktokShopReconciliacaoSummary> {
  const summary: TiktokShopReconciliacaoSummary = {
    sellers_verificados: 0,
    pedidos_encontrados: 0,
    pedidos_novos: 0,
    pedidos_ja_existentes: 0,
    falhas: 0,
  };

  const { data, error } = await supabaseAdmin.rpc("fn_seller_tiktokshop_integracoes_conectadas");
  if (error) {
    console.error("[tiktokShopPedidosReconciliacao] listar integrações:", error.message);
    return summary;
  }
  const integracoes = (data ?? []) as Array<{ seller_id: string }>;

  for (const integ of integracoes) {
    summary.sellers_verificados += 1;

    // Isolamento por seller — mesma lição do ML de 2026-10-24: uma exceção num seller não
    // pode abortar os seguintes da rodada.
    try {
      const ctx = await getValidTiktokShopAccessToken(integ.seller_id);
      if (!ctx) continue;

      const orderIds = await ttsBuscarPedidosRecentes(ctx, JANELA_HORAS, MAX_PEDIDOS_POR_SELLER);
      if (!orderIds) {
        summary.falhas += 1;
        continue;
      }
      summary.pedidos_encontrados += orderIds.length;

      for (const orderId of orderIds) {
        try {
          const resultado = await ingerirPedidoTiktokShopPorSeller({ sellerId: integ.seller_id, orderId });
          if (resultado.ok) {
            if (resultado.status === "duplicado") summary.pedidos_ja_existentes += 1;
            else if (
              resultado.status === "novo" ||
              resultado.status === "bloqueado" ||
              resultado.status === "pendente_estoque" ||
              resultado.status === "produto_nao_vinculado" ||
              resultado.status === "anuncio_sem_sku"
            ) {
              summary.pedidos_novos += 1;
            }
          } else {
            summary.falhas += 1;
            console.error(`[tiktokShopPedidosReconciliacao] pedido ${orderId} (seller ${integ.seller_id}):`, resultado.motivo);
          }
        } catch (e: unknown) {
          summary.falhas += 1;
          console.error(`[tiktokShopPedidosReconciliacao] pedido ${orderId} (seller ${integ.seller_id}) excecao:`, e);
        }
      }
    } catch (e: unknown) {
      summary.falhas += 1;
      console.error(`[tiktokShopPedidosReconciliacao] seller ${integ.seller_id} excecao:`, e);
    }
  }

  return summary;
}
