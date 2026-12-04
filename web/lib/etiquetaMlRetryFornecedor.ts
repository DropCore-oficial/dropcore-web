import { mapWithConcurrency } from "@/lib/mapWithConcurrency";
import { buscarEGravarEtiquetaFornecedor } from "@/lib/fornecedorMercadoLivrePedidoIngest";
import { notifyAdminsEtiquetaMlEsgotada } from "@/lib/notifyAdminsEtiquetaMlEsgotada";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

const RETRY_CONCURRENCY = 2;
const MAX_PEDIDOS_PER_RUN = 100;
/** Mesmo teto de lib/etiquetaMlRetry.ts (~20 dias, 15 em 15min) — é o mesmo buffer do
 * Mercado Envios por trás dos dois, não tem motivo pra ser diferente (achado 2026-12-04,
 * Sr Stark). Diferente do fluxo de seller, aqui não tem lembrete recorrente de 6h — feature
 * "Meus Pedidos" ainda não tem essa infra e é baixo volume (fase de ajuda, sem cobrança) —
 * só avisa o admin 1x quando o teto bate. */
const MAX_TENTATIVAS_AUTO_RETRY = 1920;

export type EtiquetaMlRetryFornecedorSummary = {
  avaliados: number;
  obtidas: number;
  pendentes: number;
  esgotados: number;
  falhas: number;
};

type Candidato = {
  id: string;
  org_id: string;
  fornecedor_id: string;
  fornecedor_nome: string | null;
  marketplace_numero: string;
  criado_em_ml: string | null;
  etiqueta_tentativas: number;
};

/**
 * Retry dedicado pra "Meus Pedidos" (fornecedor_pedidos_ml) — espelha
 * lib/etiquetaMlRetry.ts, mas pro fluxo de venda direta do fornecedor na própria conta ML.
 * Sem isso, pedido travado em buffer do ML só é rechecado quando o fornecedor abre a tela e
 * clica "Atualizar" (achado ao vivo: pedido real 6 dias parado sem nenhuma tentativa nova).
 */
export async function runEtiquetaMlRetryFornecedor(): Promise<EtiquetaMlRetryFornecedorSummary> {
  const { data: rows, error } = await supabaseAdmin.rpc("fn_fornecedor_pedido_ml_retry_candidatos", {
    p_limit: MAX_PEDIDOS_PER_RUN,
  });
  if (error) {
    console.error("[etiquetaMlRetryFornecedor] listar:", error.message);
    return { avaliados: 0, obtidas: 0, pendentes: 0, esgotados: 0, falhas: 0 };
  }

  const candidatos = (rows ?? []) as Candidato[];
  let obtidas = 0;
  let pendentes = 0;
  let esgotados = 0;
  let falhas = 0;

  await mapWithConcurrency(candidatos, RETRY_CONCURRENCY, async (c) => {
    try {
      const resultado = await buscarEGravarEtiquetaFornecedor({
        fornecedorId: c.fornecedor_id,
        marketplaceNumero: c.marketplace_numero,
      });
      if (resultado.ok) {
        obtidas += 1;
        return;
      }

      pendentes += 1;
      const novasTentativas = c.etiqueta_tentativas + 1;
      if (novasTentativas >= MAX_TENTATIVAS_AUTO_RETRY) {
        await notifyAdminsEtiquetaMlEsgotada({
          org_id: c.org_id,
          pedido_id: c.id,
          marketplace_numero: c.marketplace_numero,
          fornecedor_nome: c.fornecedor_nome,
          erro_ml: resultado.motivo,
        });
        esgotados += 1;
      }
    } catch (e: unknown) {
      falhas += 1;
      console.error("[etiquetaMlRetryFornecedor] falha:", c.id, e);
    }
  });

  return { avaliados: candidatos.length, obtidas, pendentes, esgotados, falhas };
}
