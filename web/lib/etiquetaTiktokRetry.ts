/**
 * Retry dedicado da etiqueta real de envio do TikTok Shop — espelho de etiquetaMlRetry.ts,
 * mesma régua (teto ~20 dias, alerta 1x por pedido, aviso de esgotamento) e MESMAS colunas
 * de `pedidos` (etiqueta_pdf_base64, etiqueta_tentativas, etiqueta_ml_ultimo_erro — nome
 * histórico, guarda o erro do canal da linha; a tela do fornecedor baixa a etiqueta sem
 * saber o canal). Roda no mesmo cron do ML (etiqueta-ml-retry, 15 min).
 *
 * Sem o backoff de "envio programado" do ML — o TikTok não tem buffer de transportadora
 * com data prometida; etiqueta ainda não liberada volta como erro normal e tenta de novo.
 * Se aparecer um padrão de erro recorrente equivalente, aplicar o mesmo backoff (lição
 * Noblesse 14/12 vale pra qualquer canal).
 */
import { mapWithConcurrency } from "@/lib/mapWithConcurrency";
import {
  getValidTiktokShopAccessToken,
  ttsBuscarEtiquetaPdf,
  ttsBuscarPedidoDetalhe,
} from "@/lib/tiktokShopApiClient";
import { reconciliarCancelamentoPedidoTiktok } from "@/lib/cancelamentoTiktokReconciliacao";
import { notifyAdminsEtiquetaMlFalha } from "@/lib/notifyAdminsEtiquetaMlFalha";
import { notifyAdminsEtiquetaMlEsgotada } from "@/lib/notifyAdminsEtiquetaMlEsgotada";
import { notifySellerPedidoAtencao } from "@/lib/notifySellerPedidoAtencao";
import { calcularPrazoDespachoPedido } from "@/lib/pedidoSlaDespacho";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

const RETRY_CONCURRENCY = 2;
const MAX_PEDIDOS_PER_RUN = 100;
const MAX_TENTATIVAS_ANTES_ALERTA = 20;
const HORAS_ANTES_ALERTA = 24;
const MIN_TENTATIVAS_PARA_ALERTA_POR_IDADE = 3;
/** Mesmo teto do ML (~20 dias a cada 15 min) — ver histórico em etiquetaMlRetry.ts. */
const MAX_TENTATIVAS_AUTO_RETRY = 1920;

const CANAL_LABEL = "TikTok Shop";

export type EtiquetaTiktokRetrySummary = {
  avaliados: number;
  obtidas: number;
  pendentes: number;
  alertas_enviados: number;
  esgotados: number;
  falhas: number;
  cancelados_tts: number;
};

type PedidoPendenteEtiquetaTts = {
  id: string;
  org_id: string;
  seller_id: string;
  referencia_externa: string | null;
  marketplace_numero: string | null;
  criado_em: string;
  etiqueta_tentativas: number | null;
  etiqueta_alerta_enviado_em: string | null;
};

