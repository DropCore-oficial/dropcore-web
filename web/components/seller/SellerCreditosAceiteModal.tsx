"use client";

/**
 * Modal BLOQUEANTE de aceite retroativo das regras de crédito — aparece pro seller que
 * tem recarga aprovada lançada manualmente pela equipe (sem credito_aceite_em; caso
 * Vinz/Coimbra, decisão 2026-12-08). Sem botão de fechar e sem clique no backdrop de
 * propósito: usar o saldo exige o aceite, igual ao checkbox da recarga normal pelo painel.
 * Texto aprovado pelo Sr Stark em 2026-12-08 — não reescrever sem mostrar antes.
 */
import { useCallback, useEffect, useState } from "react";
import { ModalOverlay } from "@/components/ui/ModalOverlay";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { SELLER_CREDITO_MESES_VALIDADE } from "@/lib/sellerCreditoTermos";
import { DANGER_PREMIUM_SHELL, DANGER_PREMIUM_TEXT_PRIMARY } from "@/lib/semanticPremium";
import { cn } from "@/lib/utils";

type RecargaPendente = {
  deposito_id: string;
  valor: number;
  criado_em: string;
  lote_expira_em: string | null;
  lote_valor_restante: number | null;
};

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function dataBR(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

export function SellerCreditosAceiteModal() {
  const [pendentes, setPendentes] = useState<RecargaPendente[]>([]);
  const [checado, setChecado] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) return;
      const res = await fetch("/api/seller/creditos/aceite", {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!res.ok) return;
      const json = (await res.json()) as { pendentes?: RecargaPendente[] };
      setPendentes(json.pendentes ?? []);
    } catch {
      // silencioso: modal de aceite nunca pode quebrar o dashboard
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const aceitar = useCallback(async () => {
    if (!checado || enviando) return;
    setEnviando(true);
    setErro(null);
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        setErro("Sessão expirada. Recarregue a página e tente de novo.");
        return;
      }
      const res = await fetch("/api/seller/creditos/aceite", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ aceite: true }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        setErro(json?.error ?? "Falha ao registrar o aceite. Tente de novo.");
        return;
      }
      setPendentes([]);
    } catch {
      setErro("Falha de conexão ao registrar o aceite. Tente de novo.");
    } finally {
      setEnviando(false);
    }
  }, [checado, enviando]);

  if (pendentes.length === 0) return null;

  return (
    <ModalOverlay zIndexClass="z-[90]" panelClassName="max-w-lg">
      <div className="max-h-[min(90dvh,calc(100vh-2rem))] overflow-y-auto p-5 sm:p-6">
        <h2 className="text-lg font-bold text-[var(--foreground)]">
          Confirme as regras dos seus créditos DropCore
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-[var(--muted)]">
          A equipe DropCore lançou recargas de crédito diretamente na sua conta (recargas combinadas
          fora do fluxo normal do painel). Essas recargas seguem as mesmas regras de qualquer recarga
          feita por você — e, para continuar usando o saldo, precisamos do seu aceite formal, igual ao
          que acontece quando a recarga é feita pelo painel.
        </p>

        <div className="mt-4 rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4 shadow-sm">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
            Suas recargas lançadas pela equipe
          </p>
          <ul className="mt-2 space-y-1.5 text-sm text-[var(--foreground)]">
            {pendentes.map((r) => (
              <li key={r.deposito_id} className="flex flex-wrap items-baseline gap-x-2">
                <span className="tabular-nums text-[var(--muted)]">{dataBR(r.criado_em)}</span>
                <span className="font-semibold">{BRL.format(Number(r.valor))}</span>
                <span className="text-xs text-[var(--muted)]">
                  {r.lote_expira_em ? `válida até ${dataBR(r.lote_expira_em)}` : "crédito já utilizado"}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-4 space-y-2.5 text-sm leading-relaxed text-[var(--muted)]">
          <p className="font-semibold text-[var(--foreground)]">O que você está aceitando:</p>
          <p>
            <strong className="text-[var(--foreground)]">1. O que é o crédito</strong> — o valor pago
            vira crédito DropCore, usado exclusivamente dentro da plataforma: cobrir pedidos, taxas e
            serviços internos. Não é conta bancária nem carteira digital.
          </p>
          <p>
            <strong className="text-[var(--foreground)]">2. Sem saque ou reembolso</strong> — após a
            confirmação, não há devolução do valor, saque ou transferência para conta bancária, em
            nenhuma hipótese.
          </p>
          <p>
            <strong className="text-[var(--foreground)]">3. Validade de {SELLER_CREDITO_MESES_VALIDADE} meses</strong>{" "}
            — cada recarga vale por {SELLER_CREDITO_MESES_VALIDADE} meses a partir da data em que o
            crédito foi confirmado. O que não for utilizado dentro desse prazo{" "}
            <strong className="text-[var(--foreground)]">expira e deixa de estar disponível</strong>,
            sem reembolso.
          </p>
          <p>
            <strong className="text-[var(--foreground)]">4. Ordem de consumo</strong> — seus pedidos
            consomem primeiro os créditos que vencem antes, para minimizar perdas por expiração.
          </p>
          <p>
            <strong className="text-[var(--foreground)]">5. Você será avisado</strong> — enviamos
            alertas aproximadamente 30 e 7 dias antes de qualquer crédito expirar (painel, e-mail e
            WhatsApp).
          </p>
          <p>
            As regras completas estão sempre disponíveis em{" "}
            <a href="/seller/creditos/regras" className="font-medium text-[var(--primary-blue)] underline">
              Créditos → Regras
            </a>{" "}
            no seu painel.
          </p>
        </div>

        {erro ? (
          <div className={cn("mt-4 rounded-xl p-3 text-sm", DANGER_PREMIUM_SHELL, DANGER_PREMIUM_TEXT_PRIMARY)}>
            {erro}
          </div>
        ) : null}

        <label className="mt-5 flex cursor-pointer items-start gap-2.5 text-sm text-[var(--foreground)]">
          <input
            type="checkbox"
            checked={checado}
            onChange={(e) => setChecado(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-emerald-600"
          />
          <span>
            Li e aceito as regras de créditos DropCore acima, incluindo a validade de{" "}
            {SELLER_CREDITO_MESES_VALIDADE} meses e a ausência de reembolso.
          </span>
        </label>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            onClick={() => void aceitar()}
            disabled={!checado || enviando}
            className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {enviando ? "Registrando..." : "Aceitar e continuar"}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}
