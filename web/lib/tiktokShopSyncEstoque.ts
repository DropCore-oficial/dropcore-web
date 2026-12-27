/**
 * Sync de estoque DropCore → TikTok Shop — espelho de sellerMercadoLivreSyncEstoque.ts,
 * com a MESMA trava anti-overselling do ML (aplicarEstoqueSegurancaMl, decisão do Sr
 * Stark de 2026-11-24: saldo real ≤5 vira 0 no canal externo, margem contra atraso de
 * sync e venda quase simultânea — vale pra todo canal externo, não só ML).
 *
 * Diferenças vs ML:
 * - update é por PRODUTO (lista de sku ids), e pede warehouse_id quando a loja tem mais
 *   de um — resolvemos o armazém de venda uma vez por rodada.
 * - o TikTok não confirma o valor final gravado na resposta do update (o ML confirma, e
 *   foi assim que pegamos clamp silencioso) — aqui a confirmação é uma LEITURA logo após
 *   a escrita (inventory/search), com UMA releitura após pausa antes de alarmar (leitura
 *   imediata pode vir defasada; só divergência que persiste vira falha + aviso admin).
 * - mapa/persistência via RPC (regra 9); falha e divergência alimentam ml_sync_falhas
 *   com canal "tiktok_shop" (mesmo trilho de retry/alerta admin do ML).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  getValidTiktokShopAccessToken,
  ttsAtualizarEstoque,
  ttsBuscarEstoqueProduto,
  ttsBuscarWarehouseVendaId,
  type TtsEstoqueLidoSku,
} from "@/lib/tiktokShopApiClient";
import { notifyAdminsMlSyncDivergencia } from "@/lib/notifyAdminsMlSyncProblema";
import { estoqueDisponivelParaVenda, aplicarEstoqueSegurancaMl } from "@/lib/skuGrupoEstoqueCalculo";
import { sincronizarSkuTiktokShop } from "@/lib/tiktokShopSkuSync";
import { registrarMlSyncFalha, resolverMlSyncFalha } from "@/lib/mlSyncFalhas";

const API_PAUSE_MS = 220;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type LinhaMapaSkuTts = { sku: string; tts_product_id: string; tts_sku_id: string };

async function buscarMapaSku(sellerId: string, codes: string[]): Promise<LinhaMapaSkuTts[]> {
  const { data } = await supabaseAdmin.rpc("fn_seller_tiktokshop_sku_map_por_skus", {
    p_seller_id: sellerId,
    p_skus: codes,
  });
  return (data ?? []) as LinhaMapaSkuTts[];
}

/** Agrupa o push por produto (o endpoint do TikTok atualiza 1 produto por chamada) —
 * exportada pura pra teste. Aplica a trava de segurança aqui, num lugar só. */
export function montarAtualizacoesPorProduto(
  mapRows: LinhaMapaSkuTts[],
  saldoPorSku: Map<string, number>
): Map<string, Array<{ skuId: string; quantidade: number }>> {
  const porProduto = new Map<string, Array<{ skuId: string; quantidade: number }>>();
  for (const row of mapRows) {
    const saldoReal = saldoPorSku.get(row.sku.toUpperCase());
    if (saldoReal == null) continue;
    const quantidade = aplicarEstoqueSegurancaMl(saldoReal);
    const lista = porProduto.get(row.tts_product_id) ?? [];
    lista.push({ skuId: row.tts_sku_id, quantidade });
    porProduto.set(row.tts_product_id, lista);
  }
  return porProduto;
}

export type DivergenciaEstoqueTts = { skuId: string; enviado: number; gravado: number };

/** Compara o que mandamos com o que a leitura de conferência diz que ficou gravado —
 * exportada pura pra teste. Com warehouse conhecido compara o valor DAQUELE armazém
 * (é nele que escrevemos); sem warehouse, o total. SKU que não veio na leitura fica de
 * fora (não dá pra afirmar divergência). */
export function compararEstoqueEnviadoComLido(
  atualizacoes: Array<{ skuId: string; quantidade: number }>,
  lidoPorSkuId: Map<string, TtsEstoqueLidoSku>,
  warehouseId: string | null
): DivergenciaEstoqueTts[] {
  const divergentes: DivergenciaEstoqueTts[] = [];
  for (const a of atualizacoes) {
    const lido = lidoPorSkuId.get(a.skuId);
    if (!lido) continue;
    const gravado =
      warehouseId && lido.porWarehouse.has(warehouseId) ? lido.porWarehouse.get(warehouseId)! : lido.total;
    if (gravado !== a.quantidade) divergentes.push({ skuId: a.skuId, enviado: a.quantidade, gravado });
  }
  return divergentes;
}

