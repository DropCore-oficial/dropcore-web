"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { SellerNav } from "../SellerNav";
import { SellerPageHeader } from "@/components/seller/SellerPageHeader";
import { IconCheck, IconClock, IconX } from "@/components/seller/Icons";
import {
  nomeExibicaoPlanoSeller,
  SELLER_PLANO_NOME_PRO,
  SELLER_PLANO_NOME_START,
} from "@/lib/sellerPlanoLabels";
import { VALOR_DEFAULT_MENSALIDADE_SELLER, VALOR_DEFAULT_MENSALIDADE_SELLER_PRO } from "@/lib/sellerPlanoPrecos";
import { valorAddonGestoresIaPorPlano } from "@/lib/gestoresIaAddonPrecos";
import { planoSellerDefinido } from "@/lib/sellerDocumento";
import {
  AMBER_PREMIUM_SURFACE,
  AMBER_PREMIUM_TEXT_PRIMARY,
} from "@/lib/amberPremium";
import {
  DANGER_PREMIUM_SHELL,
  DANGER_PREMIUM_TEXT_PRIMARY,
} from "@/lib/semanticPremium";
import { cn } from "@/lib/utils";
import { FormRowsSkeleton } from "@/components/ui/Skeleton";

type SellerMe = {
  id: string;
  nome: string;
  documento: string | null;
  plano: string | null;
  plano_ciclo?: string | null;
  plano_ciclo_carencia_fim?: string | null;
  plano_ciclo_valor_travado?: number | null;
  plano_ciclo_compromisso_fim?: string | null;
  mensalidade_valor_travado?: number | null;
  gestores_ia_addon_ativo?: boolean;
  cd_fornecedor_extra_count?: number;
  cd_fornecedor_extra_valor_mensal?: number;
  cd_fornecedor_extra_cortesia_count?: number;
};

/** Versão do texto de aceite leve no upgrade em ciclo semestral/anual — mudar se o texto mudar. */
const UPGRADE_CICLO_TERMOS_VERSAO = "upgrade-ciclo-v1";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

const FEATURES_START = [
  "Resumo financeiro e extrato de movimentações",
  "Gráfico de volume por dia",
  "Operação com armazém (fornecedor) vinculado",
  "Catálogo ilimitado (produto + cor)",
  "Bloco Desempenho: receita, custo e margem",
  "Pedidos com SKU do catálogo obrigatório",
] as const;

const FEATURES_PRO_EXTRA = [
  "Tudo do plano Start",
  "1 Gestor de IA liberado: ADS (Ads, Preço & Promoção)",
] as const;

function FeatureLine({ children }: { children: ReactNode }) {
  return (
    <li className="flex gap-3 text-sm leading-snug text-[var(--foreground)]">
      <span
        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-emerald-100/90 text-emerald-700 dark:bg-emerald-950/55 dark:text-emerald-400"
        aria-hidden
      >
        <IconCheck className="h-3.5 w-3.5" />
      </span>
      <span>{children}</span>
    </li>
  );
}

function CdAddonBreakdown({
  precoBase,
  count,
  valorExtra,
  cortesiaCount,
}: {
  precoBase: number;
  count: number;
  valorExtra: number;
  cortesiaCount: number;
}) {
  if (count <= 0 && cortesiaCount <= 0) return null;
  return (
    <div className="mt-4 rounded-xl border border-[var(--card-border)] bg-[var(--muted)]/10 p-3 text-xs">
      <div className="flex items-center justify-between text-[var(--muted)]">
        <span>Plano</span>
        <span className="tabular-nums">{BRL.format(precoBase)}</span>
      </div>
      {count > 0 && (
        <div className="mt-1 flex items-center justify-between text-[var(--muted)]">
          <span>
            + {count} {count === 1 ? "fornecedor extra" : "fornecedores extras"} do CD
          </span>
          <span className="tabular-nums">+{BRL.format(valorExtra)}</span>
        </div>
      )}
      {cortesiaCount > 0 && (
        <div className="mt-1 flex items-center justify-between text-emerald-600 dark:text-emerald-400">
          <span>
            + {cortesiaCount} {cortesiaCount === 1 ? "fornecedor extra" : "fornecedores extras"} do CD (cortesia)
          </span>
          <span className="tabular-nums">{BRL.format(0)}</span>
        </div>
      )}
      <div className="mt-2 flex items-center justify-between border-t border-[var(--card-border)] pt-2 font-semibold text-[var(--foreground)]">
        <span>Total mensal</span>
        <span className="tabular-nums">{BRL.format(precoBase + valorExtra)}</span>
      </div>
    </div>
  );
}