export async function runEtiquetaTiktokRetry(): Promise<EtiquetaTiktokRetrySummary> {
  const { data: rows, error } = await supabaseAdmin
    .from("pedidos")
    .select(
      "id, org_id, seller_id, referencia_externa, marketplace_numero, criado_em, etiqueta_tentativas, etiqueta_alerta_enviado_em"
    )
    .eq("status", "enviado")
    .eq("canal_venda", "tiktok_shop")
    .eq("e_teste", false)
    .is("etiqueta_pdf_url", null)
    .is("etiqueta_pdf_base64", null)
    .like("referencia_externa", "tts:%")
    .lt("etiqueta_tentativas", MAX_TENTATIVAS_AUTO_RETRY)
    .order("criado_em", { ascending: true })
    .limit(MAX_PEDIDOS_PER_RUN)
    .returns<PedidoPendenteEtiquetaTts[]>();

  if (error) {
    console.error("[etiquetaTiktokRetry] listar:", error.message);
    return { avaliados: 0, obtidas: 0, pendentes: 0, alertas_enviados: 0, esgotados: 0, falhas: 0, cancelados_tts: 0 };
  }

  const pedidos = (rows ?? []).filter((p): p is PedidoPendenteEtiquetaTts & { marketplace_numero: string } =>
    Boolean(p.marketplace_numero)
  );
  let obtidas = 0;
  let pendentes = 0;
  let alertasEnviados = 0;
  let esgotados = 0;
  let falhas = 0;
  let canceladosTts = 0;

  const tokensPorSeller = new Map<string, Awaited<ReturnType<typeof getValidTiktokShopAccessToken>>>();

  await mapWithConcurrency(pedidos, RETRY_CONCURRENCY, async (pedido) => {
    let ctx = tokensPorSeller.get(pedido.seller_id);
    if (ctx === undefined) {
      ctx = await getValidTiktokShopAccessToken(pedido.seller_id);
      tokensPorSeller.set(pedido.seller_id, ctx);
    }
    if (!ctx) {
      falhas += 1;
      return;
    }

    const { pdfBase64, erro: erroEtiqueta } = await ttsBuscarEtiquetaPdf(pedido.marketplace_numero, ctx);

    if (pdfBase64) {
      const liberadaEm = new Date();
      // SLA de despacho do TikTok conta da ETIQUETA DISPONÍVEL (2 dias úteis, ver
      // pedidoSlaDespacho.ts) — só dá pra calcular agora que ela baixou. Corrigido
      // 2026-12-17: o bloco antigo calculava ANTES de ter etiqueta (etiquetaImpressaEm
      // null), o que sempre devolve null pro TikTok — código morto, nenhum pedido
      // ganhava prazo. Best-effort: prazo null nunca segura a etiqueta.
      let slaPrazoDespacho: string | null = null;
      try {
        const prazo = await calcularPrazoDespachoPedido({
          canalVenda: "tiktok_shop",
          etiquetaImpressaEm: liberadaEm.toISOString(),
          sellerId: pedido.seller_id,
          marketplaceNumero: pedido.marketplace_numero,
        });
        slaPrazoDespacho = prazo ? prazo.toISOString() : null;
      } catch (e: unknown) {
        console.error("[etiquetaTiktokRetry] sla_prazo_despacho:", pedido.id, e);
      }

      const { error: updateErr } = await supabaseAdmin
        .from("pedidos")
        .update({
          etiqueta_pdf_base64: pdfBase64,
          etiqueta_liberada_em: liberadaEm.toISOString(),
          atualizado_em: liberadaEm.toISOString(),
          ...(slaPrazoDespacho ? { sla_prazo_despacho: slaPrazoDespacho } : {}),
        })
        .eq("id", pedido.id)
        .eq("org_id", pedido.org_id);
      if (updateErr) {
        console.error("[etiquetaTiktokRetry] update:", pedido.id, updateErr.message);
        falhas += 1;
        return;
      }
      obtidas += 1;
      return;
    }

    // Rede de segurança (mesma lição ML 2026-10-09): pedido pode ter sido cancelado no
    // TikTok sem o webhook chegar — confere e estorna antes de só contar tentativa.
    const detalhe = await ttsBuscarPedidoDetalhe(pedido.marketplace_numero, ctx);
    if (detalhe.ok && detalhe.order?.status === "CANCELLED") {
      const { cancelado } = await reconciliarCancelamentoPedidoTiktok(pedido.seller_id, pedido.marketplace_numero);
      if (cancelado) {
        canceladosTts += 1;
        return;
      }
    }

    pendentes += 1;
    const novasTentativas = (pedido.etiqueta_tentativas ?? 0) + 1;
    const criadoHaMuito = Date.now() - new Date(pedido.criado_em).getTime() > HORAS_ANTES_ALERTA * 3_600_000;
    const jaAlertou = Boolean(pedido.etiqueta_alerta_enviado_em);
    const deveAlertar =
      !jaAlertou &&
      (novasTentativas >= MAX_TENTATIVAS_ANTES_ALERTA ||
        (criadoHaMuito && novasTentativas >= MIN_TENTATIVAS_PARA_ALERTA_POR_IDADE));
    const agora = new Date().toISOString();

    const { error: updateErr } = await supabaseAdmin
      .from("pedidos")
      .update({
        etiqueta_tentativas: novasTentativas,
        etiqueta_ultima_tentativa_em: agora,
        etiqueta_ml_ultimo_erro: erroEtiqueta,
        ...(deveAlertar ? { etiqueta_alerta_enviado_em: agora } : {}),
      })
      .eq("id", pedido.id);
    if (updateErr) {
      console.error("[etiquetaTiktokRetry] update tentativas:", pedido.id, updateErr.message);
    }

    const esgotouAgora = novasTentativas >= MAX_TENTATIVAS_AUTO_RETRY;
    if (esgotouAgora) {
      await notifyAdminsEtiquetaMlEsgotada({
        org_id: pedido.org_id,
        pedido_id: pedido.id,
        marketplace_numero: pedido.marketplace_numero,
        erro_ml: erroEtiqueta,
        canal_label: CANAL_LABEL,
      });
      esgotados += 1;
    } else if (deveAlertar) {
      await notifyAdminsEtiquetaMlFalha({
        org_id: pedido.org_id,
        pedido_id: pedido.id,
        erro_ml: erroEtiqueta,
        canal_label: CANAL_LABEL,
      });
      await notifySellerPedidoAtencao({
        org_id: pedido.org_id,
        seller_id: pedido.seller_id,
        pedido_id: pedido.id,
        tipo: "etiqueta_pendente_manual",
        motivo: `A etiqueta real de envio (TikTok Shop) não foi encontrada automaticamente depois de ${novasTentativas} tentativas. Confira o pedido no TikTok Shop e em Pedidos.`,
      });
      alertasEnviados += 1;
    }
  });

  return {
    avaliados: pedidos.length,
    obtidas,
    pendentes,
    alertas_enviados: alertasEnviados,
    esgotados,
    falhas,
    cancelados_tts: canceladosTts,
  };
}
