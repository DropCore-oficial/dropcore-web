import { beforeEach, describe, expect, it, vi } from "vitest";

const fromMock = vi.fn();

vi.mock("@/lib/supabaseAdmin", () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => fromMock(...args),
  },
}));

import { gerarMensalidadesParaOrgCiclo } from "@/lib/gerarMensalidadesCicloOrg";

type Row = Record<string, unknown>;

// Thenable mínimo: suporta .select()/.eq()/.ilike() encadeados e resolve ao ser `await`-ado,
// sem precisar simular o client do Supabase de verdade.
function thenable(data: unknown, error: unknown = null) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    ilike: () => builder,
    is: () => builder,
    then: (resolve: (v: { data: unknown; error: unknown }) => void) => resolve({ data, error }),
  };
  return builder;
}

const PLANOS = [
  { plano: "Starter", valor_seller: 97.9, valor_fornecedor: 97.9 },
  { plano: "Pro", valor_seller: 197.9, valor_fornecedor: 97.9 },
  { plano: "default", valor_seller: 97.9, valor_fornecedor: 0 },
];

function setupMocks(opts: {
  sellers: Row[];
  fornecedores?: Row[];
  inadimplentes?: Row[];
  cicloAtual?: Row[];
  historico?: Row[];
  vinculosCd?: Row[];
  upsertSpy: (rows: Row[], options?: unknown) => void;
}) {
  fromMock.mockImplementation((table: string) => {
    if (table === "financial_planos") return thenable(PLANOS);
    if (table === "sellers") return thenable(opts.sellers);
    if (table === "fornecedores") return thenable(opts.fornecedores ?? []);
    if (table === "seller_fornecedor_vinculos") return thenable(opts.vinculosCd ?? []);
    if (table === "financial_mensalidades") {
      return {
        select: () => {
          const filters: Record<string, unknown> = {};
          const selBuilder = {
            eq(key: string, value: unknown) {
              filters[key] = value;
              return selBuilder;
            },
            then: (resolve: (v: { data: unknown; error: unknown }) => void) => {
              // 3 queries distintas na função real: status=inadimplente (qualquer ciclo),
              // ciclo=mês corrente (qualquer status) e nenhum filtro extra (histórico — todas
              // as linhas já geradas, qualquer ciclo/status). Diferencia pelas chaves de `.eq()`
              // vistas, não só por valor, senão a query de histórico (sem filtro extra) cairia
              // no mesmo balde da de ciclo atual.
              let data: unknown;
              if (filters.status === "inadimplente") data = opts.inadimplentes ?? [];
              else if ("ciclo" in filters) data = opts.cicloAtual ?? [];
              else data = opts.historico ?? opts.cicloAtual ?? [];
              resolve({ data, error: null });
            },
          };
          return selBuilder;
        },
        upsert: (rows: Row[], options: unknown) => {
          opts.upsertSpy(rows, options);
          return { select: () => Promise.resolve({ data: rows.map((_, i) => ({ id: `gen-${i}` })), error: null }) };
        },
      };
    }
    throw new Error(`tabela inesperada: ${table}`);
  });
}

function sellerBase(overrides: Row): Row {
  return {
    nome: "Loja",
    mensalidade_dia_vencimento: 1,
    trial_valido_ate: null,
    mensalidade_valor_travado: null,
    gestores_ia_addon_ativo: false,
    plano_ciclo: "mensal",
    plano_ciclo_carencia_fim: null,
    plano_desconto_tipo: null,
    plano_desconto_valor: null,
    plano_ciclo_valor_travado: null,
    plano_ciclo_compromisso_fim: null,
    ...overrides,
  };
}

const CICLO_FUTURO = "2099-01";
// Ciclo garantidamente no passado em relação a `hojeYmdSaoPaulo()` (data real) — usado pra
// forçar `vencimento_em < hoje` nos testes da trava de "primeira cobrança vs. reativação".
const CICLO_PASSADO = "2020-06";

beforeEach(() => {
  fromMock.mockReset();
});

describe("gerarMensalidadesParaOrgCiclo — ciclo mensal (regressão)", () => {
  it("seller Starter sem desconto gera no valor de tabela, sem mudança de comportamento", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [sellerBase({ id: "seller-1", plano: "Starter" })],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-1", valor: 97.9 })],
      expect.anything()
    );
  });
});

