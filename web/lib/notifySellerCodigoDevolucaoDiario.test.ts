import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fromMock = vi.fn();
const rpcMock = vi.fn();
const notifyMock = vi.fn();

vi.mock("@/lib/supabaseAdmin", () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => fromMock(...args),
    rpc: (...args: unknown[]) => rpcMock(...args),
  },
}));
vi.mock("@/lib/notifyUserWhatsApp", () => ({
  notifyUserWhatsApp: (...args: unknown[]) => notifyMock(...args),
}));

import { eFimDeSemanaBrt, whatsappCodigoDevolucaoDiario } from "@/lib/notifySellerCodigoDevolucaoDiario";

type Row = Record<string, unknown>;

/** Builder mínimo: encadeia filtros e resolve com os dados da tabela. */
function thenable(data: Row[]) {
  const b = {
    select: () => b,
    eq: () => b,
    in: () => b,
    is: () => b,
    neq: () => b,
    not: () => b,
    then: (resolve: (v: { data: Row[]; error: null }) => void) => resolve({ data, error: null }),
  };
  return b;
}

function setupMocks(opts: { ledger?: Row[]; trocas?: Row[]; pedidos?: Row[]; sellers?: Row[] }) {
  fromMock.mockImplementation((table: string) => {
    if (table === "financial_ledger") return thenable(opts.ledger ?? []);
    if (table === "financial_troca_pendente") return thenable(opts.trocas ?? []);
    if (table === "pedidos") return thenable(opts.pedidos ?? []);
    if (table === "sellers") return thenable(opts.sellers ?? []);
    throw new Error(`tabela inesperada: ${table}`);
  });
  rpcMock.mockResolvedValue({ data: null, error: null }); // fn_whatsapp_ultimo_envio: nunca enviou hoje
  notifyMock.mockResolvedValue({ enviado: true });
}

const SELLERS = [
  { id: "s1", user_id: "u1", nome: "Felipão", nome_responsavel: "Felipe" },
  { id: "s2", user_id: "u2", nome: "Coimbra", nome_responsavel: "Andrey" },
];

// Terça 2026-12-15 12:00 BRT (15:00 UTC) / Sábado 2026-12-19 / Domingo 2026-12-20
const TERCA = new Date("2026-12-15T15:00:00Z");
const SABADO = new Date("2026-12-19T15:00:00Z");
const DOMINGO = new Date("2026-12-20T15:00:00Z");

describe("código de devolução diário", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    fromMock.mockReset();
    rpcMock.mockReset();
    notifyMock.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("eFimDeSemanaBrt reconhece sábado e domingo em BRT (inclusive madrugada de seg UTC)", () => {
    expect(eFimDeSemanaBrt(SABADO.getTime())).toBe(true);
    expect(eFimDeSemanaBrt(DOMINGO.getTime())).toBe(true);
    expect(eFimDeSemanaBrt(TERCA.getTime())).toBe(false);
    // 2026-12-21T01:00Z = domingo 22:00 BRT — ainda fim de semana no fuso certo
    expect(eFimDeSemanaBrt(new Date("2026-12-21T01:00:00Z").getTime())).toBe(true);
  });

  it("sábado/domingo: retorna 0 e não toca o banco nem envia nada", async () => {
    setupMocks({ sellers: SELLERS, ledger: [{ seller_id: "s1" }] });
    vi.setSystemTime(SABADO);
    expect(await whatsappCodigoDevolucaoDiario()).toBe(0);
    vi.setSystemTime(DOMINGO);
    expect(await whatsappCodigoDevolucaoDiario()).toBe(0);
    expect(fromMock).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("dia útil: só o seller com devolução a caminho recebe (bug de origem: ia pra TODOS)", async () => {
    vi.setSystemTime(TERCA);
    setupMocks({ sellers: SELLERS, ledger: [{ seller_id: "s1" }] });
    expect(await whatsappCodigoDevolucaoDiario()).toBe(1);
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock.mock.calls[0][0]).toMatchObject({ userId: "u1", tipo: "codigo_devolucao_diario" });
  });

  it("troca a caminho e pedido sem ledger também contam como fonte", async () => {
    vi.setSystemTime(TERCA);
    setupMocks({ sellers: SELLERS, trocas: [{ seller_id: "s2" }], pedidos: [{ seller_id: "s1" }] });
    expect(await whatsappCodigoDevolucaoDiario()).toBe(2);
  });

  it("ninguém com devolução a caminho: 0 envios, nem consulta sellers", async () => {
    vi.setSystemTime(TERCA);
    setupMocks({ sellers: SELLERS });
    expect(await whatsappCodigoDevolucaoDiario()).toBe(0);
    expect(notifyMock).not.toHaveBeenCalled();
    expect(fromMock).not.toHaveBeenCalledWith("sellers");
  });
});