export default function SellerPlanoPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [seller, setSeller] = useState<SellerMe | null>(null);
  /** Não usar `seller.documento` do GET /me — vem mascarado; o servidor calcula com o documento real. */
  const [cadastroDadosPendente, setCadastroDadosPendente] = useState(true);
  const [planoPrecos, setPlanoPrecos] = useState<{ starter: number; pro: number } | null>(null);

  const [modalUpgrade, setModalUpgrade] = useState(false);
  const [upgradeLoading, setUpgradeLoading] = useState(false);
  const [upgradeErro, setUpgradeErro] = useState<string | null>(null);
  const [upgradeQr, setUpgradeQr] = useState<string | null>(null);
  const [upgradeCopia, setUpgradeCopia] = useState<string | null>(null);
  const [upgradeExpiraEm, setUpgradeExpiraEm] = useState<string | null>(null);
  const [upgradeRestSec, setUpgradeRestSec] = useState<number | null>(null);
  const [upgradeCopiado, setUpgradeCopiado] = useState(false);
  const [aceiteUpgradeCiclo, setAceiteUpgradeCiclo] = useState(false);

  const [modalAddon, setModalAddon] = useState(false);
  const [addonLoading, setAddonLoading] = useState(false);
  const [addonErro, setAddonErro] = useState<string | null>(null);
  const [addonQr, setAddonQr] = useState<string | null>(null);
  const [addonCopia, setAddonCopia] = useState<string | null>(null);
  const [addonExpiraEm, setAddonExpiraEm] = useState<string | null>(null);
  const [addonRestSec, setAddonRestSec] = useState<number | null>(null);
  const [addonCopiado, setAddonCopiado] = useState(false);

  const loadMe = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        router.replace("/seller/login");
        return;
      }
      const res = await fetch("/api/seller/me", {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) {
        if (res.status === 401 || res.status === 404) {
          await supabaseBrowser.auth.signOut();
          router.replace("/seller/login");
          return;
        }
        throw new Error(json?.error ?? "Erro ao carregar.");
      }
      setSeller(json.seller);
      setCadastroDadosPendente(!!json.cadastro_dados_pendente);
      setPlanoPrecos(json.plano_precos_mensalidade ?? null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro inesperado.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  useEffect(() => {
    if (!upgradeExpiraEm || !upgradeQr) return;
    const tick = () => {
      const rest = Math.max(0, Math.floor((new Date(upgradeExpiraEm).getTime() - Date.now()) / 1000));
      setUpgradeRestSec(rest);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [upgradeExpiraEm, upgradeQr]);

  useEffect(() => {
    if (!upgradeQr) return;
    const poll = async () => {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) return;
      const syncRes = await fetch("/api/seller/deposito-pix/sync", {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const syncJson = await syncRes.json().catch(() => ({}));
      if (syncJson.ok && syncJson.aprovados > 0) {
        const meRes = await fetch("/api/seller/me", {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: "no-store",
        });
        const meJson = await meRes.json();
        if (meRes.ok && String(meJson.seller?.plano ?? "").toLowerCase() === "pro") {
          setSeller(meJson.seller);
          setCadastroDadosPendente(!!meJson.cadastro_dados_pendente);
          setModalUpgrade(false);
          setUpgradeQr(null);
          setUpgradeCopia(null);
          setUpgradeExpiraEm(null);
          setUpgradeErro(null);
        }
      }
    };
    const id = setInterval(poll, 10000);
    void poll();
    return () => clearInterval(id);
  }, [upgradeQr]);

  useEffect(() => {
    if (!addonExpiraEm || !addonQr) return;
    const tick = () => {
      const rest = Math.max(0, Math.floor((new Date(addonExpiraEm).getTime() - Date.now()) / 1000));
      setAddonRestSec(rest);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [addonExpiraEm, addonQr]);

  useEffect(() => {
    if (!addonQr) return;
    const poll = async () => {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) return;
      const syncRes = await fetch("/api/seller/deposito-pix/sync", {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const syncJson = await syncRes.json().catch(() => ({}));
      if (syncJson.ok && syncJson.aprovados > 0) {
        const meRes = await fetch("/api/seller/me", {
          headers: { Authorization: `Bearer ${session.access_token}` },
          cache: "no-store",
        });
        const meJson = await meRes.json();
        if (meRes.ok && meJson.seller?.gestores_ia_addon_ativo === true) {
          setSeller(meJson.seller);
          setCadastroDadosPendente(!!meJson.cadastro_dados_pendente);
          setModalAddon(false);
          setAddonQr(null);
          setAddonCopia(null);
          setAddonExpiraEm(null);
          setAddonErro(null);
        }
      }
    };
    const id = setInterval(poll, 10000);
    void poll();
    return () => clearInterval(id);
  }, [addonQr]);

  function fecharModalUpgrade() {
    setModalUpgrade(false);
    setUpgradeErro(null);
    setUpgradeLoading(false);
    setUpgradeQr(null);
    setUpgradeCopia(null);
    setUpgradeExpiraEm(null);
    setUpgradeRestSec(null);
    setUpgradeCopiado(false);
    setAceiteUpgradeCiclo(false);
  }

  async function gerarPixUpgrade() {
    setUpgradeErro(null);
    setUpgradeLoading(true);
    setUpgradeQr(null);
    setUpgradeCopia(null);
    setUpgradeExpiraEm(null);
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        router.replace("/seller/login");
        return;
      }
      const res = await fetch("/api/seller/plano/upgrade-pro-pix", {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify(
          cicloAtual !== "mensal" ? { termos_versao: UPGRADE_CICLO_TERMOS_VERSAO } : {}
        ),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Não foi possível gerar o PIX.");
      if (json.qr_code_base64) {
        setUpgradeQr(json.qr_code_base64);
        setUpgradeCopia(json.qr_code ?? null);
        setUpgradeExpiraEm(json.expira_em ?? null);
      }
    } catch (e: unknown) {
      setUpgradeErro(e instanceof Error ? e.message : "Erro inesperado.");
    } finally {
      setUpgradeLoading(false);
    }
  }

  function abrirModalUpgrade() {
    setModalUpgrade(true);
    setUpgradeErro(null);
    setUpgradeQr(null);
    setUpgradeCopia(null);
    setUpgradeExpiraEm(null);
    setAceiteUpgradeCiclo(false);
  }

  function fecharModalAddon() {
    setModalAddon(false);
    setAddonErro(null);
    setAddonLoading(false);
    setAddonQr(null);
    setAddonCopia(null);
    setAddonExpiraEm(null);
    setAddonRestSec(null);
    setAddonCopiado(false);
  }

  async function gerarPixAddon() {
    setAddonErro(null);
    setAddonLoading(true);
    setAddonQr(null);
    setAddonCopia(null);
    setAddonExpiraEm(null);
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        router.replace("/seller/login");
        return;
      }
      const res = await fetch("/api/seller/plano/ativar-addon-gestores-ia-pix", {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Não foi possível gerar o PIX.");
      if (json.qr_code_base64) {
        setAddonQr(json.qr_code_base64);
        setAddonCopia(json.qr_code ?? null);
        setAddonExpiraEm(json.expira_em ?? null);
      }
    } catch (e: unknown) {
      setAddonErro(e instanceof Error ? e.message : "Erro inesperado.");
    } finally {
      setAddonLoading(false);
    }
  }

  function abrirModalAddon() {
    setModalAddon(true);
    setAddonErro(null);
    setAddonQr(null);
    setAddonCopia(null);
    setAddonExpiraEm(null);
  }

  const precoStart = planoPrecos?.starter ?? VALOR_DEFAULT_MENSALIDADE_SELLER;
  const precoPro = planoPrecos?.pro ?? VALOR_DEFAULT_MENSALIDADE_SELLER_PRO;
  const diffUpgrade = Math.round((precoPro - precoStart) * 100) / 100;
  const cdAddonCount = seller?.cd_fornecedor_extra_count ?? 0;
  const cdAddonValor = Number(seller?.cd_fornecedor_extra_valor_mensal ?? 0);
  const cdAddonCortesiaCount = seller?.cd_fornecedor_extra_cortesia_count ?? 0;

  const planoNc = String(seller?.plano ?? "").trim().toLowerCase();
  const isPro = planoNc === "pro";

  // mensalidade_valor_travado congela o preço do plano do seller de antes de um reajuste
  // de financial_planos (ex: Pro subiu de 147,90 pra 197,90 em 2026-09-30) — só vale pro
  // plano em que o seller está hoje, nunca pro outro cartão (que é referência de upgrade).
  // Travado = 0 é isenção total (não é "preço antigo"), então não entra na exibição.
  const valorTravadoRaw = seller?.mensalidade_valor_travado != null ? Number(seller.mensalidade_valor_travado) : null;
  const valorTravado = valorTravadoRaw != null && valorTravadoRaw > 0 ? valorTravadoRaw : null;
  const precoStartExibido = planoNc === "starter" && valorTravado != null ? valorTravado : precoStart;
  const precoProExibido = isPro && valorTravado != null ? valorTravado : precoPro;

  const cicloAtual = String(seller?.plano_ciclo ?? "mensal").trim().toLowerCase();
  const carenciaFim = seller?.plano_ciclo_carencia_fim ?? null;
  const hojeIso = new Date().toISOString().slice(0, 10);
  const emCarencia = cicloAtual !== "mensal" && !!carenciaFim && carenciaFim >= hojeIso;
  const cicloLabel = cicloAtual === "semestral" ? "Semestral" : cicloAtual === "anual" ? "Anual" : "Mensal";
  const isStarter = planoNc === "starter";
  const planoDefinido = planoSellerDefinido(seller?.plano);
  const docOk = !cadastroDadosPendente;
  const podeUpgradePix = planoDefinido && isStarter && docOk;

  const addonAtivo = seller?.gestores_ia_addon_ativo === true;
  const precoAddon = valorAddonGestoresIaPorPlano(seller?.plano);
  const podeAtivarAddonPix = planoDefinido && docOk && !addonAtivo;

  const pillRef =
    "rounded-xl border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-center text-sm font-medium text-[var(--foreground)]";

  if (loading) {
    return (
      <div className="bg-[var(--background)] text-[var(--foreground)] app-bg pt-[calc(3.5rem+env(safe-area-inset-top,0px))] md:pt-14 pb-5">
        <div className="dropcore-shell-6xl space-y-5 py-5 md:space-y-6 md:py-7">
          <FormRowsSkeleton rows={4} />
          <FormRowsSkeleton rows={3} />
        </div>
        <SellerNav active="plano" wide />
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-[var(--background)] app-bg flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-8 text-center shadow-lg">
          <p className={cn("mb-2 font-semibold", DANGER_PREMIUM_TEXT_PRIMARY)}>Erro</p>
          <p className="mb-6 text-sm text-[var(--muted)]">{error}</p>
          <button
            type="button"
            onClick={() => void loadMe()}
            className="rounded-xl bg-[var(--foreground)] px-6 py-2.5 text-sm font-medium text-[var(--background)] hover:opacity-90"
          >
            Tentar novamente
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-[var(--background)] text-[var(--foreground)] app-bg pt-[calc(3.5rem+env(safe-area-inset-top,0px))] md:pt-14 pb-5">
      <div className="dropcore-shell-6xl space-y-5 py-5 md:space-y-6 md:py-7">
        <SellerPageHeader
          surface="hero"
          showBack
          backHref="/seller/dashboard"
          title="Plano e upgrade"
          subtitle={
            <>
              Compare <span translate="no" lang="en">Start</span> e <span translate="no" lang="en">Pro</span>. O upgrade para{" "}
              <span translate="no" lang="en">Pro</span> é feito com um PIX pela diferença mensal entre os planos (referência da tabela financeira).{" "}
              <span className="font-medium text-[var(--foreground)]">
                Não credita saldo, só libera recursos do plano após confirmação no Mercado Pago.
              </span>{" "}
              A cobrança na sua org pode seguir contrato próprio.
              {planoDefinido && (
                <span className="mt-2 block text-sm text-[var(--foreground)]">
                  Seu plano hoje:{" "}
                  <span
                    translate="no"
                    lang="en"
                    className="inline-flex items-center rounded-full bg-emerald-600 px-3 py-1 text-xs font-bold tracking-wide text-white shadow-sm shadow-emerald-600/25 ring-1 ring-emerald-700/15 dark:bg-emerald-500 dark:shadow-emerald-500/20 dark:ring-emerald-300/25"
                  >
                    {nomeExibicaoPlanoSeller(seller?.plano)}
                  </span>
                  {" "}· Ciclo: <span className="font-medium">{cicloLabel}</span>
                  {emCarencia && carenciaFim && (
                    <> · em carência (grátis) até {new Date(`${carenciaFim}T00:00:00`).toLocaleDateString("pt-BR")}</>
                  )}
                  {seller?.plano_ciclo_valor_travado != null &&
                    seller?.plano_ciclo_compromisso_fim &&
                    seller.plano_ciclo_compromisso_fim >= hojeIso && (
                      <>
                        {" "}
                        · preço travado em {BRL.format(Number(seller.plano_ciclo_valor_travado))} até{" "}
                        {new Date(`${seller.plano_ciclo_compromisso_fim}T00:00:00`).toLocaleDateString("pt-BR")}
                      </>
                    )}
                </span>
              )}
            </>
          }
        />

        {!planoDefinido && (
          <div className={cn("rounded-2xl border px-4 py-3 text-sm", AMBER_PREMIUM_SURFACE, AMBER_PREMIUM_TEXT_PRIMARY)}>
            Escolha <span translate="no" lang="en">Start</span> ou <span translate="no" lang="en">Pro</span> no primeiro acesso ao painel.{" "}
            <Link href="/seller/dashboard" className="font-semibold underline underline-offset-2">
              Ir ao painel
            </Link>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 md:items-stretch md:gap-6">
          {/* Start — mesmo bloco de secção do cadastro */}
          <section className="flex flex-col overflow-visible rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4 shadow-sm sm:p-5">
            <h2 className="border-b border-[var(--card-border)] pb-2 text-sm font-semibold text-[var(--foreground)]">
              <span translate="no" lang="en">
                {SELLER_PLANO_NOME_START}
              </span>
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[var(--muted)]">Resumo, desempenho e operação essencial — catálogo ilimitado.</p>
            <div className="mt-5">
              <p className="text-3xl font-bold tabular-nums tracking-tight text-[var(--foreground)]">
                {BRL.format(precoStartExibido)}
                <span className="text-base font-semibold text-[var(--muted)]">/mês</span>
              </p>
              {isStarter && valorTravado != null && (
                <p className="mt-1 text-xs text-[var(--muted)]">Preço do seu plano, mantido de antes do reajuste.</p>
              )}
            </div>
            <div className="mt-4">
              <p className={pillRef}>Referência mensalidade Start</p>
            </div>
            <div className="mt-5 flex-1 border-t border-[var(--card-border)] pt-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Inclui</p>
              <ul className="mt-3 space-y-2.5">
                {FEATURES_START.map((t) => (
                  <FeatureLine key={t}>{t}</FeatureLine>
                ))}
              </ul>
            </div>
            {isStarter && (
              <CdAddonBreakdown
                precoBase={precoStartExibido}
                count={cdAddonCount}
                valorExtra={cdAddonValor}
                cortesiaCount={cdAddonCortesiaCount}
              />
            )}
            {isStarter && <p className="mt-5 text-center text-xs text-[var(--muted)]">Plano atual — upgrade no cartão ao lado.</p>}
          </section>

          {/* Pro — mesmo cartão + faixa e selo discretos (sem gradiente pesado); cantos de cima
              retos (sem radius) pra combinar com a borda grossa do topo (arredondado + borda reta cortava o canto) */}
          <section className="relative flex flex-col overflow-visible rounded-b-2xl rounded-t-none border border-[var(--card-border)] border-t-4 border-t-emerald-500 bg-[var(--card)] p-4 shadow-sm sm:p-5 dark:border-t-emerald-500/90">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--card-border)] pb-2">
              <h2 className="text-sm font-semibold text-[var(--foreground)]">
                <span translate="no" lang="en">
                  {SELLER_PLANO_NOME_PRO}
                </span>
              </h2>
              <span className="shrink-0 rounded-md border border-emerald-200/90 bg-emerald-50 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-800 dark:border-emerald-800/50 dark:bg-emerald-950/50 dark:text-emerald-300">
                Recomendado
              </span>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-[var(--muted)]">Tudo do Start + o gestor de IA ADS incluso.</p>
            <div className="mt-5">
              <p className="text-3xl font-bold tabular-nums tracking-tight text-[var(--foreground)]">
                {BRL.format(precoProExibido)}
                <span className="text-base font-semibold text-[var(--muted)]">/mês</span>
              </p>
              <p className="mt-1 text-xs text-[var(--muted)]">
                {isPro && valorTravado != null ? "Preço do seu plano, mantido de antes do reajuste." : "Referência após upgrade"}
              </p>
            </div>
            <div className="mt-4 space-y-1.5">
              <p className={pillRef}>
                Upgrade único via PIX: <strong className="tabular-nums text-[var(--foreground)]">{BRL.format(diffUpgrade)}</strong>
              </p>
              <p className="text-center text-[11px] leading-snug text-[var(--muted)]">Confirmação automática (webhook ou sincronização do PIX).</p>
            </div>
            <div className="mt-5 flex-1 border-t border-[var(--card-border)] pt-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">Inclui</p>
              <ul className="mt-3 space-y-2.5">
                {FEATURES_PRO_EXTRA.map((t) => (
                  <FeatureLine key={t}>{t}</FeatureLine>
                ))}
              </ul>
            </div>

            <div className="mt-6 space-y-3">
              {isPro && (
                <div className="rounded-xl border border-emerald-500/35 bg-emerald-50 px-4 py-3 text-center text-sm font-semibold text-emerald-800 dark:border-emerald-700/50 dark:bg-emerald-950/25 dark:text-emerald-300">
                  Você já está no plano <span translate="no" lang="en">Pro</span>.
                </div>
              )}
              {isPro && (
                <CdAddonBreakdown
                  precoBase={precoProExibido}
                  count={cdAddonCount}
                  valorExtra={cdAddonValor}
                  cortesiaCount={cdAddonCortesiaCount}
                />
              )}

              {planoDefinido && isStarter && !docOk && (
                <div className={cn("rounded-xl px-3 py-3 text-center text-xs leading-relaxed", DANGER_PREMIUM_SHELL, DANGER_PREMIUM_TEXT_PRIMARY)}>
                  Complete CNPJ/CPF e dados comerciais válidos no cadastro antes do PIX de upgrade.{" "}
                  <Link href="/seller/cadastro" className="font-semibold underline">
                    Abrir cadastro
                  </Link>
                </div>
              )}

              {planoDefinido && isStarter && docOk && (
                <>
                  <button
                    type="button"
                    onClick={abrirModalUpgrade}
                    className="inline-flex w-full items-center justify-center rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition hover:bg-emerald-700 active:brightness-[0.92]"
                  >
                    Fazer upgrade para <span translate="no" lang="en" className="mx-1">Pro</span> — PIX {BRL.format(diffUpgrade)}
                  </button>
                  <p className="text-center text-[11px] text-[var(--muted)]">Abre o passo a passo para gerar o QR Code e copia e cola.</p>
                </>
              )}

              {planoDefinido && !isStarter && !isPro && (
                <p className="rounded-xl bg-[var(--surface-subtle)] px-3 py-2 text-center text-xs text-[var(--muted)]">
                  Plano não reconhecido para upgrade automático. Fale com o suporte.
                </p>
              )}
            </div>
          </section>
        </div>

        {/* Add-on Gestores de IA — vendável em qualquer plano, preço depende do plano base */}
        <section className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[var(--foreground)]">Gestores de IA</h2>
              <p className="mt-1 text-sm leading-relaxed text-[var(--muted)]">
                Libera Estoque (Risco de Ruptura), Anúncio (Anúncios & SEO) e SAC (Reputação & Atendimento)
                {isPro ? "" : " + ADS (Ads, Preço & Promoção)"} — inclusive gestores futuros, sem custo extra.
              </p>
            </div>
            {addonAtivo && (
              <span className="shrink-0 rounded-md border border-emerald-200/90 bg-emerald-50 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-800 dark:border-emerald-800/50 dark:bg-emerald-950/50 dark:text-emerald-300">
                Ativo
              </span>
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-2xl font-bold tabular-nums tracking-tight text-[var(--foreground)]">
              +{BRL.format(precoAddon)}
              <span className="text-sm font-semibold text-[var(--muted)]">/mês</span>
            </p>
            {addonAtivo ? (
              <p className="text-xs text-[var(--muted)]">
                Já incluso na sua mensalidade.{" "}
                <Link href="/seller/gestores-ia" className="font-semibold text-emerald-700 underline underline-offset-2 dark:text-emerald-400">
                  Ver Gestores de IA
                </Link>
              </p>
            ) : podeAtivarAddonPix ? (
              <button
                type="button"
                onClick={abrirModalAddon}
                className="inline-flex items-center justify-center rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition hover:bg-emerald-700 active:brightness-[0.92]"
              >
                Ativar — PIX {BRL.format(precoAddon)}
              </button>
            ) : !docOk ? (
              <p className="text-xs text-[var(--muted)]">Complete o cadastro pra ativar.</p>
            ) : null}
          </div>
        </section>
      </div>

      {modalUpgrade && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-md sm:p-6">
          <div className="max-h-[min(90dvh,calc(100vh-2rem))] w-full max-w-sm overflow-y-auto rounded-2xl border border-[var(--card-border)] bg-[var(--card)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--card-border)] px-5 pb-4 pt-5">
              <h2 className="text-sm font-semibold text-[var(--foreground)]">Upgrade para Pro — PIX</h2>
              <button
                type="button"
                onClick={fecharModalUpgrade}
                className="-m-1 rounded p-1 text-[var(--muted)] transition-colors hover:text-[var(--foreground)]"
                aria-label="Fechar"
              >
                <IconX className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              {!upgradeQr ? (
                <>
                  <p className="text-sm text-[var(--muted)]">
                    Valor único: <strong className="text-[var(--foreground)]">{BRL.format(diffUpgrade)}</strong> (diferença Pro − Start na referência atual).
                  </p>
                  {cicloAtual !== "mensal" && (
                    <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-[var(--card-border)] bg-[var(--surface-subtle)] p-3 text-xs leading-relaxed text-[var(--foreground)]">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={aceiteUpgradeCiclo}
                        onChange={(e) => setAceiteUpgradeCiclo(e.target.checked)}
                      />
                      <span>
                        Entendo que as parcelas restantes do meu compromisso {cicloLabel.toLowerCase()} passam a valer o
                        preço do Pro a partir de agora, sem ganhar carência nova.
                      </span>
                    </label>
                  )}
                  {upgradeErro && (
                    <p className={cn("rounded-xl px-3 py-2 text-xs", DANGER_PREMIUM_SHELL, DANGER_PREMIUM_TEXT_PRIMARY)}>{upgradeErro}</p>
                  )}
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={fecharModalUpgrade}
                      className="flex-1 rounded-md border border-[var(--card-border)] bg-[var(--card)] py-1.5 text-[11px] font-semibold text-[var(--muted)] hover:bg-[var(--muted)]/10"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={() => void gerarPixUpgrade()}
                      disabled={upgradeLoading || !podeUpgradePix || (cicloAtual !== "mensal" && !aceiteUpgradeCiclo)}
                      className="flex-1 rounded-md bg-emerald-600 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {upgradeLoading ? "Gerando…" : "Gerar PIX"}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
                    <IconCheck className="h-5 w-5" />
                    <p className="text-sm font-semibold text-[var(--foreground)]">PIX gerado — pague no app do banco</p>
                  </div>
                  <p className="text-xs text-[var(--muted)]">O saldo da conta não muda; liberamos o Pro após confirmação do pagamento.</p>
                  {upgradeRestSec !== null && (
                    <div
                      className={cn(
                        "flex items-center justify-center gap-2 rounded-xl py-2 text-sm font-medium",
                        upgradeRestSec <= 60 ? cn(AMBER_PREMIUM_SURFACE, AMBER_PREMIUM_TEXT_PRIMARY) : "bg-[var(--surface-subtle)] text-[var(--muted)]"
                      )}
                    >
                      <IconClock className={`h-4 w-4 shrink-0 ${upgradeRestSec <= 60 ? "animate-pulse" : ""}`} />
                      Válido por {Math.floor(upgradeRestSec / 60)}:{(upgradeRestSec % 60).toString().padStart(2, "0")}
                    </div>
                  )}
                  <div className="flex justify-center rounded-xl bg-[var(--card)] p-4">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`data:image/png;base64,${upgradeQr}`} alt="QR Code PIX" className="h-40 w-40" />
                  </div>
                  {upgradeCopia && (
                    <div className="space-y-2">
                      <p className="text-xs text-[var(--muted)]">Copia e cola</p>
                      <div className="max-h-20 overflow-y-auto break-all rounded-xl border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2 font-mono text-xs text-[var(--muted)]">
                        {upgradeCopia}
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(upgradeCopia);
                          setUpgradeCopiado(true);
                          setTimeout(() => setUpgradeCopiado(false), 2000);
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-md bg-emerald-600 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700"
                      >
                        {upgradeCopiado ? "Copiado!" : "Copiar código PIX"}
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={fecharModalUpgrade}
                    className="w-full rounded-md bg-emerald-600 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700"
                  >
                    Fechar
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {modalAddon && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-md sm:p-6">
          <div className="max-h-[min(90dvh,calc(100vh-2rem))] w-full max-w-sm overflow-y-auto rounded-2xl border border-[var(--card-border)] bg-[var(--card)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--card-border)] px-5 pb-4 pt-5">
              <h2 className="text-sm font-semibold text-[var(--foreground)]">Ativar Gestores de IA — PIX</h2>
              <button
                type="button"
                onClick={fecharModalAddon}
                className="-m-1 rounded p-1 text-[var(--muted)] transition-colors hover:text-[var(--foreground)]"
                aria-label="Fechar"
              >
                <IconX className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              {!addonQr ? (
                <>
                  <p className="text-sm text-[var(--muted)]">
                    Valor mensal: <strong className="text-[var(--foreground)]">{BRL.format(precoAddon)}</strong>, somado à sua mensalidade atual a
                    partir do próximo ciclo.
                  </p>
                  {addonErro && (
                    <p className={cn("rounded-xl px-3 py-2 text-xs", DANGER_PREMIUM_SHELL, DANGER_PREMIUM_TEXT_PRIMARY)}>{addonErro}</p>
                  )}
                  <div className="flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={fecharModalAddon}
                      className="flex-1 rounded-md border border-[var(--card-border)] bg-[var(--card)] py-1.5 text-[11px] font-semibold text-[var(--muted)] hover:bg-[var(--muted)]/10"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={() => void gerarPixAddon()}
                      disabled={addonLoading || !podeAtivarAddonPix}
                      className="flex-1 rounded-md bg-emerald-600 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {addonLoading ? "Gerando…" : "Gerar PIX"}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
                    <IconCheck className="h-5 w-5" />
                    <p className="text-sm font-semibold text-[var(--foreground)]">PIX gerado — pague no app do banco</p>
                  </div>
                  <p className="text-xs text-[var(--muted)]">Liberamos os gestores após confirmação do pagamento.</p>
                  {addonRestSec !== null && (
                    <div
                      className={cn(
                        "flex items-center justify-center gap-2 rounded-xl py-2 text-sm font-medium",
                        addonRestSec <= 60 ? cn(AMBER_PREMIUM_SURFACE, AMBER_PREMIUM_TEXT_PRIMARY) : "bg-[var(--surface-subtle)] text-[var(--muted)]"
                      )}
                    >
                      <IconClock className={`h-4 w-4 shrink-0 ${addonRestSec <= 60 ? "animate-pulse" : ""}`} />
                      Válido por {Math.floor(addonRestSec / 60)}:{(addonRestSec % 60).toString().padStart(2, "0")}
                    </div>
                  )}
                  <div className="flex justify-center rounded-xl bg-[var(--card)] p-4">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`data:image/png;base64,${addonQr}`} alt="QR Code PIX" className="h-40 w-40" />
                  </div>
                  {addonCopia && (
                    <div className="space-y-2">
                      <p className="text-xs text-[var(--muted)]">Copia e cola</p>
                      <div className="max-h-20 overflow-y-auto break-all rounded-xl border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2 font-mono text-xs text-[var(--muted)]">
                        {addonCopia}
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(addonCopia);
                          setAddonCopiado(true);
                          setTimeout(() => setAddonCopiado(false), 2000);
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-md bg-emerald-600 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700"
                      >
                        {addonCopiado ? "Copiado!" : "Copiar código PIX"}
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={fecharModalAddon}
                    className="w-full rounded-md bg-emerald-600 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700"
                  >
                    Fechar
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      <SellerNav active="plano" wide />
    </div>
  );
}