describe("gerarMensalidadesParaOrgCiclo — primeira cobrança vs. reativação de dívida (vencimento já passado no mês)", () => {
  it("seller SEM histórico (nunca teve mensalidade) gera mesmo com vencimento já passado no ciclo", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [sellerBase({ id: "seller-novo", plano: "Starter", mensalidade_dia_vencimento: 1 })],
      historico: [],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_PASSADO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-novo", valor: 97.9 })],
      expect.anything()
    );
  });

  it("seller COM histórico (reativação de dívida antiga) continua pulando o ciclo com vencimento já passado", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [sellerBase({ id: "seller-antigo", plano: "Starter", mensalidade_dia_vencimento: 1 })],
      historico: [{ tipo: "seller", entidade_id: "seller-antigo" }],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_PASSADO);

    expect(result.ok).toBe(true);
    expect(result.geradas).toBe(0);
    expect(upsertSpy).not.toHaveBeenCalled();
  });
});

describe("gerarMensalidadesParaOrgCiclo — teste grátis do portal", () => {
  // No fuso de São Paulo, IGUAL à implementação (hojeYmdSaoPaulo) — calcular em UTC via
  // toISOString() fazia o teste quebrar sozinho toda noite entre 21h e meia-noite BRT
  // (UTC já virou o dia seguinte, SP não; flake real pego em 2026-12-25 às 21h).
  function ymd(d: Date): string {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  }
  function cicloDe(d: Date): string {
    return ymd(d).slice(0, 7);
  }

  it("teste ativo terminando NESTE mês: gera já, com vencimento = data do fim do teste", async () => {
    const agora = new Date();
    const fimTeste = new Date(agora.getTime() + 2 * 60 * 60 * 1000); // daqui a 2h, mesmo dia
    const cicloAtual = cicloDe(agora);
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [
        sellerBase({
          id: "seller-trial",
          plano: "Starter",
          mensalidade_dia_vencimento: 1,
          trial_valido_ate: fimTeste.toISOString(),
        }),
      ],
      historico: [],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", cicloAtual);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-trial", vencimento_em: ymd(fimTeste) })],
      expect.anything()
    );
  });

  it("teste ativo terminando em mês FUTURO: não gera ainda, espera o mês certo", async () => {
    const agora = new Date();
    const fimTeste = new Date(agora.getTime() + 400 * 24 * 60 * 60 * 1000); // bem lá na frente, outro mês
    const cicloAtual = cicloDe(agora);
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [
        sellerBase({
          id: "seller-trial-longo",
          plano: "Starter",
          mensalidade_dia_vencimento: 1,
          trial_valido_ate: fimTeste.toISOString(),
        }),
      ],
      historico: [],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", cicloAtual);

    expect(result.ok).toBe(true);
    expect(result.geradas).toBe(0);
    expect(upsertSpy).not.toHaveBeenCalled();
  });
});

describe("gerarMensalidadesParaOrgCiclo — carência do ciclo semestral/anual", () => {
  it("seller em carência (carencia_fim no futuro) não gera mensalidade no ciclo", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [
        sellerBase({
          id: "seller-2",
          plano: "Pro",
          plano_ciclo: "semestral",
          plano_ciclo_carencia_fim: "2099-06-30",
        }),
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(result.geradas).toBe(0);
    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it("seller com carência já vencida (carencia_fim no passado) volta a gerar normal", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [
        sellerBase({
          id: "seller-3",
          plano: "Starter",
          plano_ciclo: "anual",
          plano_ciclo_carencia_fim: "2020-01-01",
        }),
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-3", valor: 97.9 })],
      expect.anything()
    );
  });
});

describe("gerarMensalidadesParaOrgCiclo — valor travado durante o compromisso", () => {
  it("dentro do compromisso (carência vencida, compromisso em aberto) usa o valor travado, ignorando a tabela viva", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [
        sellerBase({
          id: "seller-6",
          plano: "Pro",
          plano_ciclo: "anual",
          plano_ciclo_carencia_fim: "2020-01-01",
          plano_ciclo_compromisso_fim: "2099-12-31",
          plano_ciclo_valor_travado: 150,
        }),
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-6", valor: 150 })],
      expect.anything()
    );
  });

  it("compromisso já terminado volta a acompanhar a tabela ao vivo", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [
        sellerBase({
          id: "seller-7",
          plano: "Pro",
          plano_ciclo: "anual",
          plano_ciclo_carencia_fim: "2020-01-01",
          plano_ciclo_compromisso_fim: "2020-06-30",
          plano_ciclo_valor_travado: 150,
        }),
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-7", valor: 197.9 })],
      expect.anything()
    );
  });
});

describe("gerarMensalidadesParaOrgCiclo — desconto do admin", () => {
  it("aplica desconto percentual sobre o valor de tabela do plano", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [
        sellerBase({
          id: "seller-4",
          plano: "Pro",
          plano_desconto_tipo: "percentual",
          plano_desconto_valor: 15,
        }),
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-4", valor: 168.22 })],
      expect.anything()
    );
  });

  it("mensalidade_valor_travado (grandfathering) ignora ciclo e desconto", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [
        sellerBase({
          id: "seller-5",
          plano: "Pro",
          mensalidade_valor_travado: 50,
          plano_ciclo: "anual",
          plano_ciclo_carencia_fim: "2020-01-01",
          plano_desconto_tipo: "percentual",
          plano_desconto_valor: 15,
        }),
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-5", valor: 50 })],
      expect.anything()
    );
  });
});

