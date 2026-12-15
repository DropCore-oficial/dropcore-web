import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/cancelamentoMlReconciliacao", () => ({ reconciliarCancelamentoPedidoMl: vi.fn() }));
vi.mock("@/lib/mercadoLivreApiClient", () => ({
  getValidMercadoLivreAccessToken: vi.fn(),
  mlBuscarEtiquetaPdf: vi.fn(),
  mlBuscarStatusPedido: vi.fn(),
}));
vi.mock("@/lib/notifyAdminsEtiquetaMlFalha", () => ({ notifyAdminsEtiquetaMlFalha: vi.fn() }));
vi.mock("@/lib/notifyAdminsEtiquetaMlEsgotada", () => ({ notifyAdminsEtiquetaMlEsgotada: vi.fn() }));
vi.mock("@/lib/notifySellerPedidoAtencao", () => ({ notifySellerPedidoAtencao: vi.fn() }));
vi.mock("@/lib/pedidoSlaDespacho", () => ({ calcularPrazoDespachoPedido: vi.fn() }));

import { isEnvioProgramadoMl, deveAguardarProgramado } from "@/lib/etiquetaMlRetry";

// Erro REAL gravado em produção (pedido Noblesse 2000020072936078, envio programado
// pro dia 18/12 — caso que gerou alerta falso + rate limit em 14-15/12).
const ERRO_PROGRAMADO =
  '{"failed_shipments":[{"shipment_id":"48768021400","message":"Shipment 48768021400 status is pending","error_code":"SHPLAB0200","status":400,"retry":false,"cause":"NOT_PRINTABLE_STATUS"}],"status":400,"message":"Shipment Id 48768021400: Shipment 48768021400 status is pending.","causes":["NOT_PRINTABLE_STATUS"]}';

const H = 3_600_000;
const AGORA = Date.parse("2026-12-15T18:00:00Z");

describe("envio programado pelo ML (NOT_PRINTABLE_STATUS)", () => {
  it("reconhece o erro real de produção; outros erros e null não", () => {
    expect(isEnvioProgramadoMl(ERRO_PROGRAMADO)).toBe(true);
    expect(isEnvioProgramadoMl('{"message":"invoice_pending"}')).toBe(false);
    expect(isEnvioProgramadoMl(null)).toBe(false);
    expect(isEnvioProgramadoMl(undefined)).toBe(false);
  });

  it("dentro do backoff de 6h aguarda; passou de 6h tenta de novo", () => {
    const ha2h = new Date(AGORA - 2 * H).toISOString();
    const ha7h = new Date(AGORA - 7 * H).toISOString();
    expect(deveAguardarProgramado(ERRO_PROGRAMADO, ha2h, AGORA)).toBe(true);
    expect(deveAguardarProgramado(ERRO_PROGRAMADO, ha7h, AGORA)).toBe(false);
  });

  it("erro que NÃO é programado nunca aguarda (segue o ritmo normal de 15 min)", () => {
    const ha2h = new Date(AGORA - 2 * H).toISOString();
    expect(deveAguardarProgramado('{"message":"outro erro"}', ha2h, AGORA)).toBe(false);
    expect(deveAguardarProgramado(null, ha2h, AGORA)).toBe(false);
  });

  it("sem última tentativa registrada ou data inválida, não aguarda", () => {
    expect(deveAguardarProgramado(ERRO_PROGRAMADO, null, AGORA)).toBe(false);
    expect(deveAguardarProgramado(ERRO_PROGRAMADO, "data-quebrada", AGORA)).toBe(false);
  });
});
