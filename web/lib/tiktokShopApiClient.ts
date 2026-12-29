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

/** Detalhe de 1 produto (GET /products/{id}) — usado pelo alerta de anúncio derrubado:
 * o payload do webhook é só ponteiro, o status real vem sempre daqui. null = falha de
 * API OU produto que não existe mais (quem chama não alarma em cima de null). */
export async function ttsBuscarProduto(
  productId: string,
  ctx: TiktokShopAuthContext
): Promise<TiktokShopProduto | null> {
  const res = await ttsGet<TiktokShopProduto>(`/product/202309/products/${productId}`, ctx);
  if (!res.ok) {
    console.error("[tiktokShopApiClient] ttsBuscarProduto falhou:", productId, res.erro, "code:", res.code);
    return null;
  }
  return res.data?.id ? res.data : null;
}

/** Categoria-folha recomendada pela própria TikTok a partir do título do produto —
 * caminho do publicar com 1 clique (sem pedir cadastro de categoria TikTok ao
 * fornecedor, diferente do ML que usa a aba preenchida no cadastro). Formato da
 * resposta varia na doc (leaf_category_id direto OU cadeia de categorias) — aceita os
 * dois. null = sem recomendação utilizável. */
export async function ttsRecomendarCategoriaId(
  titulo: string,
  ctx: TiktokShopAuthContext
): Promise<{ id: string; nome: string | null } | null> {
  const res = await ttsPost<{
    leaf_category_id?: string | null;
    categories?: Array<{
      id?: string | number;
      name?: string | null;
      local_name?: string | null;
      is_leaf?: boolean;
      level?: number;
    }> | null;
  }>("/product/202309/categories/recommend", ctx, { product_title: titulo });
  if (!res.ok) {
    console.error("[tiktokShopApiClient] ttsRecomendarCategoriaId falhou:", res.erro, "code:", res.code);
    return null;
  }
  if (res.data.leaf_category_id) return { id: String(res.data.leaf_category_id), nome: null };
  const cats = res.data.categories ?? [];
  const folha = cats.find((c) => c.is_leaf) ?? cats[cats.length - 1];
  if (!folha?.id) return null;
  return { id: String(folha.id), nome: folha.local_name?.trim() || folha.name?.trim() || null };
}

export type TtsImagemUseCase = "MAIN_IMAGE" | "ATTRIBUTE_IMAGE" | "DESCRIPTION_IMAGE" | "SIZE_CHART_IMAGE";

/**
 * Sobe uma imagem pro acervo de produto do TikTok (multipart) e devolve a `uri` que o
 * criar/editar produto exige — imagem externa por URL não é aceita, todo arquivo passa
 * por aqui. O corpo multipart NÃO entra na assinatura (regra da doc: só path+query,
 * diferente do JSON) — por isso não usa o ttsRequest.
 */
export async function ttsUploadImagemProduto(
  imagemUrl: string,
  ctx: TiktokShopAuthContext
): Promise<{ ok: true; uri: string } | { ok: false; erro: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45_000);
  let bytes: Uint8Array<ArrayBuffer>;
  let contentType = "image/jpeg";
  try {
    const res = await fetch(imagemUrl, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) return { ok: false, erro: `Download da imagem falhou (HTTP ${res.status}).` };
    contentType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
    bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0) return { ok: false, erro: "Download da imagem veio vazio." };
  } catch (e: unknown) {
    return { ok: false, erro: e instanceof Error ? e.message : "Falha no download da imagem." };
  } finally {
    clearTimeout(timer);
  }
  return ttsUploadImagemBytes(bytes, contentType, "MAIN_IMAGE", ctx);
}

/** Upload de imagem a partir de bytes já em mãos (ex.: tabela de medidas gerada pelo
 * próprio DropCore) — mesmo endpoint multipart do upload por URL. */
