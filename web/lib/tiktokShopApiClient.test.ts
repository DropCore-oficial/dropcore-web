import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: {} }));

import { tiktokShopSign } from "@/lib/tiktokShopApiClient";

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
