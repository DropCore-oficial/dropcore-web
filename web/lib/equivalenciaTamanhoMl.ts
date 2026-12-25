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

function ehLetraCanonica(t: string): boolean {
  return ORDEM_LETRAS.includes(t as (typeof ORDEM_LETRAS)[number]);
}

/** Quebra uma string SEM separador em letras canônicas ("PGG" → ["P","GG"]) —
 * guloso maior-primeiro. null quando algum pedaço não é letra conhecida. */
function tokenizarLetrasColadas(s: string): string[] | null {
  const ordenadas = [...ORDEM_LETRAS].sort((a, b) => b.length - a.length);
  const up = s.toUpperCase();
  const out: string[] = [];
  let i = 0;
  while (i < up.length) {
    const m = ordenadas.find((l) => up.startsWith(l, i));
    if (!m) return null;
    out.push(m);
    i += m.length;
  }
  return out.length > 0 ? out : null;
}

/** Tokens do texto digitado, tolerante a fornecedor sem separador: "P-GG", "P a GG",
 * "P, M, G", "P GG" e até "PGG" (colado) viram tokens de letra. Token que não é letra
 * canônica (ex. "40") é mantido como veio. */
function tokensDaEquivalencia(s: string): string[] {
  const out: string[] = [];
  for (const parte of s.split(/[,;/\s\-–—]+/)) {
    const t = normToken(parte.replace(/\bat[eé]\b|\ba\b/gi, " ").trim());
    if (!t) continue;
    if (ehLetraCanonica(t)) {
      if (!out.includes(t)) out.push(t);
      continue;
    }
    const colados = tokenizarLetrasColadas(t);
    if (colados) {
      for (const c of colados) if (!out.includes(c)) out.push(c);
    } else if (!out.includes(t)) {
      out.push(t);
    }
  }
  return out;
}

/**
 * Expande o texto digitado em lista de tamanhos-letra, à prova de fornecedor sem
 * separador (feedback do Sr Stark 2026-12-25: "PGG" tem que funcionar como "P-GG"):
 * - "P-GG" / "P a GG" / "P GG" / "PGG" → faixa na ordem canônica → ["P","M","G","GG"]
 * - "P, M, G" / "PMG" → lista → ["P","M","G"]
 * - "M" → ["M"]
 * Regra: EXATAMENTE 2 letras canônicas = FAIXA (expande o meio); 1 ou 3+ = lista
 * literal. Token fora da ordem canônica é mantido como veio (a publicação ainda
 * valida contra a lista aceita pela categoria). Vazio/null → [].
 */
export function expandirEquivalenciaMl(raw: string | null | undefined): string[] {
  const s = (raw ?? "").trim();
  if (!s) return [];
  const tokens = tokensDaEquivalencia(s);
  if (tokens.length === 2 && tokens.every(ehLetraCanonica)) {
    const i = ORDEM_LETRAS.indexOf(tokens[0] as (typeof ORDEM_LETRAS)[number]);
    const j = ORDEM_LETRAS.indexOf(tokens[1] as (typeof ORDEM_LETRAS)[number]);
    const [a, b] = i <= j ? [i, j] : [j, i];
    return ORDEM_LETRAS.slice(a, b + 1).map(String);
  }
  return tokens;
}

/** Reescreve o texto digitado no formato canônico pro campo se auto-corrigir no blur:
 * "PGG"/"p gg" → "P-GG"; "PMG" → "P, M, G"; não-letra fica como veio. */
export function formatarEquivalenciaExibicao(raw: string | null | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  const tokens = tokensDaEquivalencia(s);
  if (tokens.length === 0) return s;
  if (tokens.length === 2 && tokens.every(ehLetraCanonica)) {
    const i = ORDEM_LETRAS.indexOf(tokens[0] as (typeof ORDEM_LETRAS)[number]);
    const j = ORDEM_LETRAS.indexOf(tokens[1] as (typeof ORDEM_LETRAS)[number]);
    const [a, b] = i <= j ? [i, j] : [j, i];
    return `${ORDEM_LETRAS[a]}-${ORDEM_LETRAS[b]}`;
  }
  return tokens.join(", ");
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
