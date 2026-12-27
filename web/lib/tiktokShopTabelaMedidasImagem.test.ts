import { describe, expect, it } from "vitest";

import { extrairTabelaMedidas, montarTabelaMedidasSvg } from "@/lib/tiktokShopTabelaMedidasImagem";

describe("extrairTabelaMedidas", () => {
  it("prefere o bloco corporal (faixas de–até) e inclui a coluna Veste da equivalência", () => {
    const dados = extrairTabelaMedidas({
      linhas: [{ tamanho: "ÚNICO" }],
      corporais: {
        "ÚNICO": { busto_de: 78, busto_ate: 110, cintura_de: 58, cintura_ate: 119 },
      },
      equivalencias: { "ÚNICO": "P-XG" },
    });
    expect(dados).toEqual({
      colunas: ["Busto (cm)", "Cintura (cm)", "Veste"],
      linhas: [{ tamanho: "ÚNICO", valores: ["78 – 110", "58 – 119", "P-XG"] }],
      rodape: "Medidas de quem veste (contorno do corpo, em centímetros).",
    });
  });

  it("cai pras medidas da peça quando não há corporal; linha sem número fica de fora", () => {
    const dados = extrairTabelaMedidas({
      linhas: [
        { tamanho: "P", busto: 50, comprimento: 70 },
        { tamanho: "M", busto: 52 },
        { tamanho: "G" },
      ],
    });
    expect(dados?.colunas).toEqual(["Busto (cm)", "Comprimento (cm)"]);
    expect(dados?.linhas).toEqual([
      { tamanho: "P", valores: ["50", "70"] },
      { tamanho: "M", valores: ["52", "—"] },
    ]);
  });

  it("sem medida nenhuma utilizável devolve null (publicação explica o que falta)", () => {
    expect(extrairTabelaMedidas({ linhas: [{ tamanho: "ÚNICO" }] })).toBeNull();
    expect(extrairTabelaMedidas(null)).toBeNull();
    expect(extrairTabelaMedidas(undefined)).toBeNull();
  });
});

describe("montarTabelaMedidasSvg", () => {
  it("gera SVG com todos os valores e escapa caracteres especiais", () => {
    const svg = montarTabelaMedidasSvg({
      colunas: ["Busto (cm)"],
      linhas: [{ tamanho: "P<G", valores: ["78 & 110"] }],
      rodape: "nota",
    });
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("Tabela de Medidas");
    expect(svg).toContain("Busto (cm)");
    expect(svg).toContain("P&lt;G");
    expect(svg).toContain("78 &amp; 110");
    expect(svg).toContain("nota");
  });
});
