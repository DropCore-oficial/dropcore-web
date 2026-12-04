"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { FornecedorNav } from "../FornecedorNav";
import { IconClipboard, IconClock, IconBox, IconPackage, IconArrowRight, IconCheck, IconX, IconAjuste } from "@/components/seller/Icons";
import { useDragScroll } from "@/lib/useDragScroll";
import { useVisibilityAwareInterval } from "@/lib/useVisibilityAwareInterval";
import { PedidoCardSkeleton } from "@/components/ui/Skeleton";
import {
  DANGER_PREMIUM_SURFACE,
  DANGER_PREMIUM_TEXT_PRIMARY,
  SUCCESS_PREMIUM_SURFACE,
  SUCCESS_PREMIUM_TEXT_PRIMARY,
} from "@/lib/semanticPremium";
import { AMBER_PREMIUM_TEXT_PRIMARY } from "@/lib/amberPremium";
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
  status_envio_ml: string | null;
  comprador_nome: string | null;
  comprador_cidade: string | null;
  comprador_uf: string | null;
  valor_total: number | null;
  itens: ItemPedidoMl[];
  tem_etiqueta: boolean;
  etiqueta_tentada: boolean;
  etiqueta_impressa: boolean;
  /** ML devolveu causa "invoice_pending" na última tentativa de etiqueta — falta o
   * fornecedor emitir a nota fiscal, não é fila/capacidade de transportadora (achado
   * 2026-12-04). Ação, não espera — o ML pode cancelar o pedido se a NF nunca sair. */
  nota_fiscal_pendente: boolean;
  criado_em_ml: string | null;
};

// Mesma escala compacta de botão/badge/aba do resto do sistema (ver skill dropcore-layout).
const btnPrimaryCompactClass =
  "rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60";

// Abas de status — vocabulário do PRÓPRIO Mercado Livre (status_envio_ml do shipment +
// status_ml do pedido), não o ciclo de vida que a DropCore controla pro pedido de seller
// (não existe repasse/SLA aqui). Classificação de verdade fica em `classificarAba`.
const ABAS = [
  { key: "todos", label: "Todos", Icon: IconClipboard },
  { key: "buffer", label: "Buffer", Icon: IconClock },
  { key: "nota_fiscal", label: "Nota fiscal pendente", Icon: IconAjuste },
  { key: "pra_enviar", label: "Pra enviar", Icon: IconBox },
  { key: "para_retirar", label: "Para retirar", Icon: IconPackage },
  { key: "enviado", label: "Enviado", Icon: IconArrowRight },
  { key: "entregue", label: "Entregue", Icon: IconCheck },
  { key: "cancelado", label: "Cancelado", Icon: IconX },
] as const;
type AbaKey = (typeof ABAS)[number]["key"];

// Cor do badge de status segue a aba já classificada (mesmo racional de `STATUS_PILL` na
// página normal de Pedidos) — sem isso todo badge saía igual (sky fixo), perdendo a
// sinalização visual de cancelado/entregue/etc.
const ABA_BADGE_CLASS: Record<AbaKey, string> = {
  todos: "bg-neutral-100 text-[var(--muted)] dark:bg-neutral-800",
  buffer: "bg-violet-100 text-violet-900 dark:bg-violet-950/40 dark:text-violet-300",
  nota_fiscal: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
  pra_enviar: cn(AMBER_PREMIUM_TEXT_PRIMARY, "bg-[#fffbeb] dark:bg-amber-950/50"),
  para_retirar: cn(AMBER_PREMIUM_TEXT_PRIMARY, "bg-[#fffbeb] dark:bg-amber-950/50"),
  enviado: "bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300",
  entregue: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300",
  cancelado: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
};

const ML_BUFFER_TEXT_PRIMARY = "text-violet-900 dark:text-violet-300";
const NOTA_FISCAL_TEXT_PRIMARY = "text-red-800 dark:text-red-300";

const PAGE_SIZE_OPCOES = [20, 50, 100, 300] as const;

/** Números de página com reticências pra não estourar a barra quando há muitas páginas
 * (mesmo helper de `web/app/fornecedor/pedidos/page.tsx`). */
function getPageNumbers(current: number, total: number): (number | "...")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: (number | "...")[] = [1];
  if (current > 3) pages.push("...");
  for (let p = Math.max(2, current - 1); p <= Math.min(total - 1, current + 1); p++) pages.push(p);
  if (current < total - 2) pages.push("...");
  pages.push(total);
  return pages;
}

