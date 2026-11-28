"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { cn } from "@/lib/utils";
import { DANGER_PREMIUM_TEXT_PRIMARY, SUCCESS_PREMIUM_TEXT_PRIMARY } from "@/lib/semanticPremium";
import { HelpBubble } from "@/components/HelpBubble";
import { Skeleton } from "@/components/ui/Skeleton";

type BaixaPendenteItem = { sku_id: string; sku: string; quantidade_pendente: number };

type BaixasPendentesResponse = {
  itens: BaixaPendenteItem[];
  total_skus: number;
  total_unidades: number;
};

async function getAccessToken(): Promise<string | null> {
  const {
    data: { session },
  } = await supabaseBrowser.auth.getSession();
  return session?.access_token ?? null;
}

export function FornecedorUpsellerExportPanel() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [resumo, setResumo] = useState<BaixasPendentesResponse | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [exportando, setExportando] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [exportados, setExportados] = useState<BaixaPendenteItem[] | null>(null);

  const load = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) {
      router.replace("/fornecedor/login");
      return;
    }
    const res = await fetch("/api/fornecedor/integracoes/upseller/baixas-pendentes", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const json = (await res.json().catch(() => ({}))) as BaixasPendentesResponse & { error?: string };
    if (!res.ok) {
      setError(json.error ?? "Erro ao carregar baixas pendentes.");
      setLoading(false);
      return;
    }
    setResumo(json);
    setError(null);
    setLoading(false);
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  async function exportar() {
    setExportando(true);
    setError(null);
    setAviso(null);
    try {
      const token = await getAccessToken();
      if (!token) {
        router.replace("/fornecedor/login");
        return;
      }
      const res = await fetch("/api/fornecedor/integracoes/upseller/exportar", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error((j as { error?: string })?.error ?? "Erro ao exportar planilha.");
      }
      const itensExportados = resumo?.itens ?? [];
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `dropcore-upseller-saida-manual-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setExportados(itensExportados);
      setAviso("Planilha baixada. Suba em Estoque > Entrada/Saída > Saída Manual > Importar SKU no UpSeller e depois confirme aqui embaixo.");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao exportar planilha.");
    } finally {
      setExportando(false);
    }
  }

  async function confirmar() {
    if (!exportados || exportados.length === 0) return;
    setConfirmando(true);
    setError(null);
    try {
      const token = await getAccessToken();
      if (!token) {
        router.replace("/fornecedor/login");
        return;
      }
      const res = await fetch("/api/fornecedor/integracoes/upseller/confirmar", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          itens: exportados.map((item) => ({ sku_id: item.sku_id, quantidade: item.quantidade_pendente })),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((json as { error?: string })?.error ?? "Erro ao confirmar aplicação no UpSeller.");
      }
      setExportados(null);
      setAviso("Baixa confirmada — contador zerado pros itens exportados.");
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao confirmar.");
    } finally {
      setConfirmando(false);
    }
  }

  const temPendente = (resumo?.total_unidades ?? 0) > 0;

  return (
    <div className="flex w-full flex-col rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-5 shadow-sm">
      {loading ? (
        <Skeleton className="h-32 w-full" />
      ) : (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400">
                <svg className="h-4.5 w-4.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
                  <path d="M3 3.5A1.5 1.5 0 0 1 4.5 2h11A1.5 1.5 0 0 1 17 3.5v2A1.5 1.5 0 0 1 15.5 7h-11A1.5 1.5 0 0 1 3 5.5v-2Z" />
                  <path
                    fillRule="evenodd"
                    d="M3 9.5A1.5 1.5 0 0 1 4.5 8h11A1.5 1.5 0 0 1 17 9.5v7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 16.5v-7ZM8 11a.75.75 0 0 0 0 1.5h4A.75.75 0 0 0 12 11H8Z"
                    clipRule="evenodd"
                  />
                </svg>
              </div>
              <div className="flex items-center gap-1">
                <p className="font-semibold text-[var(--foreground)]">Estoque externo (UpSeller)</p>
                <HelpBubble
                  ariaLabel="Como funciona a baixa pro UpSeller"
                  open={helpOpen}
                  onOpen={() => setHelpOpen(true)}
                  onClose={() => setHelpOpen(false)}
                >
                  <p>
                    O UpSeller não tem API pra receber baixa de estoque automática. Toda venda feita por um seller
                    aqui no DropCore entra nesse contador; quando quiser, exporte a planilha pronta e suba direto em{" "}
                    <span className="font-medium text-[var(--foreground)]">
                      Estoque {">"} Entrada/Saída {">"} Saída Manual {">"} Importar SKU
                    </span>{" "}
                    no UpSeller — já vem no formato certo (SKU + Quantidade), sem precisar fazer conta.
                  </p>
                </HelpBubble>
              </div>
            </div>
            {temPendente ? (
              <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-emerald-100 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                {resumo?.total_skus} SKU(s) pendente(s)
              </span>
            ) : null}
          </div>

          <div className="mt-3 text-sm text-[var(--foreground)]">
            {temPendente ? (
              <p>
                <span className="font-medium">{resumo?.total_unidades}</span> unidade(s) vendidas por sellers ainda
                não repassadas pro UpSeller.
              </p>
            ) : (
              <p className="text-[var(--muted)]">Nada pendente — UpSeller em dia com as vendas dos sellers.</p>
            )}
          </div>

          <div className="mt-auto flex flex-col gap-2 pt-4">
            <button
              type="button"
              onClick={() => void exportar()}
              disabled={!temPendente || exportando}
              className="flex w-full items-center justify-center rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {exportando ? "Gerando planilha..." : "Exportar planilha"}
            </button>
            <button
              type="button"
              onClick={() => void confirmar()}
              disabled={!exportados || exportados.length === 0 || confirmando}
              className="flex w-full items-center justify-center rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {confirmando ? "Confirmando..." : "Já apliquei no UpSeller"}
            </button>
          </div>
        </>
      )}
      {aviso ? <p className={cn(SUCCESS_PREMIUM_TEXT_PRIMARY, "mt-3 text-center text-xs")}>{aviso}</p> : null}
      {error ? <p className={cn(DANGER_PREMIUM_TEXT_PRIMARY, "mt-3 text-center text-xs")}>{error}</p> : null}
    </div>
  );
}
