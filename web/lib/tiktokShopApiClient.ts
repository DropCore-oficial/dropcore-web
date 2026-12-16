/**
 * Cliente autenticado da API do TikTok Shop pro lado servidor — espelho de
 * mercadoLivreApiClient.ts (getValid... + helpers tipados), mas com a camada de assinatura
 * que o TikTok exige em TODA chamada: HMAC-SHA256 de
 *   app_secret + path + (k1v1k2v2... dos query params ordenados, SEM sign/access_token)
 *   + body JSON (quando houver) + app_secret
 * com o próprio app_secret como chave, em hex, no query param `sign` + `timestamp` em
 * segundos. O access_token vai no header `x-tts-access-token`, NUNCA na assinatura.
 * Persistência via RPCs service_role (regra 9) — nada de .from() neste trilho novo.
 * Docs: partner.tiktokshop.com/docv2 (primeira API 678e3a2ac0833b03100a4689).
 */
import { createHmac } from "crypto";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { decryptSellerErpSecret, encryptSellerErpSecret } from "@/lib/sellerErpSecretBox";
import {
  getTiktokShopAppCredentials,
  refreshTiktokShopAccessToken,
  computeTiktokShopExpiresAtIso,
} from "@/lib/tiktokShopOAuth";

const TTS_API_BASE = "https://open-api.tiktokglobalshop.com";

/** Renova com 30min de folga — o token dura ~7 dias, não precisa da margem apertada de 5min do ML. */
const RENOVAR_ANTES_MS = 30 * 60 * 1000;

export type TiktokShopAuthContext = {
  accessToken: string;
  shopCipher: string;
  shopId: string;
  sellerId: string;
};

/** Assinatura exposta pura de propósito (testável sem rede): recebe tudo como valor. */
export function tiktokShopSign(
  appSecret: string,
  path: string,
  query: Record<string, string>,
  bodyJson?: string
): string {
  const ordenado = Object.keys(query)
    .filter((k) => k !== "sign" && k !== "access_token")
    .sort()
    .map((k) => `${k}${query[k]}`)
    .join("");
  const base = `${appSecret}${path}${ordenado}${bodyJson ?? ""}${appSecret}`;
  return createHmac("sha256", appSecret).update(base).digest("hex");
}

type TtsEnvelope<T> = { code?: number; message?: string; data?: T };

