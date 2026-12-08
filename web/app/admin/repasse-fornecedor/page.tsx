"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { PlanLimitsBadge } from "@/components/PlanLimitsBadge";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { AMBER_PREMIUM_SHELL, AMBER_PREMIUM_SURFACE, AMBER_PREMIUM_TEXT_PRIMARY, AMBER_PREMIUM_TEXT_SOFT } from "@/lib/amberPremium";
import {
  SUCCESS_PREMIUM_SURFACE,
  SUCCESS_PREMIUM_TEXT_PRIMARY,
  DANGER_PREMIUM_SURFACE,
  DANGER_PREMIUM_TEXT_PRIMARY,
  INFO_PREMIUM_SURFACE,
  INFO_PREMIUM_TEXT_PRIMARY,
  INFO_PREMIUM_TEXT_SOFT,
} from "@/lib/semanticPremium";
import { cn } from "@/lib/utils";
import { proximosCiclos, ciclosAnteriores } from "@/lib/cicloRepasse";
import { MODAL_OVERLAY_CLASS, MODAL_PANEL_CLASS, MODAL_PANEL_BODY_CLASS } from "@/lib/modalOverlay";

type PreviewItem = {
  fornecedor_id: string;
  fornecedor_nome: string;
  valor_fornecedor: number;
  valor_bruto_fornecedor?: number;
  valor_fulfillment_dropcore?: number;
  valor_dropcore: number;
};

