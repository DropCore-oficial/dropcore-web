/**
 * OAuth do TikTok Shop (app "DropCore" do Partner Center, tipo Personalizado) — espelho de
 * mercadoLivreOAuth.ts. Fluxo: seller abre o link de autorização do serviço (service_id),
 * autoriza a loja, volta pro redirect com `code` (auth_code) + `state`; troca em
 * auth.tiktok-shops.com. Diferenças vs ML: o token NÃO é OAuth2 padrão (endpoints próprios
 * GET /api/v2/token/get|refresh), access_token dura ~7 dias, refresh_token ~30 dias e as
 * expirações vêm em EPOCH SEGUNDOS (access_token_expire_in), não em "expires_in relativo".
 * Docs: partner.tiktokshop.com/docv2 (guia de autorização 678e3a3292b0f40314a92d75).
 */

const TTS_AUTH_SERVICE_URL = "https://services.tiktokshop.com/open/authorize";
const TTS_TOKEN_BASE = "https://auth.tiktok-shops.com";

/** service_id do app DropCore no Partner Center — identificador público (aparece na URL
 * do painel), não é segredo. Env permite trocar sem deploy se um dia houver outro app.
 * Trocado em 2026-12-19: o app 7719784281572820744 (categoria "Gerenciamento
 * multicanal") foi rejeitado pelo TikTok na Avaliação de aplicativo por conflitar com o
 * modelo de dropshipping do DropCore — categoria de serviço é IMUTÁVEL após criado, por
 * isso um app novo (mesma conta, categoria "Dropshipping") substitui o antigo aqui. */
const TTS_SERVICE_ID_DEFAULT = "7720841234307139380";

/** Mesmo papel do cookie de state do ML: fecha o CSRF do round-trip de autorização.
 * Prefixo "tts_" no VALOR do state também desambigua do callback do ML, já que a página
 * /seller/integracoes-marketplace é redirect dos dois marketplaces. */
export const TIKTOKSHOP_OAUTH_STATE_COOKIE = "tts_oauth_state";
export const TIKTOKSHOP_OAUTH_STATE_MAX_AGE_SECONDS = 1200;
export const TIKTOKSHOP_OAUTH_STATE_PREFIX = "tts_";

export type TiktokShopTokenResponse = {
  access_token: string;
  refresh_token: string;
  /** Epoch em segundos (não relativo). */
  access_token_expire_in: number;
  refresh_token_expire_in: number;
  open_id?: string;
  seller_name?: string;
  seller_base_region?: string;
};

export function getTiktokShopAppCredentials(): { appKey: string; appSecret: string } {
  const appKey = process.env.TIKTOKSHOP_APP_KEY?.trim() ?? "";
  const appSecret = process.env.TIKTOKSHOP_APP_SECRET?.trim() ?? "";
  if (!appKey || !appSecret) {
    throw new Error("TIKTOKSHOP_APP_KEY ou TIKTOKSHOP_APP_SECRET não configurado no servidor.");
  }
  return { appKey, appSecret };
}

export function buildTiktokShopAuthorizationUrl(state: string): string {
  const serviceId = process.env.TIKTOKSHOP_SERVICE_ID?.trim() || TTS_SERVICE_ID_DEFAULT;
  const params = new URLSearchParams({ service_id: serviceId, state });
  return `${TTS_AUTH_SERVICE_URL}?${params.toString()}`;
}

type TtsTokenEnvelope = {
  code?: number;
  message?: string;
  data?: Partial<TiktokShopTokenResponse>;
};

function parseTokenEnvelope(json: TtsTokenEnvelope, contexto: string): TiktokShopTokenResponse {
  // Envelope padrão do TikTok Shop: { code: 0, message: "success", data: {...} } — code != 0
  // é erro mesmo com HTTP 200.
  if (json.code !== 0 || !json.data) {
    throw new Error(json.message?.trim() || `TikTok Shop: falha ao ${contexto}.`);
  }
  const d = json.data;
  if (typeof d.access_token !== "string" || !d.access_token.trim()) {
    throw new Error(`Resposta do TikTok Shop sem access_token ao ${contexto}.`);
  }
  if (typeof d.refresh_token !== "string" || !d.refresh_token.trim()) {
    throw new Error(`Resposta do TikTok Shop sem refresh_token ao ${contexto}.`);
  }
  return {
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    access_token_expire_in: typeof d.access_token_expire_in === "number" ? d.access_token_expire_in : 0,
    refresh_token_expire_in: typeof d.refresh_token_expire_in === "number" ? d.refresh_token_expire_in : 0,
    open_id: d.open_id,
    seller_name: d.seller_name,
    seller_base_region: d.seller_base_region,
  };
}

export async function exchangeTiktokShopAuthCode(authCode: string): Promise<TiktokShopTokenResponse> {
  const { appKey, appSecret } = getTiktokShopAppCredentials();
  const params = new URLSearchParams({
    app_key: appKey,
    app_secret: appSecret,
    auth_code: authCode.trim(),
    grant_type: "authorized_code",
  });
  const res = await fetch(`${TTS_TOKEN_BASE}/api/v2/token/get?${params.toString()}`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as TtsTokenEnvelope;
  if (!res.ok) {
    throw new Error(json.message?.trim() || "Não foi possível trocar o código de autorização do TikTok Shop por tokens.");
  }
  return parseTokenEnvelope(json, "trocar o código de autorização");
}

export async function refreshTiktokShopAccessToken(refreshToken: string): Promise<TiktokShopTokenResponse> {
  const { appKey, appSecret } = getTiktokShopAppCredentials();
  const params = new URLSearchParams({
    app_key: appKey,
    app_secret: appSecret,
    refresh_token: refreshToken.trim(),
    grant_type: "refresh_token",
  });
  const res = await fetch(`${TTS_TOKEN_BASE}/api/v2/token/refresh?${params.toString()}`, {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as TtsTokenEnvelope;
  if (!res.ok) {
    throw new Error(json.message?.trim() || "Não foi possível renovar o token do TikTok Shop.");
  }
  return parseTokenEnvelope(json, "renovar o token");
}

/** Converte a expiração epoch-segundos do TikTok pro ISO que a tabela guarda. 0/inválido = null. */
export function computeTiktokShopExpiresAtIso(epochSeconds: number): string | null {
  if (!Number.isFinite(epochSeconds) || epochSeconds <= 0) return null;
  return new Date(epochSeconds * 1000).toISOString();
}
