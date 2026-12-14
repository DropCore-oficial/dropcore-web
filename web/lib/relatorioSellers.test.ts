import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/notifyUserWhatsApp", () => ({ notifyUserWhatsApp: vi.fn() }));

import { BRL, deltaPct, janelasSemanaPassadaBrt, janelaOntemBrt } from "@/lib/relatorioSellersShared";
import { montarResumoCurto, montarEmailDiario } from "@/lib/relatorioSellersDiario";
import { montarEmailSemanalSeller } from "@/lib/relatorioSellersSemanal";

const DIA_MS = 24 * 60 * 60 * 1000;

describe("janelas BRT", () => {
  it("ontem tem exatamente 24h e termina à meia-noite BRT (03:00 UTC)", () => {
    const { inicio, fim } = janelaOntemBrt();
    expect(new Date(fim).getTime() - new Date(inicio).getTime()).toBe(DIA_MS);
    expect(new Date(fim).getUTCHours()).toBe(3);
  });

  it("semana passada começa numa segunda BRT e dura 7 dias; anterior idem, encostada", () => {
    const j = janelasSemanaPassadaBrt();
    expect(new Date(j.fim).getTime() - new Date(j.inicio).getTime()).toBe(7 * DIA_MS);
    expect(new Date(j.inicio).getTime() - new Date(j.prevInicio).getTime()).toBe(7 * DIA_MS);
    expect(j.prevFim).toBe(j.inicio);
    // getUTCDay da data-3h (BRT): 1 = segunda
    const diaSemana = new Date(new Date(j.inicio).getTime() - 3 * 60 * 60 * 1000).getUTCDay();
    expect(diaSemana).toBe(1);
  });
});

describe("deltaPct", () => {
  it("sobe, desce, empata e base zero", () => {
    expect(deltaPct(112, 100)).toBe("▲ +12%");
    expect(deltaPct(92, 100)).toBe("▼ −8%");
    expect(deltaPct(100, 100)).toBe("=");
    expect(deltaPct(50, 0)).toBe("—");
  });
});

const DIARIO_BASE = {
  vendas: { qtd: 7, total: 412.3 },
  top_produtos: [{ produto: "Camisa Dry Fit Azul Bebê — G", un: 3, total: 176.7 }],
  devolucoes_novas: [{ numero: "2000019912345678", valor: 38.5 }],
  devolucoes_concluidas: [],
  nf_pendentes: 1,
  saldo: { disponivel: 987, bloqueado_devolucao: 77, nome: "Andrey Alves" },
};

describe("relatório diário", () => {
  it("resumo curto agrupa só o que existe, sem quebra de linha (limite do template Meta)", () => {
    const resumo = montarResumoCurto(DIARIO_BASE);
    // Intl pt-BR separa "R$" do número com non-breaking space — montar o esperado com o
    // MESMO formatador, nunca string literal digitada.
    expect(resumo).toBe(`7 vendas · ${BRL.format(412.3)} · 1 devolução nova · saldo disponível ${BRL.format(987)}`);
    expect(resumo).not.toContain("\n");
    expect(resumo).not.toContain("concluída");
  });

  it("plural de devolução é 'devoluções', nunca 'devoluçãos' (bug real do 1º disparo 14/12)", () => {
    const resumo = montarResumoCurto({
      ...DIARIO_BASE,
      vendas: { qtd: 0, total: 0 },
      devolucoes_novas: [],
      devolucoes_concluidas: [
        { numero: "a", valor: 38.5 },
        { numero: "b", valor: 38.5 },
      ],
    });
    expect(resumo).toContain("2 devoluções concluídas");
    expect(resumo).not.toContain("devoluçãos");
  });

  it("dia só de devolução: assunto destaca devoluções, não '0 vendas, R$ 0,00'", () => {
    const { subject } = montarEmailDiario(
      {
        ...DIARIO_BASE,
        vendas: { qtd: 0, total: 0 },
        devolucoes_novas: [],
        devolucoes_concluidas: [
          { numero: "a", valor: 38.5 },
          { numero: "b", valor: 38.5 },
        ],
      },
      "dom 13/12"
    );
    expect(subject).toBe("Seu dia na DropCore — dom 13/12: 2 devoluções movimentadas");
  });

  it("assunto do e-mail entrega o número; corpo tem seções e pendência de NF", () => {
    const { subject, bodyHtml } = montarEmailDiario(DIARIO_BASE, "sáb 13/12");
    expect(subject).toBe(`Seu dia na DropCore — sáb 13/12: 7 vendas, ${BRL.format(412.3)}`);
    expect(bodyHtml).toContain("Oi, Andrey!");
    expect(bodyHtml).toContain("Nova — em análise");
    expect(bodyHtml).toContain("aguardando nota fiscal");
    expect(bodyHtml).toContain(BRL.format(987));
  });
});

describe("relatório semanal — insight", () => {
  const SEMANAL_BASE = {
    atual: { qtd: 41, total: 2414.9 },
    anterior: { qtd: 38, total: 2156.0 },
    por_dia: [],
    top_produtos: [],
    dev: {
      novas_qtd: 3, novas_valor: 115.5, novas_prev_qtd: 2,
      concluidas_qtd: 2, concluidas_valor: 77, mantidas_qtd: 1, mantidas_valor: 38.5,
    },
    dev_produto_repetido: { produto: "Camisa Dry Fit Azul Bebê — G", qtd: 3 },
    creditos_expirando: null,
    saldo: { disponivel: 987, bloqueado_devolucao: 77, nome: "Andrey Alves" },
  };

  it("devolução repetida do mesmo produto vira o insight da tabela de medidas", () => {
    const { insight, subject } = montarEmailSemanalSeller(SEMANAL_BASE, "08/12 a 14/12");
    expect(insight).toContain("3 das devoluções");
    expect(insight).toContain("tabela de medidas");
    expect(subject).toContain(BRL.format(2414.9));
    expect(subject).toContain("▲ +12%");
  });

  it("sem produto repetido e taxa estável, sem insight", () => {
    const { insight } = montarEmailSemanalSeller(
      { ...SEMANAL_BASE, dev_produto_repetido: null, dev: { ...SEMANAL_BASE.dev, novas_qtd: 2, novas_prev_qtd: 2 } },
      "08/12 a 14/12"
    );
    expect(insight).toBeNull();
  });
});