describe("gerarMensalidadesParaOrgCiclo — adicional de fornecedor extra do CD", () => {
  it("1 vínculo só (o primeiro) não cobra adicional nenhum", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [sellerBase({ id: "seller-cd-1", plano: "Starter" })],
      vinculosCd: [{ seller_id: "seller-cd-1", vinculado_em: "2026-01-01", cortesia: false, cortesia_ate: null }],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-cd-1", valor: 97.9 })],
      expect.anything()
    );
  });

  it("2º vínculo sem cortesia soma R$49,90 ao valor do plano", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [sellerBase({ id: "seller-cd-2", plano: "Starter" })],
      vinculosCd: [
        { seller_id: "seller-cd-2", vinculado_em: "2026-01-01", cortesia: false, cortesia_ate: null },
        { seller_id: "seller-cd-2", vinculado_em: "2026-02-01", cortesia: false, cortesia_ate: null },
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-cd-2", valor: 97.9 + 49.9 })],
      expect.anything()
    );
  });

  it("2º vínculo com cortesia sem prazo não cobra adicional", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [sellerBase({ id: "seller-cd-3", plano: "Starter" })],
      vinculosCd: [
        { seller_id: "seller-cd-3", vinculado_em: "2026-01-01", cortesia: false, cortesia_ate: null },
        { seller_id: "seller-cd-3", vinculado_em: "2026-02-01", cortesia: true, cortesia_ate: null },
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-cd-3", valor: 97.9 })],
      expect.anything()
    );
  });

  it("cortesia com prazo já vencido volta a cobrar o adicional", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [sellerBase({ id: "seller-cd-4", plano: "Starter" })],
      vinculosCd: [
        { seller_id: "seller-cd-4", vinculado_em: "2026-01-01", cortesia: false, cortesia_ate: null },
        { seller_id: "seller-cd-4", vinculado_em: "2026-02-01", cortesia: true, cortesia_ate: "2020-01-01" },
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-cd-4", valor: 97.9 + 49.9 })],
      expect.anything()
    );
  });

  it("3 vínculos, só o 1º é de graça — cobra 2x o adicional", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [sellerBase({ id: "seller-cd-5", plano: "Starter" })],
      vinculosCd: [
        { seller_id: "seller-cd-5", vinculado_em: "2026-01-01", cortesia: false, cortesia_ate: null },
        { seller_id: "seller-cd-5", vinculado_em: "2026-02-01", cortesia: false, cortesia_ate: null },
        { seller_id: "seller-cd-5", vinculado_em: "2026-03-01", cortesia: false, cortesia_ate: null },
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-cd-5", valor: 97.9 + 2 * 49.9 })],
      expect.anything()
    );
  });

  it("valor travado (grandfathering) soma o adicional do CD em cima da trava (bug Vinz/Coimbra 2026-12-04)", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [sellerBase({ id: "seller-cd-6", plano: "Pro", mensalidade_valor_travado: 147.9 })],
      vinculosCd: [
        { seller_id: "seller-cd-6", vinculado_em: "2026-01-01", cortesia: false, cortesia_ate: null },
        { seller_id: "seller-cd-6", vinculado_em: "2026-02-01", cortesia: false, cortesia_ate: null },
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    expect(upsertSpy).toHaveBeenCalledWith(
      [expect.objectContaining({ entidade_id: "seller-cd-6", valor: 147.9 + 49.9 })],
      expect.anything()
    );
  });

  it("valor travado em 0 é isenção total — não cobra nem o adicional do CD", async () => {
    const upsertSpy = vi.fn();
    setupMocks({
      sellers: [sellerBase({ id: "seller-cd-7", plano: "Pro", mensalidade_valor_travado: 0 })],
      vinculosCd: [
        { seller_id: "seller-cd-7", vinculado_em: "2026-01-01", cortesia: false, cortesia_ate: null },
        { seller_id: "seller-cd-7", vinculado_em: "2026-02-01", cortesia: false, cortesia_ate: null },
      ],
      upsertSpy,
    });

    const result = await gerarMensalidadesParaOrgCiclo("org-1", CICLO_FUTURO);

    expect(result.ok).toBe(true);
    // Nenhuma linha gerada pro isento — linha de R$0 (ou só do CD) viraria `pendente` e o
    // cron de inadimplência bloquearia o portal de quem devia ficar sempre liberado.
    expect(upsertSpy).not.toHaveBeenCalled();
  });
});
