import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: {} }));

import { montarAtualizacoesPorProduto } from "@/lib/tiktokShopSyncEstoque";
import { extrairSkusDoProdutoTts } from "@/lib/tiktokShopSkuSync";

describe("extrairSkusDoProdutoTts", () => {
  it("vira 1 vínculo por SKU do TikTok com seller_sku preenchido", () => {
    const linhas = extrairSkusDoProdutoTts({
      id: "prod1",
      title: "Camisa",
      skus: [
        { id: "s1", seller_sku: "CAM-P" },
        { id: "s2", seller_sku: "CAM-M" },
        { id: "s3", seller_sku: null },
        { id: "s4", seller_sku: "  " },
      ],
    });
    expect(linhas).toEqual([
      { sku: "CAM-P", tts_product_id: "prod1", tts_sku_id: "s1" },
      { sku: "CAM-M", tts_product_id: "prod1", tts_sku_id: "s2" },
    ]);
  });

  it("produto sem nenhum seller_sku devolve vazio (vira produtos_sem_sku no sync)", () => {
    expect(extrairSkusDoProdutoTts({ id: "p", skus: [{ id: "s", seller_sku: null }] })).toEqual([]);
    expect(extrairSkusDoProdutoTts({ id: "p" })).toEqual([]);
  });
});

describe("montarAtualizacoesPorProduto", () => {
  it("agrupa por produto e aplica a trava de segurança (≤3 vira 0 — decisão 2026-12-17, antes era ≤5)", () => {
    const porProduto = montarAtualizacoesPorProduto(
      [
        { sku: "CAM-P", tts_product_id: "prod1", tts_sku_id: "s1" },
        { sku: "CAM-M", tts_product_id: "prod1", tts_sku_id: "s2" },
        { sku: "VEST-G", tts_product_id: "prod2", tts_sku_id: "s9" },
      ],
      new Map([
        ["CAM-P", 12],
        ["CAM-M", 3], // na trava: anuncia 0 mesmo tendo 3 de verdade
        ["VEST-G", 4], // 1 acima da trava: anuncia o saldo real (no limite antigo de 5 viraria 0)
      ])
    );
    expect(porProduto.get("prod1")).toEqual([
      { skuId: "s1", quantidade: 12 },
      { skuId: "s2", quantidade: 0 },
    ]);
    expect(porProduto.get("prod2")).toEqual([{ skuId: "s9", quantidade: 4 }]);
  });

  it("SKU sem saldo calculado fica de fora (nunca manda undefined pro TikTok); busca por chave upper-case", () => {
    const porProduto = montarAtualizacoesPorProduto(
      [
        { sku: "cam-p", tts_product_id: "prod1", tts_sku_id: "s1" },
        { sku: "SEM-SALDO", tts_product_id: "prod1", tts_sku_id: "s2" },
      ],
      new Map([["CAM-P", 20]])
    );
    expect(porProduto.get("prod1")).toEqual([{ skuId: "s1", quantidade: 20 }]);
  });
});
