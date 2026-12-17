/**
 * KITS (lógica UpSeller) — receita de componentes em `skus.kit_componentes` (jsonb):
 * [{"sku":"DIE001001","quantidade":2}]. Kit é uma linha normal de skus cuja venda é
 * EXPANDIDA nos componentes físicos pelo motor (submitSellerErpPedido) — depois da
 * expansão, o resto do sistema (estoque, etiqueta, repasse, devolução) só enxerga os
 * componentes. O estoque da linha do kit é materializado por trigger no banco
 * (fn_skus_kit_estoque_recalc) — nunca editar na mão.
 *
 * Decisão v1 (2026-12-17, segurança financeira): o valor cobrado do seller é SEMPRE a
 * soma dos componentes no preço normal deles — preço promocional de kit fica pra v2
 * (os caminhos de promote de pedido pendente recomputam valores do catálogo e
 * perderiam um preço escalado; sem promo, tudo bate em qualquer caminho).
 */

export type KitComponente = {
  sku: string;
  quantidade: number;
};

export const KIT_MAX_COMPONENTES = 6;
export const KIT_MAX_QTD_POR_COMPONENTE = 6;

/**
 * Valida/normaliza o jsonb da receita. Devolve null quando a linha NÃO é kit (coluna
 * null/ausente) — e também quando o conteúdo é inválido (receita quebrada não pode
 * derrubar a venda; o chamador trata null como "produto normal", e um kit com receita
 * corrompida simplesmente não expande, caindo nas validações normais de estoque).
 */
export function parseKitComponentes(raw: unknown): KitComponente[] | null {
  if (raw == null) return null;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > KIT_MAX_COMPONENTES) return null;
  const out: KitComponente[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) return null;
    const sku = String((entry as { sku?: unknown }).sku ?? "").trim();
    const quantidade = Number((entry as { quantidade?: unknown }).quantidade);
    if (!sku) return null;
    if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > KIT_MAX_QTD_POR_COMPONENTE) return null;
    out.push({ sku, quantidade });
  }
  return out;
}
