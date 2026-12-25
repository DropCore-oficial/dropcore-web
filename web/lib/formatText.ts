/**
 * Primeira letra de cada palavra em maiúscula (ex.: "camisa manga curta" → "Camisa Manga Curta").
 * Usado em nome_produto, categoria, cor, tamanho, dimensoes_pacote.
 */
export function toTitleCase(value: unknown): string {
  if (value == null || typeof value !== "string") return "";
  const s = value.trim();
  if (!s) return "";
  return s
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

/**
 * Tamanho de variante é sempre MAIÚSCULO no banco (P, M, G, GG, ÚNICO). As rotas de
 * EDIÇÃO passavam tamanho por toTitleCase ("Único") enquanto o wizard de criação grava
 * upper ("ÚNICO") — a mesma família acabava com 2 "tamanhos" e as telas/kit tratavam
 * como tamanhos diferentes (caso real Consenso 2026-12-24: Preto "Único", demais cores
 * "ÚNICO", combo de kit não fechava). Usar SEMPRE este helper ao gravar `skus.tamanho`.
 */
export function normalizeTamanhoSku(value: unknown): string | null {
  if (value == null || typeof value !== "string") return null;
  const s = value.trim().toUpperCase();
  return s || null;
}