async function ttsRequest<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  opts: {
    accessToken: string;
    query?: Record<string, string>;
    body?: unknown;
  }
): Promise<{ ok: true; data: T } | { ok: false; erro: string; code?: number }> {
  const { appKey, appSecret } = getTiktokShopAppCredentials();
  const query: Record<string, string> = {
    ...(opts.query ?? {}),
    app_key: appKey,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const bodyJson = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  query.sign = tiktokShopSign(appSecret, path, query, bodyJson);

  const qs = new URLSearchParams(query).toString();
  const res = await fetch(`${TTS_API_BASE}${path}?${qs}`, {
    method,
    headers: {
      "x-tts-access-token": opts.accessToken,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: bodyJson,
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as TtsEnvelope<T>;
  // Envelope padrão: code 0 = sucesso, mesmo esquema do endpoint de token.
  if (!res.ok || json.code !== 0) {
    return {
      ok: false,
      erro: json.message?.trim() || `TikTok Shop HTTP ${res.status} em ${path}`,
      code: json.code,
    };
  }
  return { ok: true, data: (json.data ?? {}) as T };
}

type IntegracaoRow = {
  seller_id: string;
  org_id: string;
  tts_open_id: string | null;
  tts_seller_name: string | null;
  tts_shop_id: string | null;
  tts_shop_cipher: string | null;
  tts_shop_region: string | null;
  tts_access_token: string | null;
  tts_refresh_token: string | null;
  tts_access_token_expires_at: string | null;
  tts_refresh_token_expires_at: string | null;
};

/**
 * Token válido pronto pra usar (renova sozinho se estiver perto de vencer, persistindo via
 * RPC). null = seller sem conexão TikTok Shop utilizável (nunca conectou, desconectou ou
 * refresh_token venceu — nesse último caso só reautorizar resolve, igual tela do ML).
 */
export async function getValidTiktokShopAccessToken(sellerId: string): Promise<TiktokShopAuthContext | null> {
  const { data, error } = await supabaseAdmin.rpc("fn_seller_tiktokshop_integracao_get", {
    p_seller_id: sellerId,
  });
  if (error) return null;
  const row = (Array.isArray(data) ? data[0] : data) as IntegracaoRow | null | undefined;
  if (!row?.tts_access_token || !row.tts_shop_cipher || !row.tts_shop_id) return null;

  const expiraEm = row.tts_access_token_expires_at ? new Date(row.tts_access_token_expires_at).getTime() : 0;
  const precisaRenovar = !expiraEm || expiraEm - Date.now() < RENOVAR_ANTES_MS;

  if (!precisaRenovar) {
    return {
      accessToken: decryptSellerErpSecret(row.tts_access_token),
      shopCipher: row.tts_shop_cipher,
      shopId: row.tts_shop_id,
      sellerId,
    };
  }

  if (!row.tts_refresh_token) return null;
  const refreshExpira = row.tts_refresh_token_expires_at
    ? new Date(row.tts_refresh_token_expires_at).getTime()
    : 0;
  if (refreshExpira && refreshExpira <= Date.now()) return null; // só reautorizar resolve

  const refreshToken = decryptSellerErpSecret(row.tts_refresh_token);
  const tokens = await refreshTiktokShopAccessToken(refreshToken);

  await supabaseAdmin.rpc("fn_seller_tiktokshop_integracao_tokens_update", {
    p_seller_id: sellerId,
    p_access_token: encryptSellerErpSecret(tokens.access_token),
    p_refresh_token: tokens.refresh_token ? encryptSellerErpSecret(tokens.refresh_token) : null,
    p_access_expires_at: computeTiktokShopExpiresAtIso(tokens.access_token_expire_in),
    p_refresh_expires_at: computeTiktokShopExpiresAtIso(tokens.refresh_token_expire_in),
  });

  return {
    accessToken: tokens.access_token,
    shopCipher: row.tts_shop_cipher,
    shopId: row.tts_shop_id,
    sellerId,
  };
}

export type TiktokShopLojaAutorizada = {
  id: string;
  name: string;
  region: string;
  cipher: string;
  seller_type?: string;
};

/** Lojas que o seller autorizou pro app — chamada logo após o OAuth pra descobrir
 * shop_id/cipher (obrigatórios em toda chamada de loja dali em diante). Não precisa de
 * cipher ainda (é justamente quem devolve o cipher). */
export async function ttsBuscarLojasAutorizadas(
  accessToken: string
): Promise<TiktokShopLojaAutorizada[] | null> {
  const res = await ttsRequest<{ shops?: TiktokShopLojaAutorizada[] }>(
    "GET",
    "/authorization/202309/shops",
    { accessToken }
  );
  if (!res.ok) return null;
  return res.data.shops ?? [];
}

/** GET de loja genérico (shop_cipher embutido) — equivalente do mlGet; os helpers por
 * recurso (pedidos, estoque, etiqueta) das fases 3-5 constroem em cima destes dois. */
export async function ttsGet<T>(
  path: string,
  ctx: TiktokShopAuthContext,
  query?: Record<string, string>
): Promise<{ ok: true; data: T } | { ok: false; erro: string; code?: number }> {
  return ttsRequest<T>("GET", path, {
    accessToken: ctx.accessToken,
    query: { ...(query ?? {}), shop_cipher: ctx.shopCipher },
  });
}

export async function ttsPost<T>(
  path: string,
  ctx: TiktokShopAuthContext,
  body: unknown,
  query?: Record<string, string>
): Promise<{ ok: true; data: T } | { ok: false; erro: string; code?: number }> {
  return ttsRequest<T>("POST", path, {
    accessToken: ctx.accessToken,
    query: { ...(query ?? {}), shop_cipher: ctx.shopCipher },
    body,
  });
}
