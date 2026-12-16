/**
 * Promoção automática de pedido do TikTok Shop — espelho do checker do ML
 * (pedidosEnviadoAutoPostadoRetry + mercadoLivreShipmentIngest): quando o TikTok diz que
 * o pacote foi coletado (IN_TRANSIT) o pedido avança enviado → aguardando_repasse
 * (dispara o ciclo de repasse), e quando diz entregue (DELIVERED/COMPLETED) avança →
 * entregue. Reusa o MESMO núcleo compartilhado (pedidoPostadoPromote) dos 3 caminhos do
 * ML — claim atômico, trava BLOQUEADO→AGUARDANDO_REPASSE, evento.
 *
 * Nunca decide pelo payload do webhook — rebusca o status real na API com o token do
 * seller (mesma regra de todos os trilhos). Chamado pelo webhook (tempo real) e pela
 * reconciliação de 15 min (rede de segurança).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getValidTiktokShopAccessToken, ttsBuscarPedidoDetalhe } from "@/lib/tiktokShopApiClient";
import {
  promoverPedidoParaPostado,
  promoverPedidoParaEntregue,
  repararExtratoBloqueado,
} from "@/lib/pedidoPostadoPromote";

/** Pacote saiu da mão do fornecedor (coletado/em trânsito) ou além. */
const STATUS_POSTADO = new Set(["IN_TRANSIT", "DELIVERED", "COMPLETED"]);
const STATUS_ENTREGUE = new Set(["DELIVERED", "COMPLETED"]);

export type ProcessarStatusTiktokResultado =
  | { ok: true; status: "promovido_postado" | "promovido_entregue" | "sem_mudanca" | "pedido_nao_encontrado" }
  | { ok: false; motivo: string };

export async function processarStatusPedidoTiktok(params: {
  sellerId: string;
  orderId: string;
}): Promise<ProcessarStatusTiktokResultado> {
  const { data: pedido } = await supabaseAdmin
    .from("pedidos")
    .select("id, org_id, status, ledger_id")
    .eq("seller_id", params.sellerId)
    .eq("marketplace_numero", params.orderId)
    .eq("canal_venda", "tiktok_shop")
    .in("status", ["enviado", "aguardando_repasse"])
    .eq("e_teste", false)
    .maybeSingle();
  if (!pedido) return { ok: true, status: "pedido_nao_encontrado" };

  const ctx = await getValidTiktokShopAccessToken(params.sellerId);
  if (!ctx) return { ok: false, motivo: "Sem token válido do TikTok Shop." };

  const detalhe = await ttsBuscarPedidoDetalhe(params.orderId, ctx);
  if (!detalhe.ok) return { ok: false, motivo: detalhe.erro };
  const statusReal = detalhe.order?.status ?? "";

  let statusAtual = pedido.status as string;
  let promoveuPostado = false;
  let promoveuEntregue = false;

  if (STATUS_POSTADO.has(statusReal) && statusAtual === "enviado") {
    const promote = await promoverPedidoParaPostado({
      org_id: pedido.org_id,
      pedido_id: pedido.id,
      ledger_id: pedido.ledger_id,
      evento: {
        tipo: "pedido_postado_via_tts_status",
        origem: "sistema",
        actor_tipo: "sistema",
        descricao: "Postagem confirmada automaticamente pelo TikTok Shop (status do pedido).",
        metadata: { tts_order_status: statusReal },
      },
    });
    if (promote.ok) {
      statusAtual = "aguardando_repasse";
      promoveuPostado = true;
    }
  }

  if (statusAtual === "aguardando_repasse") {
    // Mesmo reparo best-effort do checker do ML: ledger que ficou BLOQUEADO numa promoção
    // antiga é sincronizado aqui (nunca derruba o fluxo principal).
    try {
      await repararExtratoBloqueado({ org_id: pedido.org_id, pedido_id: pedido.id, ledger_id: pedido.ledger_id });
    } catch (e: unknown) {
      console.error("[processarStatusPedidoTiktok] repararExtratoBloqueado:", pedido.id, e);
    }
  }

  if (STATUS_ENTREGUE.has(statusReal) && statusAtual === "aguardando_repasse") {
    const promote = await promoverPedidoParaEntregue({
      org_id: pedido.org_id,
      pedido_id: pedido.id,
      evento: {
        tipo: "pedido_entregue_via_tts_status",
        origem: "sistema",
        actor_tipo: "sistema",
        descricao: "Entrega confirmada automaticamente pelo TikTok Shop (status do pedido).",
        metadata: { tts_order_status: statusReal },
      },
    });
    if (promote.ok) promoveuEntregue = true;
  }

  if (promoveuEntregue) return { ok: true, status: "promovido_entregue" };
  if (promoveuPostado) return { ok: true, status: "promovido_postado" };
  return { ok: true, status: "sem_mudanca" };
}
