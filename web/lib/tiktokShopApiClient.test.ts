import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: {} }));

import { tiktokShopSign, extrairEstoqueLidoInventorySearch } from "@/lib/tiktokShopApiClient";

const SECRET = "test_secret_0123456789";
const PATH = "/authorization/202309/shops";

describe("assinatura TikTok Shop (HMAC-SHA256)", () => {
  it("bate com o vetor de referência (secret+path+params ordenados+secret)", () => {
    // Vetor calculado fora do código (python hmac) — se a implementação mudar a ordem,
    // esquecer o wrap do secret ou incluir param indevido, o hex muda.
    const sign = tiktokShopSign(SECRET, PATH, {
      timestamp: "1700000000",
      app_key: "6m8h8tpfidnk1",
    });
    expect(sign).toBe("ed846175000729fb1d24a0db54e1f6ffbfc819b6aa10b69763f0c028a3e9c44d");
  });

  it("body JSON entra na base da assinatura (antes do secret final)", () => {
    const sign = tiktokShopSign(
      SECRET,
      PATH,
      { timestamp: "1700000000", app_key: "6m8h8tpfidnk1" },
      '{"product_id":"123"}'
    );
    expect(sign).toBe("6a0f2f707a6e6ebfc426871b86434c0e6b2f13503508122929c25725c27d1ba8");
  });

  it("sign e access_token NUNCA entram na base — assinar com eles presentes dá o mesmo hex", () => {
    const sem = tiktokShopSign(SECRET, PATH, { timestamp: "1700000000", app_key: "k" });
    const com = tiktokShopSign(SECRET, PATH, {
      timestamp: "1700000000",
      app_key: "k",
      sign: "lixo",
      access_token: "nunca-assinado",
    });
    expect(com).toBe(sem);
  });

  it("params são ordenados por chave (ordem de inserção não muda o resultado)", () => {
    const a = tiktokShopSign(SECRET, PATH, { b: "2", a: "1", c: "3" });
    const b = tiktokShopSign(SECRET, PATH, { c: "3", a: "1", b: "2" });
    expect(a).toBe(b);
  });
});

describe("extrairEstoqueLidoInventorySearch", () => {
  it("achata por tts_sku_id somando armazéns e guardando o valor por warehouse", () => {
    const lido = extrairEstoqueLidoInventorySearch({
      inventory: [
        {
          product_id: "prod1",
          skus: [
            {
              id: "s1",
              seller_sku: "CAM-P",
              warehouse_inventory: [
                { warehouse_id: "w1", quantity: 12 },
                { warehouse_id: "w2", quantity: 3 },
              ],
            },
            { id: "s2", seller_sku: "CAM-M", warehouse_inventory: [{ warehouse_id: "w1", quantity: 0 }] },
          ],
        },
      ],
    });
    expect(lido.get("s1")).toEqual({ total: 15, porWarehouse: new Map([["w1", 12], ["w2", 3]]) });
    expect(lido.get("s2")).toEqual({ total: 0, porWarehouse: new Map([["w1", 0]]) });
  });

  it("aceita available_quantity no lugar de quantity (nome varia na doc) e ignora sku sem id", () => {
    const lido = extrairEstoqueLidoInventorySearch({
      inventory: [
        {
          product_id: "p",
          skus: [
            { id: "s1", warehouse_inventory: [{ warehouse_id: "w1", available_quantity: 7 }] },
            { warehouse_inventory: [{ warehouse_id: "w1", quantity: 99 }] },
          ],
        },
      ],
    });
    expect(lido.get("s1")?.total).toBe(7);
    expect(lido.size).toBe(1);
  });

  it("resposta vazia/sem inventory devolve mapa vazio (leitura inconclusiva não explode)", () => {
    expect(extrairEstoqueLidoInventorySearch({}).size).toBe(0);
    expect(extrairEstoqueLidoInventorySearch({ inventory: [{ product_id: "p", skus: null }] }).size).toBe(0);
  });
});
