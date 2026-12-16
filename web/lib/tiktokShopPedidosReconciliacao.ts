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
import { processarStatusPedidoTiktok } from "@/lib/tiktokShopPostadoSync";
import { processarDesfechosDevolucaoTiktok } from "@/lib/tiktokShopDevolucaoDeteccao";
import { registrarMlSyncFalha } from "@/lib/mlSyncFalhas";

const JANELA_HORAS = 24;
const MAX_PEDIDOS_POR_SELLER = 50;

export type TiktokShopReconciliacaoSummary = {
  sellers_verificados: number;
  pedidos_encontrados: number;
  pedidos_novos: number;
  pedidos_ja_existentes: number;
  falhas: number;
  /** Rede de segurança do auto-postado (Fase 6) — pedidos promovidos sem o webhook. */
  promovidos_postado: number;
  promovidos_entregue: number;
};

export async function runTiktokShopPedidosReconciliacao(): Promise<TiktokShopReconciliacaoSummary> {
  const summary: TiktokShopReconciliacaoSummary = {
    sellers_verificados: 0,
    pedidos_encontrados: 0,
    pedidos_novos: 0,
    pedidos_ja_existentes: 0,
    falhas: 0,
    promovidos_postado: 0,
    promovidos_entregue: 0,
  };

  const { data, error } = await supabaseAdmin.rpc("fn_seller_tiktokshop_integracoes_conectadas");
  if (error) {
    console.error("[tiktokShopPedidosReconciliacao] listar integrações:", error.message);
    return summary;
  }
  const integracoes = (data ?? []) as Array<{ seller_id: string; org_id: string }>;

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
            // Mesmo trilho de log/retry do ML, separado por canal (Fase 6).
            await registrarMlSyncFalha({
              orgId: integ.org_id,
              sellerId: integ.seller_id,
              fornecedorId: null,
              tipo: "pedido_ingest",
              referenciaExterna: orderId,
              erro: resultado.motivo,
              canal: "tiktok_shop",
            });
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

  // Rede de segurança do auto-postado (Fase 6, espelho do pedidosEnviadoAutoPostadoRetry
  // do ML): pedidos TikTok parados em enviado/aguardando_repasse são conferidos contra o
  // status real da API — webhook de IN_TRANSIT/DELIVERED perdido não deixa pedido (nem
  // repasse) travado. 30 min de idade mínima: recém-importado não teve tempo de mudar.
  try {
    const corteIdade = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { data: pendentes } = await supabaseAdmin
      .from("pedidos")
      .select("seller_id, marketplace_numero")
      .in("status", ["enviado", "aguardando_repasse"])
      .eq("canal_venda", "tiktok_shop")
      .eq("e_teste", false)
      .like("referencia_externa", "tts:%")
      .lt("criado_em", corteIdade)
      .order("criado_em", { ascending: true })
      .limit(100);
    for (const p of pendentes ?? []) {
      if (!p.marketplace_numero) continue;
      try {
        const r = await processarStatusPedidoTiktok({ sellerId: p.seller_id, orderId: p.marketplace_numero });
        if (r.ok && r.status === "promovido_postado") summary.promovidos_postado += 1;
        else if (r.ok && r.status === "promovido_entregue") summary.promovidos_entregue += 1;
      } catch (e: unknown) {
        console.error("[tiktokShopPedidosReconciliacao] auto-postado:", p.marketplace_numero, e);
      }
    }
  } catch (e: unknown) {
    console.error("[tiktokShopPedidosReconciliacao] varredura auto-postado:", e);
  }

  // Desfechos de devolução (Fase 7): peça chegou carimba a entrega (72h do fornecedor),
  // devolução negada libera a venda mantida — rede de segurança do webhook tipo 2.
  try {
    await processarDesfechosDevolucaoTiktok();
  } catch (e: unknown) {
    console.error("[tiktokShopPedidosReconciliacao] desfechos devolucao:", e);
  }

  return summary;
}
