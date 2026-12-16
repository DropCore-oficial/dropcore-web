import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/erp/submitSellerErpPedido", () => ({
  submitSellerErpPedido: vi.fn(),
  insertPedidoPlaceholder: vi.fn(),
}));
vi.mock("@/lib/pedidoSlaDespacho", () => ({ calcularPrazoDespachoPedido: vi.fn() }));
vi.mock("@/lib/notifySellerAnuncioSemSku", () => ({ notifySellerAnuncioSemSku: vi.fn() }));
vi.mock("@/lib/sellerFornecedoresCdAtivos", () => ({ resolverFornecedoresAtivosDoSeller: vi.fn() }));

import { agruparLineItemsPorSku, extrairCidadeUf } from "@/lib/tiktokShopPedidoIngest";
import { tiktokShopWebhookSignatureValida } from "@/lib/tiktokShopApiClient";
import { createHmac } from "crypto";

describe("agruparLineItemsPorSku", () => {
  it("TikTok manda 1 line_item POR UNIDADE — 3 itens do mesmo SKU viram quantidade 3", () => {
    const items = agruparLineItemsPorSku([
      { seller_sku: "CAM-P-AZUL" },
      { seller_sku: "CAM-P-AZUL" },
      { seller_sku: "CAM-P-AZUL" },
      { seller_sku: "CAM-M-PRETA" },
    ]);
    expect(items).toEqual([
      { sku: "CAM-P-AZUL", quantidade: 3 },
      { sku: "CAM-M-PRETA", quantidade: 1 },
    ]);
  });

  it("item sem seller_sku fica de fora (vira o caminho anuncio_sem_sku), e quantity explícito é respeitado", () => {
    const items = agruparLineItemsPorSku([
      { seller_sku: null, product_name: "Sem SKU" },
      { seller_sku: "  " },
      { seller_sku: "VEST-G", quantity: 2 },
    ]);
    expect(items).toEqual([{ sku: "VEST-G", quantidade: 2 }]);
  });

  it("pedido inteiro sem nenhum SKU devolve lista vazia", () => {
    expect(agruparLineItemsPorSku([{ seller_sku: null }, {}])).toEqual([]);
  });
});

describe("extrairCidadeUf", () => {
  it("lê state/city do district_info (níveis do endereço TikTok)", () => {
    const { cidade, uf } = extrairCidadeUf({
      id: "1",
      status: "AWAITING_SHIPMENT",
      recipient_address: {
        name: "Maria",
        district_info: [
          { address_level_name: "Country", address_name: "Brazil" },
          { address_level_name: "State", address_name: "Goiás" },
          { address_level_name: "City", address_name: "Goiânia" },
        ],
      },
    });
    expect(uf).toBe("Goiás");
    expect(cidade).toBe("Goiânia");
  });

  it("sem district_info: null nos dois (best-effort, nunca bloqueia ingestão)", () => {
    const { cidade, uf } = extrairCidadeUf({ id: "1", status: "AWAITING_SHIPMENT" });
    expect(cidade).toBeNull();
    expect(uf).toBeNull();
  });
});

describe("assinatura do webhook TikTok Shop", () => {
  const APP_KEY = "6m8h8tpfidnk1";
  const SECRET = "segredo_de_teste";
  const BODY = '{"type":1,"shop_id":"7495","data":{"order_id":"576461","order_status":"AWAITING_SHIPMENT"}}';

  it("aceita a assinatura correta (HMAC-SHA256 de app_key+corpo cru)", () => {
    const assinatura = createHmac("sha256", SECRET).update(`${APP_KEY}${BODY}`).digest("hex");
    expect(tiktokShopWebhookSignatureValida(APP_KEY, SECRET, BODY, assinatura)).toBe(true);
  });

  it("rejeita corpo adulterado, header vazio e secret errado", () => {
    const assinatura = createHmac("sha256", SECRET).update(`${APP_KEY}${BODY}`).digest("hex");
    expect(tiktokShopWebhookSignatureValida(APP_KEY, SECRET, BODY.replace("576461", "999"), assinatura)).toBe(false);
    expect(tiktokShopWebhookSignatureValida(APP_KEY, SECRET, BODY, "")).toBe(false);
    expect(tiktokShopWebhookSignatureValida(APP_KEY, SECRET, BODY, null)).toBe(false);
    expect(tiktokShopWebhookSignatureValida(APP_KEY, "outro_secret", BODY, assinatura)).toBe(false);
  });
});
