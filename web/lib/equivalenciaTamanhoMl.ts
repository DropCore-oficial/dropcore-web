/**
 * Equivalência de tamanhos pro filtro do Mercado Livre (coluna "Equivalências" da
 * guia — atributo FILTRABLE_SIZE). O fornecedor digita por tamanho no cadastro
 * (ex.: "P-GG", "P, M, G", "M") e a publicação expande pra lista de letras.
 * Decisão do Sr Stark 2026-12-25 (opção B — campo configurável): tamanho ÚNICO da
 * Consenso deve poder filtrar como P..GG, igual a guia manual real do ML dela
 * ("PP,P,M,G,GG"), em vez do "M" fixo provisório de 2026-11-25.
 */

/** Ordem canônica das letras de tamanho aceitas pelo filtro do ML. */
const ORDEM_LETRAS = ["PP", "P", "M", "G", "GG", "XG", "XGG", "XXG"] as const;

function normToken(s: string): string {
  return s.trim().toUpperCase();
}

/**
 * Expande o texto digitado em lista de tamanhos-letra:
 * - "P-GG" / "P a GG" / "P até GG" → faixa na ordem canônica → ["P","M","G","GG"]
 * - "P, M, G" / "P;M;G" → lista → ["P","M","G"]
 * - "M" → ["M"]
 * Token fora da ordem canônica é mantido como veio (a publicação ainda valida contra
 * a lista aceita pela categoria). Vazio/null → [].
 */
export function expandirEquivalenciaMl(raw: string | null | undefined): string[] {
  const s = (raw ?? "").trim();
  if (!s) return [];

  const faixa = s.match(/^\s*([A-Za-z]{1,3})\s*(?:-|–|—|\bat[eé]\b|\ba\b)\s*([A-Za-z]{1,3})\s*$/i);
  if (faixa) {
    const de = normToken(faixa[1]);
    const ate = normToken(faixa[2]);
    const i = ORDEM_LETRAS.indexOf(de as (typeof ORDEM_LETRAS)[number]);
    const j = ORDEM_LETRAS.indexOf(ate as (typeof ORDEM_LETRAS)[number]);
    if (i >= 0 && j >= 0) {
      const [a, b] = i <= j ? [i, j] : [j, i];
      return ORDEM_LETRAS.slice(a, b + 1).map(String);
    }
  }

  const out: string[] = [];
  for (const parte of s.split(/[,;/\s]+/)) {
    const t = normToken(parte);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

/** Normaliza o mapa { TAMANHO: "texto digitado" } vindo de payload/banco — guarda o
 * texto cru (a expansão acontece na publicação), descartando entradas vazias. */
export function parseEquivalenciasRecord(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [tam, v] of Object.entries(raw as Record<string, unknown>)) {
    const t = tam.trim().toUpperCase();
    const s = typeof v === "string" ? v.trim() : "";
    if (t && s) out[t] = s;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Letras padrão: tamanho que já casa direto com o filtro do ML não precisa de
 * equivalência digitada (o campo só aparece pros outros — ex.: ÚNICO, 38, 12A). */
export function tamanhoPrecisaEquivalencia(tamanho: string): boolean {
  return !ORDEM_LETRAS.includes(normToken(tamanho) as (typeof ORDEM_LETRAS)[number]);
}
