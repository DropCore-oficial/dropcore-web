import { describe, expect, it } from "vitest";
import { SKU_CAMPOS_COMPARTILHADOS, camposCompartilhadosTocados } from "@/lib/skuCamposCompartilhados";

describe("camposCompartilhadosTocados", () => {
  it("devolve só a interseção com a lista compartilhada", () => {
    expect(
      camposCompartilhadosTocados({
        descricao: "x",
        ncm: "6104.43.00",
        estoque_atual: 10,
        custo_base: 59.9,
        cor: "Preto",
      })
    ).toEqual(["descricao", "ncm"]);
  });

  it("vazio quando o patch só tem campos por variante", () => {
    expect(
      camposCompartilhadosTocados({ estoque_atual: 5, imagem_url: "u", imagens_extra: [], status: "ativo" })
    ).toEqual([]);
  });

  it("campos deliberadamente FORA da propagação continuam fora (regressão de design)", () => {
    // nome_produto: título pode divergir por variante; link_fotos: só o pai guarda o link
    // da pasta (filhos nascem null em toda rota de criação). Se alguém adicionar um deles
    // na lista sem rever essas decisões, este teste quebra de propósito.
    const fora = ["nome_produto", "link_fotos", "sku", "kit_componentes", "ml_sync_status"];
    for (const campo of fora) {
      expect(SKU_CAMPOS_COMPARTILHADOS).not.toContain(campo);
    }
  });

  it("json de detalhes propaga (categoria ML vive nele)", () => {
    expect(camposCompartilhadosTocados({ detalhes_produto_json: {} })).toEqual(["detalhes_produto_json"]);
  });
});
