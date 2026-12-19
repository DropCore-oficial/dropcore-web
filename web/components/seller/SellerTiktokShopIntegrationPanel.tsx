"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { cn } from "@/lib/utils";
import { DANGER_PREMIUM_TEXT_PRIMARY } from "@/lib/semanticPremium";
import { TIKTOKSHOP_OAUTH_STATE_PREFIX } from "@/lib/tiktokShopOAuth";
import { HelpBubble } from "@/components/HelpBubble";
import { Skeleton } from "@/components/ui/Skeleton";

type TiktokShopStatus = {
  connected: boolean;
  shop_name: string | null;
  shop_id: string | null;
  shop_region: string | null;
  access_token_expires_at: string | null;
  refresh_token_expires_at: string | null;
};

const BENEFICIOS = ["Vendas entram sozinhas no sistema", "Estoque sincronizado", "Mesmo fluxo do Mercado Livre"];

/**
 * Logo após o redirect de volta do TikTok a página carrega "fria" e a sessão do
 * Supabase pode ainda não ter reidratado do storage no exato primeiro tick — sem
 * retry aqui, getSession() vinha null e o código de autorização (uso único) era
 * descartado em silêncio, sem nenhum erro pro seller e sem nenhuma linha gravada
 * em seller_tiktokshop_integrations (achado ao vivo 2026-12-18, 0 conexões desde
 * o lançamento). Tenta por ~2s antes de desistir.
 */
async function getAccessToken(): Promise<string | null> {
  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const {
      data: { session },
    } = await supabaseBrowser.auth.getSession();
    if (session?.access_token) return session.access_token;
    if (tentativa < 4) await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return null;
}

/**
 * Card do TikTok Shop em integracoes-marketplace — espelho do
 * SellerMercadoLivreIntegrationPanel. A página é o redirect de autorização dos DOIS
 * marketplaces, então este painel SÓ consome o ?code= quando o state tem o prefixo
 * "tts_" (e o painel do ML ignora quando tem) — sem isso um callback do TikTok seria
 * trocado no endpoint do ML e vice-versa.
 */
export function SellerTiktokShopIntegrationPanel() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<TiktokShopStatus | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const exchangedCode = useRef<string | null>(null);

  const load = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) {
      router.replace("/seller/login");
      return;
    }
    const res = await fetch("/api/seller/tiktokshop", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const json = (await res.json().catch(() => ({}))) as TiktokShopStatus & { error?: string };
    if (!res.ok) {
      setError(json.error ?? "Erro ao carregar integração TikTok Shop.");
      setLoading(false);
      return;
    }
    setStatus(json);
    setError(null);
    setLoading(false);
  }, [router]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state") ?? "";
    const callbackDoTiktok = state.startsWith(TIKTOKSHOP_OAUTH_STATE_PREFIX);

    async function bootstrap() {
      if (code && callbackDoTiktok && exchangedCode.current !== code) {
        exchangedCode.current = code;
        const token = await getAccessToken();
        if (token) {
          try {
            const res = await fetch("/api/seller/tiktokshop/oauth", {
              method: "POST",
              headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
              body: JSON.stringify({ code, state }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) {
              setError(json.error ?? "Não foi possível concluir a conexão com o TikTok Shop.");
            }
          } catch {
            setError("Não foi possível concluir a conexão com o TikTok Shop.");
          }
        } else {
          setError("Não foi possível confirmar sua sessão pra concluir a conexão. Clique em Conectar de novo.");
        }
        url.searchParams.delete("code");
        url.searchParams.delete("state");
        // Params extras que só o TikTok manda no redirect — limpa junto.
        url.searchParams.delete("app_key");
        url.searchParams.delete("locale");
        url.searchParams.delete("shop_region");
        router.replace(url.pathname + url.search, { scroll: false });
      }
      await load();
    }

    void bootstrap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connected = Boolean(status?.connected);

  async function desconectar() {
    setDisconnecting(true);
    setError(null);
    try {
      const token = await getAccessToken();
      if (!token) {
        router.replace("/seller/login");
        return;
      }
      const res = await fetch("/api/seller/tiktokshop", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json.error ?? "Não foi possível desconectar o TikTok Shop.");
        return;
      }
      await load();
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <div className="flex w-full flex-col rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-5 shadow-sm">
      {loading ? (
        <Skeleton className="h-32 w-full" />
      ) : (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/marketplaces/tiktok-shop.png" alt="TikTok Shop" className="h-8 w-8 rounded-lg object-contain" />
              <div className="flex items-center gap-1">
                <p className="font-semibold text-[var(--foreground)]">TikTok Shop</p>
                <HelpBubble
                  ariaLabel="Como funciona a conexão com o TikTok Shop"
                  open={helpOpen}
                  onOpen={() => setHelpOpen(true)}
                  onClose={() => setHelpOpen(false)}
                >
                  <p>
                    Conecta a sua loja do TikTok Shop pro DropCore receber os pedidos e manter o
                    estoque sincronizado — o mesmo fluxo que você já usa com o Mercado Livre.
                  </p>
                </HelpBubble>
              </div>
            </div>
            {connected ? (
              <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-emerald-100 px-2 py-1 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                Conectado
              </span>
            ) : null}
          </div>

          <ul className="mt-3 space-y-1.5 text-sm text-[var(--foreground)]">
            {BENEFICIOS.map((item) => (
              <li key={item} className="flex items-center gap-2">
                <svg className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
                  <path
                    fillRule="evenodd"
                    d="M10 18a8 8 0 1 0 0-16 8 8 0 0 0 0 16Zm3.78-9.72a.75.75 0 0 0-1.06-1.06L9 10.94 7.28 9.22a.75.75 0 0 0-1.06 1.06l2.25 2.25a.75.75 0 0 0 1.06 0l4.25-4.25Z"
                    clipRule="evenodd"
                  />
                </svg>
                {item}
              </li>
            ))}
          </ul>

          <div className="mt-auto pt-4">
            {connected ? (
              <>
                {status?.shop_name ? (
                  <p className="text-xs text-[var(--muted)]">Loja {status.shop_name}</p>
                ) : status?.shop_id ? (
                  <p className="text-xs text-[var(--muted)]">Loja #{status.shop_id}</p>
                ) : null}
                {status?.access_token_expires_at ? (
                  <p className="mt-0.5 text-xs text-[var(--muted)]">
                    Acesso válido até {new Date(status.access_token_expires_at).toLocaleString("pt-BR")} — renova
                    sozinho.
                  </p>
                ) : null}
                <div className="mt-3 flex gap-2">
                  <a
                    href="/api/seller/tiktokshop/connect"
                    className="inline-flex flex-1 items-center justify-center rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                  >
                    Reconectar
                  </a>
                  <button
                    type="button"
                    onClick={() => void desconectar()}
                    disabled={disconnecting}
                    className="inline-flex flex-1 items-center justify-center rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10 disabled:opacity-60"
                  >
                    {disconnecting ? "Desconectando..." : "Desconectar"}
                  </button>
                </div>
              </>
            ) : (
              <a
                href="/api/seller/tiktokshop/connect"
                className="flex w-full items-center justify-center rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700"
              >
                Conectar
              </a>
            )}
          </div>
        </>
      )}
      {error ? <p className={cn(DANGER_PREMIUM_TEXT_PRIMARY, "mt-3 text-center text-xs")}>{error}</p> : null}
    </div>
  );
}