export async function ttsUploadImagemBytes(
  bytes: Uint8Array<ArrayBuffer> | Buffer,
  contentType: string,
  useCase: TtsImagemUseCase,
  ctx: TiktokShopAuthContext
): Promise<{ ok: true; uri: string } | { ok: false; erro: string }> {
  const { appKey, appSecret } = getTiktokShopAppCredentials();
  const path = "/product/202309/images/upload";
  // SEM shop_cipher — endpoint de nível de conta; o TikTok recusa com "The 'shop_cipher'
  // query parameter is not required for this endpoint" (erro real, 2026-12-27).
  const query: Record<string, string> = {
    app_key: appKey,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  query.sign = tiktokShopSign(appSecret, path, query);

  const form = new FormData();
  // Cópia pra um ArrayBuffer "puro" — o TS recusa Buffer direto no Blob (o tipo do
  // Buffer admite SharedArrayBuffer, nunca o nosso caso real).
  const blobBytes = new Uint8Array(bytes.byteLength);
  blobBytes.set(bytes);
  form.append("data", new Blob([blobBytes], { type: contentType }), "imagem.jpg");
  form.append("use_case", useCase);

  const res = await fetch(`${TTS_API_BASE}${path}?${new URLSearchParams(query).toString()}`, {
    method: "POST",
    headers: { "x-tts-access-token": ctx.accessToken },
    body: form,
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as TtsEnvelope<{ uri?: string | null }>;
  if (!res.ok || json.code !== 0 || !json.data?.uri) {
    return { ok: false, erro: json.message?.trim() || `TikTok Shop HTTP ${res.status} no upload de imagem` };
  }
  return { ok: true, uri: json.data.uri };
}

export type TtsNovoProdutoSku = {
  sellerSku: string;
  precoBrl: number;
  quantidade: number;
  /** Cor/Tamanho da variante — texto livre (a API aceita name+value_name sem id). */
  atributosVenda: Array<{ nome: string; valor: string }>;
  /** uri (já upada) da foto da variante — vai no 1º atributo de venda (padrão da doc). */
  imagemUri?: string | null;
};

export type TtsCriarProdutoResultado =
  | { ok: true; productId: string; skus: Array<{ id: string; seller_sku: string | null }> }
  | { ok: false; erro: string };

/** Cria UM produto com todas as variantes (modelo do TikTok: 1 produto, N skus com
 * sales_attributes — diferente do ML pai+filhos). O produto nasce em análise do TikTok
 * (status PENDING) antes de ir ao ar. */
export async function ttsCriarProduto(
  payload: {
    titulo: string;
    descricaoHtml: string;
    categoryId: string;
    imagensUri: string[];
    skus: TtsNovoProdutoSku[];
    warehouseId: string | null;
    pesoKg: number | null;
    dimensoesCm: { comprimento: number | null; largura: number | null; altura: number | null };
    /** uri (já upada com use_case SIZE_CHART_IMAGE) — obrigatória em categoria de
     * vestuário ("size chart image is empty", erro real 2026-12-27). */
    sizeChartUri?: string | null;
  },
  ctx: TiktokShopAuthContext
): Promise<TtsCriarProdutoResultado> {
  const body: Record<string, unknown> = {
    save_mode: "LISTING",
    title: payload.titulo,
    description: payload.descricaoHtml,
    category_id: payload.categoryId,
    main_images: payload.imagensUri.map((uri) => ({ uri })),
    skus: payload.skus.map((s) => ({
      seller_sku: s.sellerSku,
      price: { amount: s.precoBrl.toFixed(2), currency: "BRL" },
      inventory: [
        { ...(payload.warehouseId ? { warehouse_id: payload.warehouseId } : {}), quantity: s.quantidade },
      ],
      sales_attributes: s.atributosVenda.map((a, idx) => ({
        name: a.nome,
        value_name: a.valor,
        ...(idx === 0 && s.imagemUri ? { sku_img: { uri: s.imagemUri } } : {}),
      })),
    })),
  };
  if (payload.sizeChartUri) {
    body.size_chart = { image: { uri: payload.sizeChartUri } };
  }
  if (payload.pesoKg != null && payload.pesoKg > 0) {
    body.package_weight = { value: payload.pesoKg.toFixed(3), unit: "KILOGRAM" };
  }
  const { comprimento, largura, altura } = payload.dimensoesCm;
  if (comprimento && largura && altura && comprimento > 0 && largura > 0 && altura > 0) {
    body.package_dimensions = {
      length: String(Math.round(comprimento)),
      width: String(Math.round(largura)),
      height: String(Math.round(altura)),
      unit: "CENTIMETER",
    };
  }

  const res = await ttsPost<{
    product_id?: string | number | null;
    skus?: Array<{ id?: string | number | null; seller_sku?: string | null }> | null;
  }>("/product/202309/products", ctx, body);
  if (!res.ok) return { ok: false, erro: res.erro };
  if (!res.data.product_id) return { ok: false, erro: "TikTok Shop não retornou product_id na criação." };
  return {
    ok: true,
    productId: String(res.data.product_id),
    skus: (res.data.skus ?? [])
      .filter((s) => s?.id != null)
      .map((s) => ({ id: String(s.id), seller_sku: s.seller_sku ?? null })),
  };
}

/** Troca SÓ a tabela de medidas de um produto já publicado (partial edit) — usado pra
 * consertar anúncio publicado com tabela ilegível (tofu da Vercel sem fonte, 28/12). */
export async function ttsAtualizarSizeChart(
  productId: string,
  sizeChartUri: string,
  ctx: TiktokShopAuthContext
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const res = await ttsPost<Record<string, unknown>>(
    `/product/202309/products/${productId}/partial_edit`,
    ctx,
    { size_chart: { image: { uri: sizeChartUri } } }
  );
  if (!res.ok) return { ok: false, erro: res.erro };
  return { ok: true };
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
 * o valor final gravado na resposta (diferente do ML) — a confirmação é feita pelo
 * chamador com uma leitura logo em seguida (ttsBuscarEstoqueProduto), pra pegar clamp/
 * ignore silencioso igual pegamos no ML. */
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

export type TtsInventoryResponse = {
  inventory?: Array<{
    product_id?: string;
    skus?: Array<{
      id?: string;
      seller_sku?: string | null;
      /** Nome do campo varia entre versões/regiões da doc — aceitar os dois. */
      warehouse_inventory?: Array<{
        warehouse_id?: string | null;
        quantity?: number | null;
        available_quantity?: number | null;
      }> | null;
    }> | null;
  }> | null;
};

export type TtsEstoqueLidoSku = { total: number; porWarehouse: Map<string, number> };

/** Achata a resposta do inventory/search em (tts_sku_id → quantidades) — exportada pura
 * pra teste. Campo de quantidade defensivo (quantity/available_quantity, mesmo espírito
 * do `quantity?` dos line_items). */
export function extrairEstoqueLidoInventorySearch(
  data: TtsInventoryResponse
): Map<string, TtsEstoqueLidoSku> {
  const porSkuId = new Map<string, TtsEstoqueLidoSku>();
  for (const produto of data.inventory ?? []) {
    for (const sku of produto.skus ?? []) {
      if (!sku.id) continue;
      const lido: TtsEstoqueLidoSku = { total: 0, porWarehouse: new Map() };
      for (const w of sku.warehouse_inventory ?? []) {
        const qtd = Number(w.quantity ?? w.available_quantity ?? 0);
        if (!Number.isFinite(qtd)) continue;
        lido.total += qtd;
        if (w.warehouse_id) lido.porWarehouse.set(w.warehouse_id, qtd);
      }
      porSkuId.set(sku.id, lido);
    }
  }
  return porSkuId;
}

/** Lê o estoque REAL gravado no TikTok pros SKUs de um produto (POST /inventory/search) —
 * é a confirmação de escrita que a resposta do inventory/update não dá. null = falha de
 * leitura (não dá pra afirmar divergência; quem chama não alarma). */
export async function ttsBuscarEstoqueProduto(
  productId: string,
  ctx: TiktokShopAuthContext
): Promise<Map<string, TtsEstoqueLidoSku> | null> {
  const res = await ttsPost<TtsInventoryResponse>("/product/202309/inventory/search", ctx, {
    product_ids: [productId],
  });
  if (!res.ok) {
    console.error("[tiktokShopApiClient] ttsBuscarEstoqueProduto falhou:", productId, res.erro, "code:", res.code);
    return null;
  }
  return extrairEstoqueLidoInventorySearch(res.data);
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

/**
 * "Arranjar envio" (ship/RTS) de um pacote — degrau que o ML não tem: o TikTok SÓ gera o
 * PDF da etiqueta depois desse POST (erro real do 1º pedido TikTok da vida do sistema,
 * 29/12/2026: "Documents couldn't be printed before shipped"). `handover_method`
 * DROP_OFF = decisão do Sr Stark 29/12 ("hoje nós levamos o pedido" — postagem na
 * agência, não coleta). Idempotente na prática: pacote já despachado volta erro, que o
 * chamador trata como não-fatal.
 */
export async function ttsShipPackage(
  packageId: string,
  ctx: TiktokShopAuthContext,
  handoverMethod: "DROP_OFF" | "PICKUP" = "DROP_OFF"
): Promise<{ ok: boolean; erro: string | null }> {
  const res = await ttsPost<Record<string, unknown>>(
    `/fulfillment/202309/packages/${packageId}/ship`,
    ctx,
    { handover_method: handoverMethod }
  );
  if (!res.ok) return { ok: false, erro: res.erro };
  return { ok: true, erro: null };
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

  const buscarDocumento = () =>
    ttsGet<{ doc_url?: string | null }>(
      `/fulfillment/202309/packages/${packageId}/shipping_documents`,
      ctx,
      { document_type: "SHIPPING_LABEL" }
    );

  let docRes = await buscarDocumento();
  // TikTok não gera o documento antes do ship do pacote ("Documents couldn't be printed
  // before shipped") — arranja o envio (DROP_OFF) e tenta UMA vez de novo na mesma passada.
  if (!docRes.ok && /before shipped|shipping is arranged/i.test(docRes.erro ?? "")) {
    const ship = await ttsShipPackage(packageId, ctx, "DROP_OFF");
    if (!ship.ok) {
      return { pdfBase64: null, erro: `Ship do pacote falhou: ${ship.erro ?? "erro desconhecido"}` };
    }
    docRes = await buscarDocumento();
  }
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