function formatMoney(v: number | null): string {
  return (v ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

// Status cru do shipment no Mercado Livre (inglês, vocabulário interno da API) — traduzido
// pro badge, igual o resto do sistema nunca mostra jargão de API cru na tela.
const LABEL_STATUS_ENVIO: Record<string, string> = {
  pending: "Aguardando o Mercado Livre",
  handling: "Em preparação",
  ready_to_ship: "Pronto pra enviar",
  shipped: "Enviado",
  delivered: "Entregue",
  not_delivered: "Não entregue",
  cancelled: "Cancelado",
};

function labelStatusEnvio(s: string | null): string | null {
  if (!s) return null;
  return LABEL_STATUS_ENVIO[s] ?? s;
}

const LABEL_STATUS_PEDIDO: Record<string, string> = {
  confirmed: "Confirmado",
  payment_required: "Aguardando pagamento",
  payment_in_process: "Pagamento em processamento",
  paid: "Pago",
  partially_paid: "Parcialmente pago",
  partially_refunded: "Parcialmente reembolsado",
  pending_cancel: "Cancelamento em andamento",
  cancelled: "Cancelado",
  invalid: "Inválido",
};

function labelStatusPedido(s: string | null): string {
  if (!s) return "—";
  return LABEL_STATUS_PEDIDO[s] ?? s;
}

/** Classifica 1 pedido numa aba — pedido CANCELADO no Mercado Livre sempre vai pra
 * "Cancelado" independente do status do envio (achado ao vivo: 18 pedidos do Djulios têm
 * status_ml="cancelled" com status_envio_ml="delivered" — cancelamento depois da entrega —
 * e ficavam escondidos em "Entregue", o que é enganoso: o pedido está cancelado, é isso que
 * importa operacionalmente). Pra pedido ainda não despachado, "Buffer"/"Pra enviar"/"Para
 * retirar" espelha a mesma distinção da tela normal de Pedidos (etiqueta liberada pelo ML?
 * já imprimiu?) — reemitir a etiqueta continua liberado nas 3, até o pedido virar "Enviado"
 * de verdade (achado 2026-12-02, pedido do Sr Stark: igual já funciona na tela normal). */
function classificarAba(p: PedidoMl): AbaKey {
  if (p.status_ml === "cancelled") return "cancelado";
  const s = p.status_envio_ml;
  if (s === "shipped") return "enviado";
  if (s === "delivered") return "entregue";
  if (s === "not_delivered" || s === "cancelled") return "cancelado";
  // pending, handling, ready_to_ship, ou null (sem envio criado ainda) — ainda não despachado
  if (!p.tem_etiqueta) return p.nota_fiscal_pendente ? "nota_fiscal" : "buffer";
  return p.etiqueta_impressa ? "para_retirar" : "pra_enviar";
}

function dentroDoPeriodo(iso: string | null, periodo: "todos" | "hoje" | "7d" | "30d"): boolean {
  if (periodo === "todos" || !iso) return true;
  const dias = periodo === "hoje" ? 1 : periodo === "7d" ? 7 : 30;
  const limite = Date.now() - dias * 24 * 60 * 60 * 1000;
  return new Date(iso).getTime() >= limite;
}

export default function FornecedorMeusPedidosMlPage() {
  const router = useRouter();
  const [pedidos, setPedidos] = useState<PedidoMl[]>([]);
  const [loading, setLoading] = useState(true);
  const [sincronizando, setSincronizando] = useState(false);
  const [imprimindoId, setImprimindoId] = useState<string | null>(null);
  const [imprimindoLote, setImprimindoLote] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [abaAtiva, setAbaAtiva] = useState<AbaKey>("todos");
  const [periodo, setPeriodo] = useState<"todos" | "hoje" | "7d" | "30d">("30d");
  const [busca, setBusca] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const abasDrag = useDragScroll<HTMLDivElement>();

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

  // `load()` só lê o banco (RPC leve) — não bate na API do Mercado Livre, então não tem
  // custo extra de rodar em background, igual a página normal de Pedidos faz a cada 60s.
  useVisibilityAwareInterval(load, 60_000, sincronizando || imprimindoLote || imprimindoId !== null);

  useEffect(() => {
    setPage(1);
  }, [abaAtiva, periodo, busca]);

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

  async function imprimirSelecionados() {
    if (selectedIds.size === 0) return;
    setImprimindoLote(true);
    setError(null);
    setSuccess(null);
    try {
      const headers = await authHeaders();
      const res = await fetch("/api/fornecedor/meus-pedidos-ml/etiquetas-combinadas", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [...selectedIds] }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error ?? "Erro ao gerar etiquetas.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setSuccess(`Etiqueta(s) de ${selectedIds.size} pedido(s) gerada(s) — confira a nova aba.`);
      setSelectedIds(new Set());
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao imprimir em lote.");
    } finally {
      setImprimindoLote(false);
    }
  }

  const abaContagens = useMemo(() => {
    const porPeriodo = pedidos.filter((p) => dentroDoPeriodo(p.criado_em_ml, periodo));
    const counts: Record<AbaKey, number> = {
      todos: porPeriodo.length,
      buffer: 0,
      nota_fiscal: 0,
      pra_enviar: 0,
      para_retirar: 0,
      enviado: 0,
      entregue: 0,
      cancelado: 0,
    };
    for (const p of porPeriodo) counts[classificarAba(p)]++;
    return counts;
  }, [pedidos, periodo]);

  const filtrados = useMemo(() => {
    const buscaLower = busca.trim().toLowerCase();
    return pedidos.filter((p) => {
      if (!dentroDoPeriodo(p.criado_em_ml, periodo)) return false;
      if (abaAtiva !== "todos" && classificarAba(p) !== abaAtiva) return false;
      if (buscaLower && !(p.comprador_nome ?? "").toLowerCase().includes(buscaLower)) return false;
      return true;
    });
  }, [pedidos, abaAtiva, periodo, busca]);

  const totalPaginas = Math.max(1, Math.ceil(filtrados.length / pageSize));
  const paginaAtual = filtrados.slice((page - 1) * pageSize, page * pageSize);

  const todosSelecionadosNaPagina = paginaAtual.length > 0 && paginaAtual.every((p) => selectedIds.has(p.id));
  function alternarSelecionarTodos() {
    setSelectedIds((prev) => {
      if (paginaAtual.length > 0 && paginaAtual.every((p) => prev.has(p.id))) {
        const next = new Set(prev);
        for (const p of paginaAtual) next.delete(p.id);
        return next;
      }
      const next = new Set(prev);
      for (const p of paginaAtual) next.add(p.id);
      return next;
    });
  }
  function toggleSelecionado(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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
            <button type="button" onClick={sincronizar} disabled={sincronizando} className={btnPrimaryCompactClass}>
              {sincronizando ? "Atualizando..." : "Atualizar"}
            </button>
          </div>
        </header>

        {error && (
          <div className={cn(DANGER_PREMIUM_SURFACE, DANGER_PREMIUM_TEXT_PRIMARY, "rounded-2xl px-4 py-3 text-sm")}>{error}</div>
        )}
        {success && (
          <div className={cn(SUCCESS_PREMIUM_SURFACE, SUCCESS_PREMIUM_TEXT_PRIMARY, "rounded-2xl px-4 py-3 text-sm")}>{success}</div>
        )}

        <div
          ref={abasDrag.ref}
          onPointerDown={abasDrag.onPointerDown}
          onClickCapture={abasDrag.onClickCapture}
          className="dropcore-tabs-scroll flex items-center gap-5 overflow-x-auto border-b border-[var(--card-border)] px-1"
        >
          {ABAS.map((aba) => {
            const ativo = abaAtiva === aba.key;
            return (
              <button
                key={aba.key}
                type="button"
                onClick={() => setAbaAtiva(aba.key)}
                className={cn(
                  "-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 pb-2.5 pt-1 text-sm font-medium transition-colors",
                  ativo
                    ? "border-emerald-500 text-emerald-600 dark:text-emerald-400"
                    : "border-transparent text-[var(--muted)] hover:text-[var(--foreground)]"
                )}
              >
                <aba.Icon className="h-4 w-4 shrink-0" />
                {aba.label} <span className="whitespace-nowrap">(<span className="inline-block min-w-[2ch] text-right tabular-nums">{abaContagens[aba.key]}</span>)</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-xs">
            <svg className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              type="text"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar por comprador..."
              aria-label="Buscar por comprador"
              className="w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] py-1.5 pl-8 pr-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            />
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1">
            {([
              { key: "todos", label: "Tudo" },
              { key: "hoje", label: "Hoje" },
              { key: "7d", label: "7 dias" },
              { key: "30d", label: "30 dias" },
            ] as const).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setPeriodo(opt.key)}
                className={cn(
                  "rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors",
                  periodo === opt.key
                    ? "bg-emerald-600 text-white shadow-sm"
                    : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {!loading && paginaAtual.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-3">
            <label className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--foreground)]">
              <input
                type="checkbox"
                checked={todosSelecionadosNaPagina}
                onChange={alternarSelecionarTodos}
                className="rounded border-neutral-300 dark:border-neutral-600"
              />
              Selecionar todos desta página ({paginaAtual.length})
            </label>
            {selectedIds.size > 0 && (
              <button type="button" onClick={imprimirSelecionados} disabled={imprimindoLote} className={btnPrimaryCompactClass}>
                {imprimindoLote ? "Gerando..." : `Imprimir etiqueta (${selectedIds.size})`}
              </button>
            )}
          </div>
        )}

        {loading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <PedidoCardSkeleton key={i} withCheckbox fields={4} />
            ))}
          </div>
        ) : filtrados.length === 0 ? (
          <div className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] py-16 text-center">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-neutral-100 text-neutral-400 dark:bg-neutral-800 dark:text-neutral-500">
              <IconClipboard className="h-7 w-7" />
            </div>
            <p className="text-sm font-medium text-neutral-600 dark:text-neutral-400">
              {pedidos.length === 0 ? "Nenhum pedido ainda" : "Nenhum pedido nessa aba/filtro"}
            </p>
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-500">
              {pedidos.length === 0
                ? 'Clique em "Atualizar" pra puxar os pedidos recentes da sua conta Mercado Livre.'
                : "Troque a aba ou o período pra ver outros pedidos."}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {paginaAtual.map((pedido) => {
              const aba = classificarAba(pedido);
              const podeEntrarNoLote = aba === "pra_enviar" || aba === "para_retirar";
              return (
              <article key={pedido.id} className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(pedido.id)}
                      onChange={() => toggleSelecionado(pedido.id)}
                      disabled={!podeEntrarNoLote}
                      aria-label={`Selecionar pedido ${pedido.marketplace_numero}`}
                      title={podeEntrarNoLote ? "Incluir no lote" : "Só pedidos com etiqueta disponível (Pra enviar / Para retirar) entram no lote"}
                      className="mt-1 shrink-0 rounded border-neutral-300 disabled:cursor-not-allowed dark:border-neutral-600"
                    />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-[var(--foreground)]">
                        {pedido.itens.length > 1 ? `${pedido.itens.length} itens` : pedido.itens[0]?.nome_produto ?? "Produto"}
                      </p>
                      <p className="mt-0.5 text-xs text-neutral-500">{formatDateTime(pedido.criado_em_ml)}</p>
                    </div>
                  </div>
                  <span className={cn("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium", ABA_BADGE_CLASS[aba])}>
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                    {aba === "nota_fiscal"
                      ? "Nota fiscal pendente"
                      : pedido.status_envio_ml
                        ? labelStatusEnvio(pedido.status_envio_ml)
                        : labelStatusPedido(pedido.status_ml)}
                  </span>
                </div>

                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 pl-[26px] text-sm">
                  <div>
                    <dt className="text-xs text-neutral-500">Variação</dt>
                    <dd>{pedido.itens.length > 1 ? `${pedido.itens.length} variantes` : pedido.itens[0]?.tamanho ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-500">Valor</dt>
                    <dd className="font-medium">{formatMoney(pedido.valor_total)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-500">Quantidade</dt>
                    <dd>{pedido.itens.reduce((soma, it) => soma + it.quantidade, 0)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-500">Status pedido</dt>
                    <dd>{labelStatusPedido(pedido.status_ml)}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-xs text-neutral-500">Pedido marketplace</dt>
                    <dd className="font-mono text-xs">{pedido.marketplace_numero}</dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-xs text-neutral-500">Cliente / Destino</dt>
                    <dd>
                      {pedido.comprador_nome ?? "—"}
                      {pedido.comprador_cidade && ` · ${pedido.comprador_cidade}${pedido.comprador_uf ? `/${pedido.comprador_uf}` : ""}`}
                    </dd>
                  </div>
                </dl>

                {pedido.itens.length > 1 && (
                  <ul className="mt-2 flex flex-wrap gap-1.5 pl-[26px]">
                    {pedido.itens.map((it, idx) => (
                      <li
                        key={idx}
                        title={it.sku ?? undefined}
                        className="rounded-lg bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                      >
                        {it.nome_produto ?? it.sku} · {it.tamanho ?? "—"} × {it.quantidade}
                      </li>
                    ))}
                  </ul>
                )}

                {aba === "buffer" && (
                  <div
                    role="status"
                    className="relative mt-3 overflow-hidden rounded-xl border border-violet-500/40 bg-transparent dark:border-violet-400/45"
                  >
                    <div
                      aria-hidden
                      className="pointer-events-none absolute left-0 top-4 bottom-4 w-1 rounded-r-full bg-violet-500/70 dark:bg-violet-400/70"
                    />
                    <div className="pl-4 pr-3 py-3 sm:pl-5 sm:pr-4 sm:py-3.5">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-violet-500/35 bg-violet-500/10 dark:border-violet-400/40 dark:bg-violet-500/12">
                          <svg
                            className={cn(ML_BUFFER_TEXT_PRIMARY, "h-5 w-5")}
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden
                          >
                            <circle cx="12" cy="12" r="10" />
                            <line x1="12" y1="8" x2="12" y2="12" />
                            <line x1="12" y1="16" x2="12.01" y2="16" />
                          </svg>
                        </span>
                        <div className="min-w-0">
                          <p className={cn(ML_BUFFER_TEXT_PRIMARY, "text-base font-bold leading-snug tracking-tight")}>
                            Aguardando o Mercado Livre liberar a etiqueta
                          </p>
                          <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                            Buffer automático do próprio ML (capacidade de transportadora) — não é um problema seu,
                            só precisa esperar o ML liberar pra conseguir imprimir.
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {aba === "nota_fiscal" && (
                  <div
                    role="status"
                    className="relative mt-3 overflow-hidden rounded-xl border border-red-500/40 bg-transparent dark:border-red-400/45"
                  >
                    <div
                      aria-hidden
                      className="pointer-events-none absolute left-0 top-4 bottom-4 w-1 rounded-r-full bg-red-500/70 dark:bg-red-400/70"
                    />
                    <div className="pl-4 pr-3 py-3 sm:pl-5 sm:pr-4 sm:py-3.5">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-red-500/35 bg-red-500/10 dark:border-red-400/40 dark:bg-red-500/12">
                          <svg
                            className={cn(NOTA_FISCAL_TEXT_PRIMARY, "h-5 w-5")}
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden
                          >
                            <circle cx="12" cy="12" r="10" />
                            <line x1="12" y1="8" x2="12" y2="12" />
                            <line x1="12" y1="16" x2="12.01" y2="16" />
                          </svg>
                        </span>
                        <div className="min-w-0">
                          <p className={cn(NOTA_FISCAL_TEXT_PRIMARY, "text-base font-bold leading-snug tracking-tight")}>
                            Falta emitir nota fiscal
                          </p>
                          <p className="mt-1 text-xs leading-relaxed text-neutral-600 dark:text-neutral-300">
                            O Mercado Livre não libera a etiqueta sem a nota fiscal dessa venda — emita a NF no seu
                            sistema/ERP. Isso não resolve sozinho esperando: se a nota fiscal nunca sair, o próprio
                            ML cancela o pedido.
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <div className="mt-2.5 flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:justify-end">
                  <button
                    type="button"
                    onClick={() => imprimir(pedido)}
                    disabled={imprimindoId === pedido.id}
                    className={cn("w-full sm:w-auto", btnPrimaryCompactClass)}
                  >
                    {imprimindoId === pedido.id ? "Gerando..." : pedido.tem_etiqueta ? "Imprimir etiqueta" : "Buscar e imprimir etiqueta"}
                  </button>
                </div>
              </article>
              );
            })}
          </div>
        )}

        {!loading && filtrados.length > 0 && (
          <div className="flex flex-col items-center gap-2 pt-1 sm:flex-row sm:justify-between">
            <p className="text-xs text-[var(--muted)]">
              Total <span className="font-semibold text-[var(--foreground)]">{filtrados.length}</span> pedido{filtrados.length !== 1 ? "s" : ""}
            </p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                aria-label="Página anterior"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
              {getPageNumbers(page, totalPaginas).map((p, idx) =>
                p === "..." ? (
                  <span key={`ellipsis-${idx}`} className="px-1 text-xs text-[var(--muted)]">
                    …
                  </span>
                ) : (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPage(p)}
                    aria-current={p === page ? "page" : undefined}
                    className={cn(
                      "flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold transition-colors",
                      p === page
                        ? "bg-emerald-600 text-white"
                        : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                    )}
                  >
                    {p}
                  </button>
                )
              )}
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPaginas, p + 1))}
                disabled={page >= totalPaginas}
                aria-label="Próxima página"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>
              <div className="relative ml-1.5 shrink-0">
                <div
                  aria-hidden
                  className="pointer-events-none flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)]"
                >
                  {pageSize}/página
                  <svg className="h-3.5 w-3.5 shrink-0 opacity-70" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </div>
                <select
                  aria-label="Itens por página"
                  value={pageSize}
                  onChange={(e) => {
                    setPage(1);
                    setPageSize(Number(e.target.value));
                  }}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                >
                  {PAGE_SIZE_OPCOES.map((n) => (
                    <option key={n} value={n}>{n}/página</option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
