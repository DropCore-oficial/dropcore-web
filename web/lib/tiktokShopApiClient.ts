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
  // DEBUG TEMPORÁRIO 2026-12-19 — remover depois de achar o 106001 (nunca loga o valor
  // inteiro, só fingerprint parcial pra comparar com o Partner Center sem expor segredo).
  console.error(
    "[tiktokShopApiClient][DEBUG fingerprint]",
    "appKey:", appKey.length, appKey.slice(0, 3) + "..." + appKey.slice(-2),
    "appSecret:", appSecret.length, appSecret.slice(0, 4) + "..." + appSecret.slice(-4)
  );
  const query: Record<string, string> = {
    ...(opts.query ?? {}),
    app_key: appKey,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const bodyJson = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  query.sign = tiktokShopSign(appSecret, path, query, bodyJson);

  const qs = new URLSearchParams(query).toString();
  // DEBUG TEMPORÁRIO 2026-12-19 — timestamp/sign não são segredo (sign é hash de saída,
  // não dá pra reverter pro appSecret); token só fingerprint parcial.
  console.error(
    "[tiktokShopApiClient][DEBUG request]",
    "path:", path,
    "timestamp:", query.timestamp,
    "sign:", query.sign,
    "token:", opts.accessToken.length, opts.accessToken.slice(0, 4) + "..." + opts.accessToken.slice(-4)
  );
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
  const rawText = await res.text();
  console.error("[tiktokShopApiClient][DEBUG response]", "status:", res.status, "body:", rawText);
  let json: TtsEnvelope<T>;
  try {
    json = JSON.parse(rawText || "{}") as TtsEnvelope<T>;
  } catch {
    json = {};
  }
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
  if (!res.ok) {
    // Achado ao vivo 2026-12-18: essa falha virava sempre o mesmo 502 genérico
    // "não retornou nenhuma loja" tanto pra erro real da API (assinatura, token) quanto
    // pra shops:[] de verdade — sem logar a mensagem da TikTok não dava pra distinguir.
    console.error("[tiktokShopApiClient] ttsBuscarLojasAutorizadas falhou:", res.erro, "code:", res.code);
    return null;
  }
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

/**
 * Valida a assinatura que o TikTok manda no header `Authorization` de cada webhook:
 * HMAC-SHA256 de (app_key + corpo cru da requisição) com o app_secret como chave, em hex.
 * Pura de propósito (testável sem rede) — o corpo tem que ser o TEXTO CRU exatamente como
 * chegou (JSON.parse + stringify reordena/reescapa e muda o hex).
 */
export function tiktokShopWebhookSignatureValida(
  appKey: string,
  appSecret: string,
  rawBody: string,
  authorizationHeader: string | null | undefined
): boolean {
  const recebida = (authorizationHeader ?? "").trim();
  if (!recebida) return false;
  const esperada = createHmac("sha256", appSecret).update(`${appKey}${rawBody}`).digest("hex");
  return recebida === esperada;
}

export type TiktokShopLineItem = {
  id?: string;
  product_id?: string;
  product_name?: string | null;
  sku_id?: string;
  seller_sku?: string | null;
  sale_price?: string | number | null;
  /** O TikTok representa cada UNIDADE como um line_item separado (sem quantity) — o campo
   * fica aqui só como defesa caso algum payload futuro venha agregado. */
  quantity?: number;
};

export type TiktokShopPedidoDetalhe = {
  id: string;
  status: string;
  create_time?: number;
  update_time?: number;
  payment?: { total_amount?: string | number | null; currency?: string | null } | null;
  recipient_address?: {
    name?: string | null;
    district_info?: Array<{ address_level_name?: string | null; address_name?: string | null }> | null;
  } | null;
  line_items?: TiktokShopLineItem[];
  /** Pacote(s) do envio — é por package_id que a etiqueta (shipping document) é buscada. */
  packages?: Array<{ id?: string | null }> | null;
  tracking_number?: string | null;
};

/** Detalhe de 1 pedido — GET /order/202309/orders aceita lista de ids; aqui sempre 1. */
export async function ttsBuscarPedidoDetalhe(
  orderId: string,
  ctx: TiktokShopAuthContext
): Promise<{ ok: true; order: TiktokShopPedidoDetalhe | null } | { ok: false; erro: string }> {
  const res = await ttsGet<{ orders?: TiktokShopPedidoDetalhe[] }>("/order/202309/orders", ctx, {
    ids: orderId,
  });
  if (!res.ok) return { ok: false, erro: res.erro };
  return { ok: true, order: res.data.orders?.[0] ?? null };
}

export type TiktokShopProdutoSku = {
  id: string;
  seller_sku?: string | null;
};

export type TiktokShopProduto = {
  id: string;
  title?: string | null;
  status?: string | null;
  skus?: TiktokShopProdutoSku[];
};

/** Catálogo do seller no TikTok (ativos + desativados pelo seller — espelho do "ativos +
 * pausados" do ML: o vínculo SKU↔produto tem que sobreviver a produto desativado, senão
 * nunca é remapeado quando reativar). Pagina até esgotar. */
export async function ttsBuscarTodosProdutos(ctx: TiktokShopAuthContext): Promise<TiktokShopProduto[] | null> {
  const produtos: TiktokShopProduto[] = [];
  for (const status of ["ACTIVATE", "SELLER_DEACTIVATED"]) {
    let pageToken = "";
    while (true) {
      const res = await ttsPost<{ products?: TiktokShopProduto[]; next_page_token?: string | null }>(
        "/product/202309/products/search",
        ctx,
        { status },
        { page_size: "100", ...(pageToken ? { page_token: pageToken } : {}) }
      );
      if (!res.ok) return produtos.length > 0 ? produtos : null;
      produtos.push(...(res.data.products ?? []));
      pageToken = res.data.next_page_token ?? "";
      if (!pageToken || (res.data.products ?? []).length === 0) break;
    }
  }
  return produtos;
}

export type TiktokShopWarehouse = {
  id: string;
  type?: string | null;
  effect_status?: string | null;
  is_default?: boolean;
};

/** Armazéns da loja — o update de estoque pede warehouse_id quando a loja tem mais de um;
 * usamos sempre o de venda (SALES_WAREHOUSE) habilitado, preferindo o default. */
export async function ttsBuscarWarehouseVendaId(ctx: TiktokShopAuthContext): Promise<string | null> {
  const res = await ttsGet<{ warehouses?: TiktokShopWarehouse[] }>("/logistics/202309/warehouses", ctx);
  if (!res.ok) return null;
  const vendas = (res.data.warehouses ?? []).filter(
    (w) => (w.type ?? "SALES_WAREHOUSE") === "SALES_WAREHOUSE" && (w.effect_status ?? "ENABLED") === "ENABLED"
  );
  return (vendas.find((w) => w.is_default) ?? vendas[0])?.id ?? null;
}

/** Atualiza estoque de SKUs de UM produto (POST /inventory/update). O TikTok não devolve
 * o valor final gravado (diferente do ML, que confirma e já nos pegou clampando em
 * silêncio) — por enquanto sucesso = code 0; conferência de divergência fica pra quando
 * houver endpoint de leitura barato na Fase 6. */
export async function ttsAtualizarEstoque(
  productId: string,
  atualizacoes: Array<{ skuId: string; quantidade: number }>,
  warehouseId: string | null,
  ctx: TiktokShopAuthContext
): Promise<{ ok: true } | { ok: false; erro: string; code?: number }> {
  const res = await ttsPost<Record<string, never>>(
    `/product/202309/products/${productId}/inventory/update`,
    ctx,
    {
      skus: atualizacoes.map((a) => ({
        id: a.skuId,
        inventory: [{ ...(warehouseId ? { warehouse_id: warehouseId } : {}), quantity: a.quantidade }],
      })),
    }
  );
  if (!res.ok) return { ok: false, erro: res.erro, code: res.code };
  return { ok: true };
}

export type TiktokShopReturn = {
  return_id: string;
  order_id: string;
  /** REFUND (só reembolso, peça fica com o cliente) | RETURN_AND_REFUND (peça volta) |
   * CANCEL (cancelamento pré-envio — tratado pelo fluxo de cancelamento, não aqui). */
  return_type?: string | null;
  return_status?: string | null;
  return_reason?: string | null;
  return_reason_text?: string | null;
};

/** Devoluções/reembolsos de um pedido — explícito na API do TikTok (diferente do ML, que
 * exige heurística em cima de claims). */
export async function ttsBuscarReturnsPorPedido(
  orderId: string,
  ctx: TiktokShopAuthContext
): Promise<TiktokShopReturn[] | null> {
  const res = await ttsPost<{ return_orders?: TiktokShopReturn[] }>(
    "/return_refund/202309/returns/search",
    ctx,
    { order_ids: [orderId] },
    { page_size: "20" }
  );
  if (!res.ok) return null;
  return res.data.return_orders ?? [];
}

export type TtsEtiquetaPdfResultado = { pdfBase64: string | null; erro: string | null };

/**
 * Etiqueta real de envio (PDF) de um pedido — espelho de mlBuscarEtiquetaPdf: pedido →
 * package_id → shipping document (doc_url) → download do PDF em base64. Erro em qualquer
 * etapa volta como texto pro retry gravar em etiqueta_ml_ultimo_erro (coluna reusada,
 * nome histórico) e tentar de novo depois — etiqueta ainda não liberada NÃO é exceção.
 */
export async function ttsBuscarEtiquetaPdf(
  orderId: string,
  ctx: TiktokShopAuthContext
): Promise<TtsEtiquetaPdfResultado> {
  const orderRes = await ttsBuscarPedidoDetalhe(orderId, ctx);
  if (!orderRes.ok) return { pdfBase64: null, erro: orderRes.erro };
  const packageId = orderRes.order?.packages?.find((p) => p?.id)?.id ?? null;
  if (!packageId) return { pdfBase64: null, erro: "Pedido ainda sem package_id no TikTok Shop." };

  const docRes = await ttsGet<{ doc_url?: string | null }>(
    `/fulfillment/202309/packages/${packageId}/shipping_documents`,
    ctx,
    { document_type: "SHIPPING_LABEL" }
  );
  if (!docRes.ok) return { pdfBase64: null, erro: docRes.erro };
  const docUrl = docRes.data.doc_url;
  if (!docUrl) return { pdfBase64: null, erro: "TikTok Shop ainda não liberou o documento de envio (sem doc_url)." };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45_000);
  try {
    const res = await fetch(docUrl, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) return { pdfBase64: null, erro: `Download da etiqueta falhou (HTTP ${res.status}).` };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) return { pdfBase64: null, erro: "Download da etiqueta veio vazio." };
    return { pdfBase64: buf.toString("base64"), erro: null };
  } catch (e: unknown) {
    return { pdfBase64: null, erro: e instanceof Error ? e.message : "Falha no download da etiqueta." };
  } finally {
    clearTimeout(timer);
  }
}

/** Pedidos recentes aguardando despacho — rede de segurança da reconciliação (espelho de
 * buscarPedidosRecentes do ML). Pagina via page_token até o limite. */
export async function ttsBuscarPedidosRecentes(
  ctx: TiktokShopAuthContext,
  janelaHoras: number,
  maxPedidos: number
): Promise<string[] | null> {
  const agora = Math.floor(Date.now() / 1000);
  const ids: string[] = [];
  let pageToken = "";
  while (ids.length < maxPedidos) {
    const res = await ttsPost<{ orders?: Array<{ id: string }>; next_page_token?: string | null }>(
      "/order/202309/orders/search",
      ctx,
      {
        order_status: "AWAITING_SHIPMENT",
        create_time_ge: agora - janelaHoras * 3600,
        create_time_lt: agora,
      },
      { page_size: "50", ...(pageToken ? { page_token: pageToken } : {}) }
    );
    if (!res.ok) return ids.length > 0 ? ids : null;
    ids.push(...(res.data.orders ?? []).map((o) => String(o.id)));
    pageToken = res.data.next_page_token ?? "";
    if (!pageToken || (res.data.orders ?? []).length === 0) break;
  }
  return ids.slice(0, maxPedidos);
}
