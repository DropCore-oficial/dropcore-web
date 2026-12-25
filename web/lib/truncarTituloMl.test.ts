import { describe, expect, it } from "vitest";
import { ML_TITULO_MAX_CHARS, truncarTituloMl } from "./mercadoLivreApiClient";

describe("truncarTituloMl", () => {
  it("nome dentro do limite passa intacto", () => {
    const t = "Vestido Evangelico Feminino Midi Decote V Fenda Lateral"; // 56 chars
    expect(truncarTituloMl(t)).toBe(t);
  });

  it("caso real 2026-12-25: nome do kit com 69 chars corta em palavra inteira e cabe no ML", () => {
    const kit = "Kit 2 Vestidos Iguais Evangelico Feminino Midi Decote V Fenda Lateral";
    expect(kit.length).toBe(70 - 1); // 69 — acima do limite, era recusado inteiro pelo ML
    const r = truncarTituloMl(kit);
    expect(r.length).toBeLessThanOrEqual(ML_TITULO_MAX_CHARS);
    expect(r).toBe("Kit 2 Vestidos Iguais Evangelico Feminino Midi Decote V");
  });

  it("variante com cor/tamanho concatenados também respeita o limite", () => {
    const r = truncarTituloMl("Kit 2 Vestidos Iguais Evangelico Feminino Midi Decote V Fenda Lateral Preto ÚNICO");
    expect(r.length).toBeLessThanOrEqual(ML_TITULO_MAX_CHARS);
    expect(r.endsWith(" ")).toBe(false);
    expect(/\S$/.test(r)).toBe(true);
  });

  it("nunca corta palavra no meio quando há espaço antes do limite", () => {
    const r = truncarTituloMl("Camisa Social Masculina Manga Longa Tecido Premium Antirrugas Confortavel");
    expect(r.length).toBeLessThanOrEqual(ML_TITULO_MAX_CHARS);
    // o corte tem que coincidir com o fim de uma palavra do original
    expect("Camisa Social Masculina Manga Longa Tecido Premium Antirrugas Confortavel".startsWith(r + " ")).toBe(true);
  });

  it("palavra única maior que o limite corta seco (fallback)", () => {
    const gigante = "A".repeat(80);
    expect(truncarTituloMl(gigante)).toBe("A".repeat(ML_TITULO_MAX_CHARS));
  });

  it("palavra que termina exatamente no limite não é cortada", () => {
    const t = "B".repeat(ML_TITULO_MAX_CHARS);
    expect(truncarTituloMl(t)).toBe(t);
  });
});
