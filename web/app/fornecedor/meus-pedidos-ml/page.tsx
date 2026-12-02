"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { FornecedorNav } from "../FornecedorNav";
import { cn } from "@/lib/utils";

type ItemPedidoMl = {
  sku: string | null;
  nome_produto: string | null;
  cor: string | null;
  tamanho: string | null;
  quantidade: number;
};

type PedidoMl = {
  id: string;
  marketplace_numero: string;
  marketplace_pack_id: string | null;
  status_ml: string | null;
  comprador_nome: string | null;
  comprador_cidade: string | null;
  comprador_uf: string | null;
  valor_total: number | null;
  itens: ItemPedidoMl[];
  tem_etiqueta: boolean;
  criado_em_ml: string | null;
};

function formatMoney(v: number | null): string {
  return (v ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function FornecedorMeusPedidosMlPage() {
  const router = useRouter();
  const [pedidos, setPedidos] = useState<PedidoMl[]>([]);
  const [loading, setLoading] = useState(true);
  const [sincronizando, setSincronizando] = useState(false);
  const [imprimindoId, setImprimindoId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function authHeaders(): Promise<Record<string, string>> {
    const { data: sess } = await supabaseBrowser.auth.getSession();
    const token = sess.session?.access_token;
    if (!token) {
      router.replace("/fornecedor/login");
      return {};
    }
    return { Authorization: `Bearer ${token}` };
  }

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const res = await fetch("/api/fornecedor/meus-pedidos-ml", { headers, cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao carregar pedidos.");
      setPedidos(Array.isArray(data.pedidos) ? data.pedidos : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao carregar pedidos.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function sincronizar() {
    setSincronizando(true);
    setError(null);
    setSuccess(null);
    try {
      const headers = await authHeaders();
      const res = await fetch("/api/fornecedor/meus-pedidos-ml", { method: "POST", headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao atualizar.");
      setSuccess(`${data.processados} pedido${data.processados === 1 ? "" : "s"} dos últimos 30 dias verificado${data.processados === 1 ? "" : "s"}.`);
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao atualizar.");
    } finally {
      setSincronizando(false);
    }
  }

  async function imprimir(pedido: PedidoMl) {
    setImprimindoId(pedido.id);
    setError(null);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/fornecedor/meus-pedidos-ml/${pedido.id}/etiqueta`, { headers });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error ?? "Erro ao gerar etiqueta.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao gerar etiqueta.");
    } finally {
      setImprimindoId(null);
    }
  }

  return (
    <div className="bg-[var(--background)] text-[var(--foreground)] app-bg pt-[calc(3.5rem+env(safe-area-inset-top,0px))] md:pt-14 pb-5">
      <FornecedorNav active="meus-pedidos-ml" wide />
      <div className="dropcore-shell-6xl space-y-5 py-5 md:space-y-6 md:py-7">
        <header className="overflow-visible rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 sm:gap-3">
                <h1 className="min-w-0 truncate text-2xl font-bold tracking-tight text-[var(--foreground)] sm:text-3xl">Meus Pedidos</h1>
                <span
                  className="h-1 w-14 shrink-0 self-center rounded-full bg-gradient-to-r from-emerald-500 via-emerald-400 to-emerald-300/70 sm:w-20"
                  aria-hidden
                />
              </div>
              <p className="max-w-xl text-sm leading-snug text-[var(--muted)]">
                Pedidos da sua própria conta Mercado Livre, puxados pro DropCore só pra você imprimir a etiqueta
                sem precisar sair daqui.
              </p>
            </div>
            <button
              type="button"
              onClick={sincronizar}
              disabled={sincronizando}
              className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {sincronizando ? "Atualizando..." : "Atualizar"}
            </button>
          </div>
        </header>

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            {error}
          </div>
        )}
        {success && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
            {success}
          </div>
        )}

        {loading ? (
          <p className="text-sm text-[var(--muted)]">Carregando...</p>
        ) : pedidos.length === 0 ? (
          <div className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-8 text-center text-[var(--muted)]">
            Nenhum pedido ainda. Clique em &quot;Atualizar&quot; pra puxar os pedidos recentes da sua conta Mercado Livre.
          </div>
        ) : (
          <div className="space-y-3">
            {pedidos.map((pedido) => (
              <article key={pedido.id} className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[var(--foreground)]">
                      {pedido.comprador_nome ?? "Comprador não identificado"}
                      {pedido.comprador_cidade && (
                        <span className="text-neutral-500"> · {pedido.comprador_cidade}{pedido.comprador_uf ? `/${pedido.comprador_uf}` : ""}</span>
                      )}
                    </p>
                    <p className="mt-0.5 text-xs text-neutral-500">
                      Pedido {pedido.marketplace_numero} · {formatDateTime(pedido.criado_em_ml)}
                    </p>
                  </div>
                  {pedido.status_ml && (
                    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-sky-100 px-2 py-1 text-[11px] font-medium text-sky-800 dark:bg-sky-950/40 dark:text-sky-300">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                      {pedido.status_ml}
                    </span>
                  )}
                </div>

                <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                  <div>
                    <dt className="text-xs text-neutral-500">Produto</dt>
                    <dd className="font-medium">
                      {pedido.itens.length > 1 ? `${pedido.itens.length} itens` : pedido.itens[0]?.nome_produto ?? "—"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-500">Variação</dt>
                    <dd>{pedido.itens.length > 1 ? "—" : pedido.itens[0]?.tamanho ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-500">Quantidade</dt>
                    <dd>{pedido.itens.reduce((soma, it) => soma + it.quantidade, 0)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-500">Valor</dt>
                    <dd className="font-medium">{formatMoney(pedido.valor_total)}</dd>
                  </div>
                </dl>

                {pedido.itens.length > 1 && (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {pedido.itens.map((it, idx) => (
                      <li
                        key={idx}
                        className="rounded-lg bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                      >
                        {it.nome_produto ?? it.sku} · {it.tamanho ?? "—"} × {it.quantidade}
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-2.5 flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:justify-end">
                  <button
                    type="button"
                    onClick={() => imprimir(pedido)}
                    disabled={imprimindoId === pedido.id}
                    className={cn(
                      "w-full rounded-md px-2.5 py-1.5 text-[11px] font-semibold shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto",
                      "bg-emerald-600 text-white hover:bg-emerald-700"
                    )}
                  >
                    {imprimindoId === pedido.id ? "Gerando..." : pedido.tem_etiqueta ? "Imprimir etiqueta" : "Buscar e imprimir etiqueta"}
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
