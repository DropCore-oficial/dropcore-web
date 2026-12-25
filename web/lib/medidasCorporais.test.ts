import { describe, expect, it } from "vitest";
import {
  ATRIBUTO_ML_CORPORAL,
  CAMPOS_CORPORAIS,
  corporalLinhaCompletaParaMl,
  linhasFromMedidasCorporais,
  medidasCorporaisFromLinhas,
  parseMedidasCorporaisRecord,
} from "@/lib/medidasCorporais";

describe("parseMedidasCorporaisRecord", () => {
  it("normaliza tamanho pra MAIÚSCULO e aceita número como string com vírgula", () => {
    const rec = parseMedidasCorporaisRecord({
      p: { busto_de: "78,5", busto_ate: 86, lixo: "x", cintura_de: 0 },
    });
    expect(rec).toEqual({ P: { busto_de: 78.5, busto_ate: 86 } });
  });

  it("null pra entrada vazia/inválida", () => {
    expect(parseMedidasCorporaisRecord(null)).toBeNull();
    expect(parseMedidasCorporaisRecord([])).toBeNull();
    expect(parseMedidasCorporaisRecord({ P: { busto_de: "abc" } })).toBeNull();
  });
});

describe("corporalLinhaCompletaParaMl", () => {
  const completa = {
    busto_de: 78, busto_ate: 110,
    cintura_de: 58, cintura_ate: 117,
    quadril_de: 88, quadril_ate: 135,
    altura_de: 150, altura_ate: 185,
  };

  it("true com as 4 faixas completas e coerentes (guia corporal real do ML usa as 4)", () => {
    expect(corporalLinhaCompletaParaMl(completa)).toBe(true);
  });

  it("false faltando um lado de faixa ou com de > até", () => {
    const { altura_ate: _omitido, ...semAlturaAte } = completa;
    expect(corporalLinhaCompletaParaMl(semAlturaAte)).toBe(false);
    expect(corporalLinhaCompletaParaMl({ ...completa, busto_de: 120 })).toBe(false);
    expect(corporalLinhaCompletaParaMl(undefined)).toBe(false);
  });
});

describe("conversão form ↔ persistido", () => {
  it("roundtrip preserva faixas e descarta linha vazia", () => {
    const rec = medidasCorporaisFromLinhas([
      { tamanho: " p ", busto: { de: 78, ate: 86 }, altura: { de: 150 } },
      { tamanho: "M" },
    ]);
    expect(rec).toEqual({ P: { busto_de: 78, busto_ate: 86, altura_de: 150 } });
    const linhas = linhasFromMedidasCorporais(rec);
    expect(linhas).toEqual([{ tamanho: "P", busto: { de: 78, ate: 86 }, altura: { de: 150, ate: undefined } }]);
  });
});

describe("mapeamento ML", () => {
  it("todo campo corporal tem par FROM/TO no formato do guia BODY_MEASURE", () => {
    for (const campo of CAMPOS_CORPORAIS) {
      expect(ATRIBUTO_ML_CORPORAL[campo].from.endsWith("_FROM")).toBe(true);
      expect(ATRIBUTO_ML_CORPORAL[campo].to.endsWith("_TO")).toBe(true);
    }
    // ids confirmados em guia corporal REAL (chart 20025581, 2026-12-25)
    expect(ATRIBUTO_ML_CORPORAL.busto.from).toBe("CHEST_CIRCUMFERENCE_FROM");
    expect(ATRIBUTO_ML_CORPORAL.altura.to).toBe("PERSON_HEIGHT_TO");
  });
});
