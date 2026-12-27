/**
 * Alerta de anúncio derrubado pelo TikTok Shop — reage ao webhook PRODUCT_STATUS_CHANGE
 * (type 5): quando a PLATAFORMA desativa/congela um produto, o seller é avisado na hora
 * (sino + e-mail). Sem isso ele só descobre quando a venda para (mesma lógica do alerta
 * de conexão ML quebrada: incidente silencioso = descoberta tardia).
 *
 * Nunca confia no payload do webhook — rebusca o produto na API com o token do seller e
 * decide pelo status real. Seller desativar o próprio anúncio NÃO alerta (não é
 * incidente); produto que sumiu da API (excluído) também não — a limpeza do sku map já
 * cuida do vínculo morto.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getValidTiktokShopAccessToken, ttsBuscarProduto } from "@/lib/tiktokShopApiClient";
import { notifyUserEmail } from "@/lib/notifyEmail";

const TIPO_NOTIFICACAO = "tiktok_anuncio_derrubado" as const;

/** Só status em que foi o TIKTOK que tirou o anúncio do ar. */
const STATUS_DERRUBADO = new Set(["PLATFORM_DEACTIVATED", "FREEZE"]);

/** O TikTok reenvia/encadeia eventos do mesmo produto — 1 aviso por produto a cada 24h. */
const DEDUPE_JANELA_MS = 24 * 60 * 60 * 1000;

export async function processarStatusProdutoTiktok(params: {
  sellerId: string;
  orgId: string;
  productId: string;
}): Promise<void> {
  const ctx = await getValidTiktokShopAccessToken(params.sellerId);
  if (!ctx) return;

  const produto = await ttsBuscarProduto(params.productId, ctx);
  const status = produto?.status?.trim().toUpperCase() ?? "";
  if (!produto || !STATUS_DERRUBADO.has(status)) return;

  const { data: sellerRow } = await supabaseAdmin
    .from("sellers")
    .select("user_id")
    .eq("id", params.sellerId)
    .maybeSingle();
  const userId = sellerRow?.user_id ?? null;
  if (!userId) return;

  const corte = new Date(Date.now() - DEDUPE_JANELA_MS).toISOString();
  const { data: recentes } = await supabaseAdmin
    .from("notifications")
    .select("id")
    .eq("user_id", userId)
    .eq("tipo", TIPO_NOTIFICACAO)
    .gte("criado_em", corte)
    .contains("metadata", { tts_product_id: params.productId })
    .limit(1);
  if (recentes?.length) return;

  const nome = produto.title?.trim() || params.productId;
  const situacao = status === "FREEZE" ? "congelou" : "desativou";
  const titulo = "TikTok Shop tirou um anúncio seu do ar";
  const mensagem = `O TikTok Shop ${situacao} o anúncio "${nome}" — ninguém consegue comprar esse produto no TikTok enquanto ele estiver assim. Não é um erro do DropCore: abra o Seller Center do TikTok pra ver o motivo (geralmente política de produto ou pendência de cadastro) e corrigir.`;

  await supabaseAdmin.from("notifications").insert({
    user_id: userId,
    tipo: TIPO_NOTIFICACAO,
    titulo,
    mensagem,
    metadata: {
      seller_id: params.sellerId,
      org_id: params.orgId,
      tts_product_id: params.productId,
      status,
    },
  });

  await notifyUserEmail({
    userId,
    subject: `🚨 ${titulo}`,
    titulo,
    mensagem,
    ctaUrl: "https://seller-br.tiktok.com",
    ctaLabel: "Abrir Seller Center do TikTok",
  });
}

export { TIPO_NOTIFICACAO as NOTIFICACAO_TIPO_TIKTOK_ANUNCIO_DERRUBADO };
