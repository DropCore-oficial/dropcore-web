import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/notifyUserWhatsApp", () => ({ notifyUserWhatsApp: vi.fn() }));
vi.mock("@/lib/notifyEmail", () => ({ notifyUserEmail: vi.fn() }));

import { montarAlertaCancelamentos, montarAlertaZeroPedidos } from "@/lib/monitorPedidosProducao";

const H = 3_600_000;
const AGORA = Date.parse("2026-12-16T15:00:00Z");

describe("cancelamentos em rajada", () => {
  it("abaixo de 3 na hora é normal (volume real: ~0,65/dia) — silêncio", () => {
    expect(montarAlertaCancelamentos([])).toBeNull();
    expect(montarAlertaCancelamentos([{ motivo: "ml_sem_sync", qtd: 2 }])).toBeNull();
  });

  it("3+ na hora dispara, agrupado por motivo (nunca 1 alerta por pedido)", () => {
    const texto = montarAlertaCancelamentos([
      { motivo: "ml_sem_sync", qtd: 3 },
      { motivo: "erro_saldo", qtd: 2 },
    ]);
    expect(texto).toContain("5 pedidos cancelados");
    expect(texto).toContain("ml_sem_sync ×3");
    expect(texto).toContain("erro_saldo ×2");
    expect(texto).toContain("admin/pedidos");
  });
});

describe("zero pedido novo", () => {
  it("teve pedido dentro das 20h — silêncio; seca de 20h+ dispara com o gap e o horário BRT", () => {
    const ha10h = new Date(AGORA - 10 * H).toISOString();
    const ha21h = new Date(AGORA - 21 * H).toISOString();
    expect(montarAlertaZeroPedidos(ha10h, AGORA)).toBeNull();
    const texto = montarAlertaZeroPedidos(ha21h, AGORA);
    expect(texto).toContain("há 21h");
    expect(texto).toContain("15/12"); // último pedido em horário BRT
  });

  it("base sem nenhum pedido ou data inválida: não alarma (ambiente novo não é incidente)", () => {
    expect(montarAlertaZeroPedidos(null, AGORA)).toBeNull();
    expect(montarAlertaZeroPedidos("quebrada", AGORA)).toBeNull();
  });
});
