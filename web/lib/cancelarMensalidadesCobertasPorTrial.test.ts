import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  cancelarMensalidadesCobertasPorTrial,
  cancelarMensalidadesCobertasPorTrialOrg,
} from "@/lib/cancelarMensalidadesCobertasPorTrial";

type FiltroChamada = { metodo: string; args: unknown[] };

/**
 * Mock mínimo do client: grava a cadeia .from().update().eq().in().lt().select() de
 * `financial_mensalidades` e devolve `canceladas` linhas; pra sellers/fornecedores (varredura
 * da org) devolve as entidades com trial configuradas.
 */
function mockClient(opts: {
  canceladas?: { id: string }[];
  updateError?: { message: string } | null;
  sellersTrial?: { id: string; trial_valido_ate: string | null }[];
  fornecedoresTrial?: { id: string; trial_valido_ate: string | null }[];
}) {
  const chamadas: { tabela: string; update?: unknown; filtros: FiltroChamada[] }[] = [];

  const client = {
    from(tabela: string) {
      const registro: { tabela: string; update?: unknown; filtros: FiltroChamada[] } = { tabela, filtros: [] };
      chamadas.push(registro);
      const builder = {
        update(payload: unknown) {
          registro.update = payload;
          return builder;
        },
        select: () => builder,
        eq(...args: unknown[]) {
          registro.filtros.push({ metodo: "eq", args });
          return builder;
        },
        in(...args: unknown[]) {
          registro.filtros.push({ metodo: "in", args });
          return builder;
        },
        lt(...args: unknown[]) {
          registro.filtros.push({ metodo: "lt", args });
          return builder;
        },
        gt(...args: unknown[]) {
          registro.filtros.push({ metodo: "gt", args });
          return builder;
        },
        then(resolve: (v: { data: unknown; error: unknown }) => void) {
          if (tabela === "financial_mensalidades") {
            resolve({ data: opts.updateError ? null : (opts.canceladas ?? []), error: opts.updateError ?? null });
          } else if (tabela === "sellers") {
            resolve({ data: opts.sellersTrial ?? [], error: null });
          } else if (tabela === "fornecedores") {
            resolve({ data: opts.fornecedoresTrial ?? [], error: null });
          } else {
            resolve({ data: null, error: { message: `tabela inesperada: ${tabela}` } });
          }
        },
      };
      return builder;
    },
  };
  return { client: client as unknown as SupabaseClient, chamadas };
}

const TRIAL_FUTURO = "2099-02-08T14:00:00.000Z"; // meio-dia UTC → mesmo dia em São Paulo

describe("cancelarMensalidadesCobertasPorTrial", () => {
  it("sem trial (null/undefined) não toca o banco e retorna 0", async () => {
    const { client, chamadas } = mockClient({});
    expect(await cancelarMensalidadesCobertasPorTrial(client, "seller", "s1", null)).toBe(0);
    expect(await cancelarMensalidadesCobertasPorTrial(client, "seller", "s1", undefined)).toBe(0);
    expect(chamadas).toHaveLength(0);
  });

  it("trial inválido ou já expirado não toca o banco e retorna 0", async () => {
    const { client, chamadas } = mockClient({});
    expect(await cancelarMensalidadesCobertasPorTrial(client, "seller", "s1", "data-quebrada")).toBe(0);
    expect(await cancelarMensalidadesCobertasPorTrial(client, "seller", "s1", "2020-01-01T00:00:00.000Z")).toBe(0);
    expect(chamadas).toHaveLength(0);
  });

  it("trial ativo cancela pendente E inadimplente da entidade com vencimento antes do fim do teste", async () => {
    const { client, chamadas } = mockClient({ canceladas: [{ id: "m1" }, { id: "m2" }] });
    const n = await cancelarMensalidadesCobertasPorTrial(client, "seller", "s1", TRIAL_FUTURO);
    expect(n).toBe(2);

    expect(chamadas).toHaveLength(1);
    const call = chamadas[0];
    expect(call.tabela).toBe("financial_mensalidades");
    expect(call.update).toEqual({ status: "cancelado" });
    expect(call.filtros).toContainEqual({ metodo: "eq", args: ["tipo", "seller"] });
    expect(call.filtros).toContainEqual({ metodo: "eq", args: ["entidade_id", "s1"] });
    expect(call.filtros).toContainEqual({ metodo: "in", args: ["status", ["pendente", "inadimplente"]] });
  });

  it("usa `lt` ESTRITO no dia do fim do teste (fuso SP) — a linha intencional com vencimento = fim exato do teste fica de pé", async () => {
    const { client, chamadas } = mockClient({ canceladas: [{ id: "m1" }] });
    await cancelarMensalidadesCobertasPorTrial(client, "fornecedor", "f1", TRIAL_FUTURO);

    const lt = chamadas[0].filtros.find((f) => f.metodo === "lt");
    expect(lt).toEqual({ metodo: "lt", args: ["vencimento_em", "2099-02-08"] });
    // Nenhum lte/gte: só o corte estrito pelo fim do teste.
    expect(chamadas[0].filtros.some((f) => !["eq", "in", "lt"].includes(f.metodo))).toBe(false);
  });

  it("erro do banco não lança — loga e retorna 0 (limpeza nunca derruba concessão nem cron)", async () => {
    const { client } = mockClient({ updateError: { message: "boom" } });
    expect(await cancelarMensalidadesCobertasPorTrial(client, "seller", "s1", TRIAL_FUTURO)).toBe(0);
  });
});

describe("cancelarMensalidadesCobertasPorTrialOrg", () => {
  it("varre sellers e fornecedores com trial ativo da org e soma os cancelamentos", async () => {
    const { client, chamadas } = mockClient({
      canceladas: [{ id: "m1" }],
      sellersTrial: [{ id: "s1", trial_valido_ate: TRIAL_FUTURO }],
      fornecedoresTrial: [{ id: "f1", trial_valido_ate: TRIAL_FUTURO }],
    });
    const total = await cancelarMensalidadesCobertasPorTrialOrg(client, "org1");
    expect(total).toBe(2); // 1 por entidade (mock devolve 1 linha cancelada por update)

    const updates = chamadas.filter((c) => c.tabela === "financial_mensalidades");
    expect(updates).toHaveLength(2);
    expect(updates[0].filtros).toContainEqual({ metodo: "eq", args: ["tipo", "seller"] });
    expect(updates[1].filtros).toContainEqual({ metodo: "eq", args: ["tipo", "fornecedor"] });
  });

  it("org sem ninguém em trial não toca financial_mensalidades", async () => {
    const { client, chamadas } = mockClient({ sellersTrial: [], fornecedoresTrial: [] });
    expect(await cancelarMensalidadesCobertasPorTrialOrg(client, "org1")).toBe(0);
    expect(chamadas.filter((c) => c.tabela === "financial_mensalidades")).toHaveLength(0);
  });
});
