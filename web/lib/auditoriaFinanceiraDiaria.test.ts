import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabaseAdmin", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/notifyUserWhatsApp", () => ({ notifyUserWhatsApp: vi.fn() }));

import { montarTextoAlerta } from "@/lib/auditoriaFinanceiraDiaria";

describe("montarTextoAlerta", () => {
  it("tudo limpo retorna null (silêncio — nenhum alerta sai)", () => {
    expect(
      montarTextoAlerta({
        saldo_divergente: [],
        devolvida_sem_par: [],
        estorno_orfao: [],
        devolucao_paga_sem_lancamento: [],
        debito_esquecido: [],
        saldo_negativo_mascarado: [],
      })
    ).toBeNull();
    expect(montarTextoAlerta({})).toBeNull();
  });

  it("agrupa só as verificações com problema, com contagem (nunca 1 mensagem por item)", () => {
    const texto = montarTextoAlerta({
      saldo_divergente: [{ nome: "Coimbra" }, { nome: "Felipão" }],
      devolvida_sem_par: [],
      debito_esquecido: [{ id: "x" }],
    });
    expect(texto).toContain("3 problemas");
    expect(texto).toContain("saldo divergente ×2");
    expect(texto).toContain("débito esquecido ×1");
    expect(texto).not.toContain("devolvida sem estorno");
    expect(texto).toContain("https://www.dropcore.com.br/admin");
  });

  it("singular quando é 1 problema só", () => {
    const texto = montarTextoAlerta({ saldo_negativo_mascarado: [{ nome: "X" }] });
    expect(texto).toContain("1 problema —");
    expect(texto).toContain("saldo negativo ×1");
  });
});
