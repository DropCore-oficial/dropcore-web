/**
 * Sync do vínculo SKU (DropCore) ↔ produto/SKU do TikTok Shop — espelho de
 * mercadoLivreSkuSync.ts: popula seller_tiktokshop_sku_map lendo o `seller_sku` de cada
 * SKU dos produtos do catálogo (ativos + desativados pelo seller). Só leitura de API +
 * upsert via RPC (regra 9) — zero IA, zero custo de token.
 *
 * Inclui a limpeza de produto morto da lição do ML de 2026-11-24 (produto
 * republicado/excluído saía do catálogo mas nunca do mapa, e o push de estoque tentava
 * escrever nele pra sempre) — tudo que não aparece na varredura completa é removido.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  getValidTiktokShopAccessToken,
  ttsBuscarTodosProdutos,
  type TiktokShopProduto,
} from "@/lib/tiktokShopApiClient";

export type ProdutoTtsSemSku = { tts_product_id: string; titulo: string };

export type SincronizarSkuTiktokResultado = {
  conectado: boolean;
  produtos_escaneados: number;
  skus_encontrados: number;
  produtos_sem_sku: ProdutoTtsSemSku[];
};

export type LinhaSkuMapTts = { sku: string; tts_product_id: string; tts_sku_id: string };

/** Extrai os vínculos de um produto — exportada pura pra teste. SKU do TikTok sem
 * seller_sku preenchido não vira vínculo (é o caso "produto sem SKU" que trava venda). */
export function extrairSkusDoProdutoTts(produto: TiktokShopProduto): LinhaSkuMapTts[] {
  const linhas: LinhaSkuMapTts[] = [];
  for (const s of produto.skus ?? []) {
    const sku = s.seller_sku?.trim();
    if (!sku || !s.id) continue;
    linhas.push({ sku, tts_product_id: produto.id, tts_sku_id: s.id });
  }
  return linhas;
}

export async function sincronizarSkuTiktokShop(sellerId: string): Promise<SincronizarSkuTiktokResultado> {
  const ctx = await getValidTiktokShopAccessToken(sellerId);
  if (!ctx) return { conectado: false, produtos_escaneados: 0, skus_encontrados: 0, produtos_sem_sku: [] };

  const produtos = await ttsBuscarTodosProdutos(ctx);
  if (produtos === null) {
    // Falha de API na varredura — não mexe no mapa (limpar com varredura incompleta
    // apagaria vínculo vivo).
    return { conectado: true, produtos_escaneados: 0, skus_encontrados: 0, produtos_sem_sku: [] };
  }

  const linhas: LinhaSkuMapTts[] = [];
  const produtosSemSku: ProdutoTtsSemSku[] = [];
  for (const produto of produtos) {
    const doProduto = extrairSkusDoProdutoTts(produto);
    if (doProduto.length === 0) {
      produtosSemSku.push({ tts_product_id: produto.id, titulo: produto.title?.trim() || produto.id });
      continue;
    }
    linhas.push(...doProduto);
  }

  if (linhas.length > 0) {
    const { error } = await supabaseAdmin.rpc("fn_seller_tiktokshop_sku_map_upsert_lote", {
      p_seller_id: sellerId,
      p_linhas: linhas,
    });
    if (error) throw new Error(error.message);
  }

  // Varredura completa em mãos — remove produto morto (fora da lista). Lista vazia limpa
  // o mapa inteiro (catálogo zerado de verdade).
  const { error: limparErr } = await supabaseAdmin.rpc("fn_seller_tiktokshop_sku_map_limpar", {
    p_seller_id: sellerId,
    p_product_ids: produtos.map((p) => p.id),
  });
  if (limparErr) console.error("[sincronizarSkuTiktokShop] limpeza de produto morto:", sellerId, limparErr.message);

  return {
    conectado: true,
    produtos_escaneados: produtos.length,
    skus_encontrados: linhas.length,
    produtos_sem_sku: produtosSemSku,
  };
}
