import { describe, expect, it } from "vitest";
import {
  expandirEquivalenciaMl,
  parseEquivalenciasRecord,
  tamanhoPrecisaEquivalencia,
} from "@/lib/equivalenciaTamanhoMl";

describe("expandirEquivalenciaMl", () => {
  it("faixa P-GG expande na ordem canônica", () => {
    expect(expandirEquivalenciaMl("P-GG")).toEqual(["P", "M", "G", "GG"]);
    expect(expandirEquivalenciaMl("pp a gg")).toEqual(["PP", "P", "M", "G", "GG"]);
    expect(expandirEquivalenciaMl("GG - P")).toEqual(["P", "M", "G", "GG"]);
  });

  it("lista separada por vírgula/espaço", () => {
    expect(expandirEquivalenciaMl("P, M, G")).toEqual(["P", "M", "G"]);
    expect(expandirEquivalenciaMl("M")).toEqual(["M"]);
  });

  it("vazio → []", () => {
    expect(expandirEquivalenciaMl("")).toEqual([]);
    expect(expandirEquivalenciaMl(null)).toEqual([]);
  });
});

describe("parseEquivalenciasRecord", () => {
  it("normaliza chave pra MAIÚSCULO e descarta vazios", () => {
    expect(parseEquivalenciasRecord({ "único": "P-GG", M: "" })).toEqual({ "ÚNICO": "P-GG" });
    expect(parseEquivalenciasRecord({})).toBeNull();
  });
});

describe("tamanhoPrecisaEquivalencia", () => {
  it("letra padrão não precisa; ÚNICO e numérico precisam", () => {
    expect(tamanhoPrecisaEquivalencia("M")).toBe(false);
    expect(tamanhoPrecisaEquivalencia("gg")).toBe(false);
    expect(tamanhoPrecisaEquivalencia("ÚNICO")).toBe(true);
    expect(tamanhoPrecisaEquivalencia("38")).toBe(true);
  });
});