/** Pausa antes da releitura de confirmação — leitura imediata após escrita pode vir
 * defasada no TikTok; só alarma o que persistir depois dela. */
const RELEITURA_PAUSA_MS = 1500;

export type SyncTiktokShopEstoqueResult = {
  conectado: boolean;
  produtos_atualizados: number;
  falhas: Array<{ tts_product_id: string; erro: string }>;
};

const VAZIO: SyncTiktokShopEstoqueResult = { conectado: false, produtos_atualizados: 0, falhas: [] };

/** Empurra o saldo disponível pros produtos do TikTok vinculados a esses SKUs.
 * Silenciosamente não faz nada se o seller não tiver TikTok conectado ou nenhum SKU
 * mapeado — caso normal de seller que só vende por outro canal. */
export async function syncTiktokShopEstoqueSkusSeller(opts: {
  sellerId: string;
  orgId: string;
  fornecedorId: string;
  skuCodes: string[];
  /** Saldo já calculado por quem chama (evita reconsultar `skus`) — chave = SKU upper-case. */
  saldoOverrides?: Map<string, number>;
}): Promise<SyncTiktokShopEstoqueResult> {
  const codes = [...new Set(opts.skuCodes.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  if (codes.length === 0) return VAZIO;

  const ctx = await getValidTiktokShopAccessToken(opts.sellerId);
  if (!ctx) return VAZIO;

  let mapRows = await buscarMapaSku(opts.sellerId, codes);
  const codesMapeados = new Set(mapRows.map((r) => r.sku.toUpperCase()));
  const codesFaltando = codes.filter((c) => !codesMapeados.has(c));

  // SKU faltando no mapa → re-sincroniza SEMPRE (lição Felipão/DJU003031 de 2026-11-24:
  // esperar o mapa "parecer velho" mascarava SKU específico faltando pra sempre).
  if (codesFaltando.length > 0) {
    try {
      await sincronizarSkuTiktokShop(opts.sellerId);
      mapRows = await buscarMapaSku(opts.sellerId, codes);
    } catch (e: unknown) {
      console.error("[syncTiktokShopEstoqueSkusSeller] resync sku map", opts.sellerId, e);
    }
  }

  if (mapRows.length === 0) return { conectado: true, produtos_atualizados: 0, falhas: [] };

  const saldoPorSku = new Map(opts.saldoOverrides ?? []);
  const faltando = codes.filter((c) => !saldoPorSku.has(c));
  if (faltando.length > 0) {
    const { data: skuRows } = await supabaseAdmin
      .from("skus")
      .select("sku, estoque_atual, estoque_reservado")
      .eq("org_id", opts.orgId)
      .eq("fornecedor_id", opts.fornecedorId)
      .in("sku", faltando);
    for (const row of skuRows ?? []) {
      const sku = String((row as { sku?: string }).sku ?? "").toUpperCase();
      if (!sku) continue;
      saldoPorSku.set(
        sku,
        estoqueDisponivelParaVenda(
          (row as { estoque_atual?: unknown }).estoque_atual,
          (row as { estoque_reservado?: unknown }).estoque_reservado
        )
      );
    }
  }

  const porProduto = montarAtualizacoesPorProduto(mapRows, saldoPorSku);

  const warehouseId = await ttsBuscarWarehouseVendaId(ctx);

  // SKUs por produto — pro registro/resolução de falha por SKU (mesmo padrão do ML).
  const skusPorProduto = new Map<string, string[]>();
  const skuPorTtsSkuId = new Map<string, string>();
  for (const row of mapRows) {
    const lista = skusPorProduto.get(row.tts_product_id) ?? [];
    lista.push(row.sku);
    skusPorProduto.set(row.tts_product_id, lista);
    skuPorTtsSkuId.set(`${row.tts_product_id}:${row.tts_sku_id}`, row.sku);
  }

  const result: SyncTiktokShopEstoqueResult = { conectado: true, produtos_atualizados: 0, falhas: [] };
  const produtos = [...porProduto.entries()];
  for (let i = 0; i < produtos.length; i++) {
    const [productId, atualizacoes] = produtos[i]!;
    const r = await ttsAtualizarEstoque(productId, atualizacoes, warehouseId, ctx);
    const skusDoProduto = skusPorProduto.get(productId) ?? [];
    if (r.ok) {
      result.produtos_atualizados += 1;

      // Confirmação de escrita (decisão 2026-12-26): o update aceito (code 0) não garante
      // o valor gravado — lê de volta e compara, igual à confirmação que o ML dá na
      // resposta (e que já pegou clamp silencioso causando overselling real). Leitura
      // falhando NÃO alarma: sem leitura não dá pra afirmar divergência.
      let divergentes: DivergenciaEstoqueTts[] = [];
      const lido = await ttsBuscarEstoqueProduto(productId, ctx);
      if (lido) {
        divergentes = compararEstoqueEnviadoComLido(atualizacoes, lido, warehouseId);
        if (divergentes.length > 0) {
          await sleep(RELEITURA_PAUSA_MS);
          const relido = await ttsBuscarEstoqueProduto(productId, ctx);
          // Releitura falhou → mantém a 1ª leitura (entre alarmar à toa e deixar passar
          // overselling silencioso, alarma — é sino/e-mail de admin, não do seller).
          if (relido) divergentes = compararEstoqueEnviadoComLido(atualizacoes, relido, warehouseId);
        }
      }

      const skusDivergentes = new Set<string>();
      for (const d of divergentes) {
        const sku = skuPorTtsSkuId.get(`${productId}:${d.skuId}`) ?? d.skuId;
        skusDivergentes.add(sku);
        const erro = `TikTok Shop gravou ${d.gravado} no lugar de ${d.enviado} (update aceito mas leitura de conferência diferente)`;
        await registrarMlSyncFalha({
          orgId: opts.orgId,
          sellerId: opts.sellerId,
          fornecedorId: opts.fornecedorId,
          tipo: "estoque_push",
          sku,
          mlItemId: productId,
          erro,
          canal: "tiktok_shop",
        });
        const { data: sellerRow } = await supabaseAdmin.from("sellers").select("nome").eq("id", opts.sellerId).maybeSingle();
        await notifyAdminsMlSyncDivergencia({
          org_id: opts.orgId,
          seller_id: opts.sellerId,
          seller_nome: sellerRow?.nome ?? null,
          fornecedor_id: opts.fornecedorId,
          sku,
          ml_item_id: productId,
          enviado: d.enviado,
          confirmado: d.gravado,
          canal: "tiktok_shop",
        });
      }
      if (divergentes.length > 0) {
        result.falhas.push({
          tts_product_id: productId,
          erro: `Divergência de estoque confirmada em ${divergentes.length} SKU(s).`,
        });
      }

      for (const sku of skusDoProduto) {
        if (skusDivergentes.has(sku)) continue;
        await resolverMlSyncFalha({ sellerId: opts.sellerId, tipo: "estoque_push", sku, canal: "tiktok_shop" });
      }
    } else {
      result.falhas.push({ tts_product_id: productId, erro: r.erro });
      // Produto excluído/não encontrado no TikTok — remove do mapa e para de tentar
      // (lição Felipão/MLB8008986354 de 2026-11-26). Heurística pelo texto do erro até
      // validarmos os codes reais na Ferramenta de teste de API.
      if (/not\s*found|does\s*not\s*exist|deleted|invalid\s*product/i.test(r.erro)) {
        await supabaseAdmin.rpc("fn_seller_tiktokshop_sku_map_delete_product", {
          p_seller_id: opts.sellerId,
          p_product_id: productId,
        });
        for (const sku of skusDoProduto) {
          await resolverMlSyncFalha({ sellerId: opts.sellerId, tipo: "estoque_push", sku, canal: "tiktok_shop" });
        }
      } else {
        // Mesmo trilho de log/retry/alerta do ML, separado por canal (Fase 6).
        await registrarMlSyncFalha({
          orgId: opts.orgId,
          sellerId: opts.sellerId,
          fornecedorId: opts.fornecedorId,
          tipo: "estoque_push",
          sku: skusDoProduto[0] ?? null,
          mlItemId: productId,
          erro: r.erro,
          canal: "tiktok_shop",
        });
      }
    }
    if (i + 1 < produtos.length) await sleep(API_PAUSE_MS);
  }

  return result;
}