type Preview = {
  ciclo_repasse: string;
  ready_statuses?: string[];
  ja_fechado: boolean;
  fechado_em: string | null;
  entries_count: number;
  total_count?: number;
  status_counts?: Record<string, number>;
  debitos_count: number;
  fornecedores_cadastro_pendente?: string[];
  por_fornecedor: PreviewItem[];
  total_fornecedores: number;
  total_dropcore: number;
  total_fulfillment_dropcore?: number;
};
type FutureCyclePreview = {
  ciclo_repasse: string;
  entries_count: number;
  total_fornecedores: number;
  total_dropcore: number;
};

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function formatDate(s: string) {
  if (!s) return "—";
  const d = s.includes("T") ? new Date(s) : new Date(s + "T12:00:00");
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function formatCiclo(s: string) {
  if (!s) return "—";
  // Força horário do meio-dia para evitar problema de fuso deslocar o dia
  const d = new Date(s + "T12:00:00");
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short", year: "numeric" });
}

export default function RepasseFornecedorPage() {
  const router = useRouter();
  const [ciclo, setCiclo] = useState(() => proximosCiclos(8)[0]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [semPermissao, setSemPermissao] = useState(false);
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [cicloBuscado, setCicloBuscado] = useState<string | null>(null);
  const [futureCycles, setFutureCycles] = useState<FutureCyclePreview[]>([]);
  const [pastCycles, setPastCycles] = useState<FutureCyclePreview[]>([]);
  const [showComoFunciona, setShowComoFunciona] = useState(false);
  const [showMaisOpcoes, setShowMaisOpcoes] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const proximasOpcoes = proximosCiclos(8);
  const ultimasOpcoes = ciclosAnteriores(8);

  async function loadPreview(cicloStr: string) {
    setLoading(true);
    setError(null);
    setSemPermissao(false);
    setMessage(null);
    setPreview(null);
    setCicloBuscado(cicloStr);
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) { router.replace("/login"); return; }
      const res = await fetch(
        `/api/org/financial/repasse-semanal?ciclo_repasse=${encodeURIComponent(cicloStr)}`,
        { headers: { Authorization: `Bearer ${session.access_token}` } }
      );
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 403) { setSemPermissao(true); } else { setError(data?.error || "Erro ao carregar."); }
        return;
      }
      setPreview(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Erro");
    } finally {
      setLoading(false);
    }
  }

  async function loadFutureCycles() {
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) return;
      const ciclos = proximosCiclos(4);
      const results = await Promise.all(
        ciclos.map(async (c) => {
          const res = await fetch(`/api/org/financial/repasse-semanal?ciclo_repasse=${encodeURIComponent(c)}`, {
            headers: { Authorization: `Bearer ${session.access_token}` },
          });
          if (!res.ok) return null;
          const data = (await res.json()) as Preview;
          return {
            ciclo_repasse: c,
            entries_count: data.entries_count ?? 0,
            total_fornecedores: data.total_fornecedores ?? 0,
            total_dropcore: data.total_dropcore ?? 0,
          } satisfies FutureCyclePreview;
        })
      );
      setFutureCycles(results.filter((x): x is FutureCyclePreview => Boolean(x)));
    } catch {
      setFutureCycles([]);
    }
  }

  /** Carrega preview das semanas anteriores e devolve a lista (mais recente primeiro). */
  async function loadPastCycles(): Promise<FutureCyclePreview[]> {
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) return [];
      const results = await Promise.all(
        ultimasOpcoes.map(async (c) => {
          const res = await fetch(`/api/org/financial/repasse-semanal?ciclo_repasse=${encodeURIComponent(c)}`, {
            headers: { Authorization: `Bearer ${session.access_token}` },
          });
          if (!res.ok) return null;
          const data = (await res.json()) as Preview;
          return {
            ciclo_repasse: c,
            entries_count: data.entries_count ?? 0,
            total_fornecedores: data.total_fornecedores ?? 0,
            total_dropcore: data.total_dropcore ?? 0,
          } satisfies FutureCyclePreview;
        })
      );
      const list = results.filter((x): x is FutureCyclePreview => Boolean(x));
      setPastCycles(list);
      return list;
    } catch {
      setPastCycles([]);
      return [];
    }
  }

  useEffect(() => {
    (async () => {
      // ultimasOpcoes vem do mais recente pro mais antigo; o ciclo mais antigo com
      // pendências é o que precisa de ação — não o "próximo" cronológico, que é o
      // que ficava pré-selecionado e causava fechamento por engano do ciclo errado.
      setLoading(true);
      const past = await loadPastCycles();
      const maisAntigoPendente = [...past].reverse().find((c) => c.entries_count > 0);
      if (maisAntigoPendente) {
        setCiclo(maisAntigoPendente.ciclo_repasse);
        setShowMaisOpcoes(true);
        loadPreview(maisAntigoPendente.ciclo_repasse);
      } else {
        loadPreview(ciclo);
      }
      loadFutureCycles();
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function fecharRepasse() {
    if (!preview || preview.entries_count === 0) return;
    if ((preview.fornecedores_cadastro_pendente?.length ?? 0) > 0) {
      setMessage({
        type: "err",
        text: "Existem fornecedores com cadastro incompleto neste ciclo. Peça para completarem o cadastro antes de fechar o repasse.",
      });
      return;
    }
    setClosing(true);
    setMessage(null);
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) return;
      const res = await fetch("/api/org/financial/repasse-semanal", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ ciclo_repasse: ciclo }),
      });
      const json = await res.json();
      if (res.ok) {
        setMessage({
          type: "ok",
          text: `Repasse fechado com sucesso! ${json.ledger_atualizados ?? 0} pedido(s) marcado(s) como PAGO. Fornecedores: ${BRL.format(json.total_fornecedores ?? 0)} · DropCore: ${BRL.format(json.total_dropcore ?? 0)}.`,
        });
        loadPreview(ciclo);
        loadFutureCycles();
      } else {
        setMessage({ type: "err", text: json?.error || "Erro ao fechar repasse." });
      }
    } catch (e) {
      setMessage({ type: "err", text: e instanceof Error ? e.message : "Erro" });
    } finally {
      setClosing(false);
    }
  }

  function selectCiclo(val: string) {
    setCiclo(val);
    loadPreview(val);
  }

  if (semPermissao) {
    return (
      <div className="bg-[var(--background)] text-[var(--foreground)] app-bg pt-4 sm:pt-6 pb-10 md:pb-12">
        <div className="dropcore-shell-6xl">
          <div className={cn(DANGER_PREMIUM_SURFACE, DANGER_PREMIUM_TEXT_PRIMARY, "rounded-xl px-4 py-3 text-sm")}>
            Sem permissão para essa ação.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-[var(--background)] text-[var(--foreground)] app-bg pt-4 sm:pt-6 pb-10 md:pb-12">
      <div className="dropcore-shell-6xl space-y-6">

        <AdminPageHeader
          eyebrow="Financeiro"
          title="Repasse ao fornecedor"
          titleExtra={<PlanLimitsBadge />}
          subtitle="Feche o ciclo semanal para marcar pedidos como pagos."
        />

        {/* Como funciona (colapsado por padrão) */}
        <div className={cn(INFO_PREMIUM_SURFACE, "rounded-2xl overflow-hidden")}>
          <button
            type="button"
            onClick={() => setShowComoFunciona((v) => !v)}
            className={cn("w-full flex items-center justify-between px-4 py-2.5 text-xs font-medium", INFO_PREMIUM_TEXT_PRIMARY)}
          >
            Como funciona o ciclo
            <span className="text-[var(--muted)]">{showComoFunciona ? "▲" : "▼"}</span>
          </button>
          {showComoFunciona && (
            <div className={cn("px-4 pb-3 text-xs leading-relaxed", INFO_PREMIUM_TEXT_SOFT)}>
              Esta tela trabalha com o <span className="font-medium">financeiro (ledger)</span>, não com a lista de pedidos.
              Um pedido só aparece aqui quando o lançamento do ciclo está <span className="font-medium">pronto para repasse</span>
              (status <span className="font-medium">ENTREGUE</span> ou <span className="font-medium">AGUARDANDO_REPASSE</span>)
              e com o <span className="font-medium">ciclo de repasse</span> igual à terça-feira selecionada.
              Ao fechar, o sistema marca esses lançamentos como <span className="font-medium">PAGO</span> e gera o “A pagar aos fornecedores”.
            </div>
          )}
        </div>

        {/* Seletor de ciclo */}
        <div className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] shadow-sm overflow-hidden">
          <div className="px-4 pt-4 pb-3 border-b border-[var(--card-border)]">
            <p className="text-xs font-semibold text-[var(--muted)] uppercase tracking-wide mb-3">Selecione o ciclo (terça-feira)</p>
            <div className="space-y-3">
              <div>
                <p className="text-[11px] text-[var(--muted)] mb-2">Próximas semanas</p>
                <div className="flex flex-wrap gap-2">
                  {proximasOpcoes.map((s) => {
                    const cyclePreview = futureCycles.find((f) => f.ciclo_repasse === s);
                    const selected = ciclo === s;
                    return (
                      <button
                        key={s}
                        onClick={() => selectCiclo(s)}
                        className={cn(
                          "flex flex-col items-start rounded-xl border px-3 py-1.5 text-xs transition-colors",
                          selected
                            ? "border-emerald-400 dark:border-emerald-700 bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-semibold"
                            : "border-[var(--card-border)] text-[var(--muted)] hover:border-[var(--muted)] hover:text-[var(--foreground)]"
                        )}
                      >
                        <span>{formatCiclo(s)}</span>
                        {cyclePreview && cyclePreview.entries_count > 0 && (
                          <span className={cn("text-[10px] tabular-nums font-normal", selected ? "text-emerald-700/80 dark:text-emerald-300/80" : "text-[var(--muted)]")}>
                            {cyclePreview.entries_count} ped. · {BRL.format(cyclePreview.total_fornecedores)}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowMaisOpcoes((v) => !v)}
                className="text-[11px] text-[var(--muted)] hover:text-[var(--foreground)] underline underline-offset-2"
              >
                {showMaisOpcoes ? "Ocultar ciclos anteriores" : "Ver ciclos anteriores ou escolher outra data"}
              </button>

              {showMaisOpcoes && (
                <div className="space-y-3 pt-1">
                  <div>
                    <p className="text-[11px] text-[var(--muted)] mb-2">Semanas anteriores</p>
                    <div className="flex flex-wrap gap-2">
                      {ultimasOpcoes.map((s) => {
                        const cyclePreview = pastCycles.find((f) => f.ciclo_repasse === s);
                        const selected = ciclo === s;
                        const pendente = (cyclePreview?.entries_count ?? 0) > 0;
                        return (
                          <button
                            key={s}
                            onClick={() => selectCiclo(s)}
                            className={cn(
                              "flex flex-col items-start rounded-xl border px-3 py-1.5 text-xs transition-colors",
                              selected
                                ? "border-emerald-400 dark:border-emerald-700 bg-emerald-100 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-semibold"
                                : pendente
                                ? cn(AMBER_PREMIUM_SHELL, AMBER_PREMIUM_TEXT_PRIMARY)
                                : "border-[var(--card-border)] text-[var(--muted)] hover:border-[var(--muted)] hover:text-[var(--foreground)]"
                            )}
                          >
                            <span>{formatCiclo(s)}</span>
                            {cyclePreview && cyclePreview.entries_count > 0 && (
                              <span className={cn("text-[10px] tabular-nums font-normal", selected ? "text-emerald-700/80 dark:text-emerald-300/80" : AMBER_PREMIUM_TEXT_SOFT)}>
                                {cyclePreview.entries_count} ped. · {BRL.format(cyclePreview.total_fornecedores)}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <p className="text-[11px] text-[var(--muted)]">Ou escolha manualmente:</p>
                    <input
                      type="date"
                      value={ciclo}
                      onChange={(e) => { setCiclo(e.target.value.slice(0, 10)); }}
                      onBlur={(e) => loadPreview(e.target.value.slice(0, 10))}
                      className="rounded-lg border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] text-xs px-2 py-1.5 focus:outline-none focus:border-[var(--muted)]"
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Resultado */}
          <div className="px-4 py-4">
            {loading ? (
              <p className="text-sm text-[var(--muted)] text-center py-4">Carregando...</p>
            ) : error ? (
              <p className={cn("text-sm py-2", DANGER_PREMIUM_TEXT_PRIMARY)}>{error}</p>
            ) : preview && cicloBuscado ? (
              <div className="space-y-4">

                {/* Status do ciclo */}
                {preview.ja_fechado && (
                  <div className={cn(AMBER_PREMIUM_SURFACE, AMBER_PREMIUM_TEXT_PRIMARY, "rounded-xl px-3 py-2.5 text-xs")}>
                    {preview.entries_count > 0
                      ? <>Ciclo já fechado em {formatDate(preview.fechado_em ?? "")}. Há <strong>{preview.entries_count} novo(s) pedido(s)</strong> que ainda não foram repassados.</>
                      : <>Ciclo fechado em {formatDate(preview.fechado_em ?? "")}. Não há novos pedidos para repassar.</>
                    }
                  </div>
                )}

                {preview.entries_count === 0 && !preview.ja_fechado ? (
                  <div className="text-center py-6 space-y-2">
                    <p className="text-3xl">📭</p>
                    <p className="text-sm text-[var(--muted)] font-medium">Nenhum pedido neste ciclo</p>
                    <p className="text-xs text-[var(--muted)] max-w-md mx-auto">
                      Isso significa: neste ciclo ({formatCiclo(cicloBuscado)}) não há lançamentos do ledger prontos para repasse
                      (<span className="text-[var(--muted)]">ENTREGUE</span> ou <span className="text-[var(--muted)]">AGUARDANDO_REPASSE</span>).
                    </p>

                    {(preview.total_count ?? 0) > 0 && preview.status_counts && (
                      <div className="mt-4 mx-auto max-w-md text-left rounded-xl border border-[var(--card-border)] bg-[var(--card)] px-3 py-3">
                        <p className="text-[11px] font-semibold text-[var(--muted)] uppercase tracking-wide mb-2">Diagnóstico do ciclo</p>
                        <div className="grid grid-cols-2 gap-2 text-xs text-[var(--foreground)]">
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-[var(--muted)]">Total no ciclo</span>
                            <span className="font-semibold tabular-nums">{preview.total_count}</span>
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-[var(--muted)]">Prontos p/ repasse</span>
                            <span className="font-semibold tabular-nums">{preview.entries_count}</span>
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-[var(--muted)]">BLOQUEADO</span>
                            <span className="font-semibold tabular-nums">{preview.status_counts.BLOQUEADO ?? 0}</span>
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-[var(--muted)]">AGUARDANDO_REPASSE</span>
                            <span className="font-semibold tabular-nums">{preview.status_counts.AGUARDANDO_REPASSE ?? 0}</span>
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-[var(--muted)]">ENTREGUE</span>
                            <span className="font-semibold tabular-nums">{preview.status_counts.ENTREGUE ?? 0}</span>
                          </div>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-[var(--muted)]">PAGO</span>
                            <span className="font-semibold tabular-nums">{preview.status_counts.PAGO ?? 0}</span>
                          </div>
                        </div>
                        <p className="mt-2 text-[11px] text-[var(--muted)]">
                          Se estiver tudo em <span className="font-medium">BLOQUEADO</span>, o fornecedor ainda não postou (ou o status financeiro não foi atualizado).
                          Se estiver em <span className="font-medium">PAGO</span>, esse ciclo já foi baixado.
                        </p>
                      </div>
                    )}

                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => router.push("/admin/pedidos")}
                        className="rounded-xl border border-[var(--card-border)] px-3 py-2 text-xs text-[var(--foreground)] hover:border-[var(--muted)]"
                      >
                        Ver pedidos
                      </button>
                      <button
                        type="button"
                        onClick={() => router.push("/admin/pedidos?status=devolucao")}
                        className="rounded-xl border border-[var(--card-border)] px-3 py-2 text-xs text-[var(--foreground)] hover:border-[var(--muted)]"
                      >
                        Bloqueios e devoluções
                      </button>
                      <button
                        type="button"
                        onClick={() => router.push("/admin/a-pagar-fornecedores")}
                        className="rounded-xl border border-[var(--card-border)] px-3 py-2 text-xs text-[var(--foreground)] hover:border-[var(--muted)]"
                      >
                        A pagar fornecedores
                      </button>
                    </div>
                  </div>
                ) : preview.entries_count > 0 ? (
                  <>
                    {/* Resumo */}
                    <div className="grid grid-cols-3 divide-x divide-[var(--card-border)] rounded-xl border border-[var(--card-border)] overflow-hidden">
                      <div className="px-3 py-2.5 text-center">
                        <p className="text-[11px] text-[var(--muted)] mb-0.5">Pedidos</p>
                        <p className="text-lg font-bold text-[var(--foreground)]">{preview.entries_count}</p>
                      </div>
                      <div className="px-3 py-2.5 text-center">
                        <p className="text-[11px] text-[var(--muted)] mb-0.5">Fornecedores</p>
                        <p className="text-base font-bold text-[var(--foreground)] tabular-nums">{BRL.format(preview.total_fornecedores)}</p>
                        {(preview.total_fulfillment_dropcore ?? 0) > 0 && (
                          <p className="text-[10px] text-[var(--muted)] tabular-nums">já com −{BRL.format(preview.total_fulfillment_dropcore ?? 0)} de taxa CD</p>
                        )}
                      </div>
                      <div className="px-3 py-2.5 text-center">
                        <p className="text-[11px] text-[var(--muted)] mb-0.5">DropCore</p>
                        <p className="text-base font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">{BRL.format(preview.total_dropcore)}</p>
                        {(preview.total_fulfillment_dropcore ?? 0) > 0 && (
                          <p className="text-[10px] text-[var(--muted)] tabular-nums">+ taxa CD {BRL.format(preview.total_fulfillment_dropcore ?? 0)}</p>
                        )}
                      </div>
                    </div>

                    {/* Tabela por fornecedor */}
                    <div className="rounded-xl border border-[var(--card-border)] overflow-hidden">
                      <div className="px-3 py-2 border-b border-[var(--card-border)] grid grid-cols-[1fr_auto_auto] gap-3 text-[11px] text-[var(--muted)] font-medium uppercase tracking-wide">
                        <span>Fornecedor</span>
                        <span className="text-right w-28">Valor fornecedor</span>
                        <span className="text-right w-24">DropCore</span>
                      </div>
                      {preview.por_fornecedor.map((row) => (
                        <div key={row.fornecedor_id} className="px-3 py-2.5 border-b border-[var(--card-border)]/40 last:border-0 grid grid-cols-[1fr_auto_auto] gap-3 items-center">
                          <span className="text-sm text-[var(--foreground)] truncate">{row.fornecedor_nome}</span>
                          <span className="text-right w-28">
                            <span className="block text-sm tabular-nums text-[var(--muted)]">{BRL.format(row.valor_fornecedor)}</span>
                            {(row.valor_fulfillment_dropcore ?? 0) > 0 && (
                              <span className="block text-[10px] tabular-nums text-[var(--muted)]/80">
                                {BRL.format(row.valor_bruto_fornecedor ?? row.valor_fornecedor)} − {BRL.format(row.valor_fulfillment_dropcore ?? 0)} CD
                              </span>
                            )}
                          </span>
                          <span className="text-sm tabular-nums text-emerald-700 dark:text-emerald-400 text-right w-24">{BRL.format(row.valor_dropcore)}</span>
                        </div>
                      ))}
                    </div>

                    {preview.debitos_count > 0 && (
                      <p className={cn("text-xs", AMBER_PREMIUM_TEXT_SOFT)}>
                        ⚠ {preview.debitos_count} débito(s) de devolução serão descontados neste repasse.
                      </p>
                    )}
                    {(preview.fornecedores_cadastro_pendente?.length ?? 0) > 0 && (
                      <div className={cn(AMBER_PREMIUM_SURFACE, AMBER_PREMIUM_TEXT_PRIMARY, "rounded-xl px-3 py-2 text-xs")}>
                        <p className="font-semibold mb-1">Cadastro pendente bloqueia fechamento</p>
                        <p>
                          Fornecedores pendentes: {preview.fornecedores_cadastro_pendente!.slice(0, 5).join(", ")}
                          {preview.fornecedores_cadastro_pendente!.length > 5
                            ? ` e mais ${preview.fornecedores_cadastro_pendente!.length - 5}.`
                            : "."}
                        </p>
                      </div>
                    )}

                    <button
                      onClick={() => setShowConfirm(true)}
                      disabled={closing || (preview.fornecedores_cadastro_pendente?.length ?? 0) > 0}
                      className={cn(
                        "w-full rounded-xl py-3 text-sm font-semibold transition-colors",
                        closing || (preview.fornecedores_cadastro_pendente?.length ?? 0) > 0
                          ? "bg-[var(--muted)]/20 text-[var(--muted)] cursor-not-allowed"
                          : "bg-emerald-600 hover:bg-emerald-500 text-white"
                      )}
                    >
                      {closing ? "Fechando..." : `Fechar repasse — ${formatCiclo(ciclo)}`}
                    </button>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {/* Mensagem de sucesso/erro */}
        {message && (
          <div
            className={cn(
              "rounded-2xl px-4 py-3 text-sm",
              message.type === "ok"
                ? cn(SUCCESS_PREMIUM_SURFACE, SUCCESS_PREMIUM_TEXT_PRIMARY)
                : cn(DANGER_PREMIUM_SURFACE, DANGER_PREMIUM_TEXT_PRIMARY)
            )}
          >
            {message.text}
          </div>
        )}

        {/* Confirmação de fechamento */}
        {showConfirm && preview && (
          <div className={cn(MODAL_OVERLAY_CLASS, "animate-fade-in-up")} onClick={() => !closing && setShowConfirm(false)}>
            <div
              className={cn(MODAL_PANEL_CLASS, "animate-fade-in-up animate-fade-in-up-delay-1")}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-[var(--card-border)] shrink-0">
                <h2 className="text-sm font-semibold text-[var(--foreground)]">Confirmar fechamento do repasse</h2>
                <button
                  onClick={() => setShowConfirm(false)}
                  disabled={closing}
                  className="p-1 -m-1 text-[var(--muted)] hover:text-[var(--foreground)] transition-colors rounded text-lg leading-none"
                >
                  ×
                </button>
              </div>
              <div className={cn("p-5 space-y-4", MODAL_PANEL_BODY_CLASS)}>
                <p className="text-sm text-[var(--foreground)]">
                  Você vai fechar o ciclo <strong>{formatCiclo(ciclo)}</strong> com{" "}
                  <strong>{preview.entries_count} pedido(s)</strong>. Isso apura o valor e envia pra fila de{" "}
                  <strong>&quot;A pagar aos fornecedores&quot;</strong> — o pagamento em si (PIX/transferência) você faz
                  fora do sistema e depois marca como pago lá. Confira antes de confirmar.
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-xl border border-[var(--card-border)] px-3 py-2.5 text-center">
                    <p className="text-[11px] text-[var(--muted)] mb-0.5">Fornecedores</p>
                    <p className="text-sm font-semibold tabular-nums text-[var(--foreground)]">{BRL.format(preview.total_fornecedores)}</p>
                    {(preview.total_fulfillment_dropcore ?? 0) > 0 && (
                      <p className="text-[10px] text-[var(--muted)] tabular-nums">já com −{BRL.format(preview.total_fulfillment_dropcore ?? 0)} de taxa CD</p>
                    )}
                  </div>
                  <div className="rounded-xl border border-[var(--card-border)] px-3 py-2.5 text-center">
                    <p className="text-[11px] text-[var(--muted)] mb-0.5">DropCore</p>
                    <p className="text-sm font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">{BRL.format(preview.total_dropcore)}</p>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 px-5 pb-5 pt-1 shrink-0">
                <button
                  onClick={() => setShowConfirm(false)}
                  disabled={closing}
                  className="flex-1 rounded-md border border-[var(--card-border)] bg-[var(--card)] py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10 disabled:opacity-60"
                >
                  Cancelar
                </button>
                <button
                  onClick={async () => {
                    await fecharRepasse();
                    setShowConfirm(false);
                  }}
                  disabled={closing}
                  className="flex-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white py-1.5 text-[11px] font-semibold shadow-sm disabled:opacity-60"
                >
                  {closing ? "Fechando..." : "Confirmar fechamento"}
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
