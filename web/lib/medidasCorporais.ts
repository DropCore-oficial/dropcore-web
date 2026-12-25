/**
 * Medidas CORPORAIS (de quem veste) — espelho exato do guia de tamanhos corporal do
 * Mercado Livre (measure_type BODY_MEASURE): faixas de–até por tamanho, em cm.
 * Estrutura confirmada lendo guia corporal REAL em produção no ML (chart 20025581,
 * "Vestidos Consenso Feminino", 2026-12-25):
 *   busto_de/ate   → CHEST_CIRCUMFERENCE_FROM/TO
 *   cintura_de/ate → WAIST_CIRCUMFERENCE_FROM/TO
 *   quadril_de/ate → HIP_CIRCUMFERENCE_FROM/TO
 *   altura_de/ate  → PERSON_HEIGHT_FROM/TO
 * Diferente das medidas DA PEÇA (coluna `medidas`, roupa deitada, valor único), aqui é
 * sempre FAIXA — é como o comprador descobre o tamanho dele no anúncio.
 */

export const CAMPOS_CORPORAIS = ["busto", "cintura", "quadril", "altura"] as const;
export type CampoCorporal = (typeof CAMPOS_CORPORAIS)[number];

export const ROTULO_CAMPO_CORPORAL: Record<CampoCorporal, string> = {
  busto: "Busto (contorno)",
  cintura: "Cintura (contorno)",
  quadril: "Quadril (contorno)",
  altura: "Altura da pessoa",
};

/** Atributos do guia BODY_MEASURE do ML, par FROM/TO por campo. */
export const ATRIBUTO_ML_CORPORAL: Record<CampoCorporal, { from: string; to: string }> = {
  busto: { from: "CHEST_CIRCUMFERENCE_FROM", to: "CHEST_CIRCUMFERENCE_TO" },
  cintura: { from: "WAIST_CIRCUMFERENCE_FROM", to: "WAIST_CIRCUMFERENCE_TO" },
  quadril: { from: "HIP_CIRCUMFERENCE_FROM", to: "HIP_CIRCUMFERENCE_TO" },
  altura: { from: "PERSON_HEIGHT_FROM", to: "PERSON_HEIGHT_TO" },
};

/** Faixa de um campo: `de`/`ate` em cm. */
export type FaixaCorporal = { de?: number; ate?: number };

/** Uma linha (um tamanho) do bloco corporal. */
export type MedidaCorporalLinha = { tamanho: string } & Partial<Record<CampoCorporal, FaixaCorporal>>;

/** Formato persistido em `produto_tabela_medidas.medidas_corporais` e em
 * `detalhes_produto_json.medidas.corporais` — chave de tamanho MAIÚSCULA, campos
 * achatados `busto_de`/`busto_ate`/... (números em cm). */
export type MedidasCorporaisRecord = Record<string, Record<string, number>>;

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string") {
    const n = parseFloat(v.replace(",", "."));
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

/** Converte linhas do formulário pro formato persistido. Linha sem NENHUM número some;
 * faixa com só um lado preenchido mantém o lado preenchido (o ML aceita FROM sem TO?
 * não — na criação da guia só mandamos campos com a faixa completa; aqui a persistência
 * guarda o que o fornecedor digitou pra não perder rascunho). */
export function medidasCorporaisFromLinhas(linhas: MedidaCorporalLinha[]): MedidasCorporaisRecord | null {
  const out: MedidasCorporaisRecord = {};
  for (const l of linhas) {
    const tam = (l.tamanho ?? "").trim().toUpperCase();
    if (!tam) continue;
    const row: Record<string, number> = {};
    for (const campo of CAMPOS_CORPORAIS) {
      const faixa = l[campo];
      const de = num(faixa?.de);
      const ate = num(faixa?.ate);
      if (de != null) row[`${campo}_de`] = de;
      if (ate != null) row[`${campo}_ate`] = ate;
    }
    if (Object.keys(row).length > 0) out[tam] = row;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Valida/normaliza um valor cru vindo de payload/banco pro formato persistido. */
export function parseMedidasCorporaisRecord(raw: unknown): MedidasCorporaisRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: MedidasCorporaisRecord = {};
  for (const [tam, linha] of Object.entries(raw as Record<string, unknown>)) {
    const t = tam.trim().toUpperCase();
    if (!t || !linha || typeof linha !== "object" || Array.isArray(linha)) continue;
    const row: Record<string, number> = {};
    for (const campo of CAMPOS_CORPORAIS) {
      for (const sufixo of ["de", "ate"] as const) {
        const v = num((linha as Record<string, unknown>)[`${campo}_${sufixo}`]);
        if (v != null) row[`${campo}_${sufixo}`] = v;
      }
    }
    if (Object.keys(row).length > 0) out[t] = row;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Converte o formato persistido em linhas de formulário (ordenadas por quem chamar). */
export function linhasFromMedidasCorporais(rec: MedidasCorporaisRecord | null | undefined): MedidaCorporalLinha[] {
  if (!rec) return [];
  return Object.entries(rec).map(([tamanho, row]) => {
    const linha: MedidaCorporalLinha = { tamanho };
    for (const campo of CAMPOS_CORPORAIS) {
      const de = num(row[`${campo}_de`]);
      const ate = num(row[`${campo}_ate`]);
      if (de != null || ate != null) linha[campo] = { de: de ?? undefined, ate: ate ?? undefined };
    }
    return linha;
  });
}

/** Faixas completas e coerentes (de ≤ até) de UM campo. */
function faixaCompleta(row: Record<string, number>, campo: CampoCorporal): boolean {
  const de = row[`${campo}_de`];
  const ate = row[`${campo}_ate`];
  return typeof de === "number" && typeof ate === "number" && de <= ate;
}

/** Linha pronta pra guia corporal do ML: as 4 faixas completas (o guia real de DRESSES
 * usa as 4; mandar faixa pela metade o ML recusa). */
export function corporalLinhaCompletaParaMl(row: Record<string, number> | undefined): boolean {
  if (!row) return false;
  return CAMPOS_CORPORAIS.every((campo) => faixaCompleta(row, campo));
}

/** Tamanhos (da lista esperada) sem linha corporal completa — espelho de
 * `tamanhosFaltantesNaTabelaMedidas` da tabela da peça, pra validação quando a guia
 * escolhida é a corporal. */
export function tamanhosFaltandoCorporal(
  rec: MedidasCorporaisRecord | null | undefined,
  tamanhosEsperados: string[]
): string[] {
  return tamanhosEsperados
    .map((t) => t.trim().toUpperCase())
    .filter(Boolean)
    .filter((t) => !corporalLinhaCompletaParaMl(rec?.[t]));
}
