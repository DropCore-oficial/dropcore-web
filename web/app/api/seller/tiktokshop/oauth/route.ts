/**
 * POST /api/seller/tiktokshop/oauth — troca o auth_code do TikTok Shop por tokens,
 * descobre a loja autorizada (shop_id + cipher, obrigatórios em toda chamada dali em
 * diante) e persiste tudo via RPC (regra 9 — trilho novo não usa .from()).
 * Espelho de /api/seller/mercadolivre/oauth.
 */
import { NextResponse, type NextRequest } from "next/server";
import { after } from "next/server";
import { sincronizarSkuTiktokShop } from "@/lib/tiktokShopSkuSync";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  TIKTOKSHOP_OAUTH_STATE_COOKIE,
  computeTiktokShopExpiresAtIso,
  exchangeTiktokShopAuthCode,
} from "@/lib/tiktokShopOAuth";
import { ttsBuscarLojasAutorizadas } from "@/lib/tiktokShopApiClient";
import { getSellerFromToken } from "@/lib/sellerSessionAuth";
import { encryptSellerErpSecret } from "@/lib/sellerErpSecretBox";
import { logAdminAction } from "@/lib/adminAuditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function normalizeAuthCode(raw: string): string {
  return raw.trim().slice(0, 1024);
}

export async function POST(req: NextRequest) {
  try {
    const seller = await getSellerFromToken(req);
    if (!seller) {
      return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const code = normalizeAuthCode(String(body?.code ?? ""));
    if (!code) {
      return NextResponse.json({ error: "Informe o código de autorização do TikTok Shop." }, { status: 400 });
    }

    const state = String(body?.state ?? "").trim();
    const expectedState = req.cookies.get(TIKTOKSHOP_OAUTH_STATE_COOKIE)?.value ?? "";
    if (!state || !expectedState || state !== expectedState) {
      return NextResponse.json(
        { error: "Sessão de autorização expirada ou inválida. Volte e conecte de novo." },
        { status: 400 },
      );
    }

    const tokens = await exchangeTiktokShopAuthCode(code);

    // shop_id/cipher vêm de outra chamada (não da troca de token) — sem loja autorizada a
    // conexão é inútil (toda API de pedido/estoque exige shop_cipher), melhor falhar aqui
    // com mensagem clara do que gravar uma conexão capada.
    const lojas = await ttsBuscarLojasAutorizadas(tokens.access_token);
    const loja = lojas?.[0];
    if (!loja) {
      return NextResponse.json(
        { error: "O TikTok Shop autorizou o acesso mas não retornou nenhuma loja. Confira se a conta tem uma loja ativa e tente de novo." },
        { status: 502 },
      );
    }

    const { error: upErr } = await supabaseAdmin.rpc("fn_seller_tiktokshop_integracao_upsert", {
      p_seller_id: seller.id,
      p_org_id: seller.org_id,
      p_open_id: tokens.open_id ?? null,
      p_seller_name: tokens.seller_name ?? null,
      p_shop_id: loja.id,
      p_shop_cipher: loja.cipher,
      p_shop_region: loja.region ?? tokens.seller_base_region ?? null,
      p_access_token: encryptSellerErpSecret(tokens.access_token),
      p_refresh_token: encryptSellerErpSecret(tokens.refresh_token),
      p_access_expires_at: computeTiktokShopExpiresAtIso(tokens.access_token_expire_in),
      p_refresh_expires_at: computeTiktokShopExpiresAtIso(tokens.refresh_token_expire_in),
    });

    if (upErr) {
      console.error("[seller/tiktokshop/oauth POST]", upErr.message);
      // Loja já conectada em OUTRO seller (índice único em tts_shop_id) — mesma situação
      // do ml_user_id UNIQUE do ML: o outro seller precisa desconectar primeiro.
      if (upErr.message.includes("seller_tiktokshop_integrations_shop_id_key")) {
        return NextResponse.json(
          { error: "Essa loja TikTok Shop já está conectada em outra conta do DropCore. Desconecte lá primeiro." },
          { status: 409 },
        );
      }
      return NextResponse.json({ error: "Erro ao salvar tokens do TikTok Shop." }, { status: 500 });
    }

    await logAdminAction({
      req,
      orgId: seller.org_id,
      actorUserId: seller.user_id,
      action: "marketplace.tiktokshop.conectar_oauth",
      targetTable: "seller_tiktokshop_integrations",
      targetId: seller.id,
    });

    // Primeiro mapeamento SKU↔produto em background — o seller não precisa esperar a
    // primeira venda pro vínculo (e o push de estoque) existirem.
    after(() =>
      sincronizarSkuTiktokShop(seller.id).catch((e: unknown) => {
        console.error("[seller/tiktokshop/oauth] sync inicial do mapa de SKU:", e);
      })
    );

    const res = NextResponse.json({
      ok: true,
      oauth_connected: true,
      shop_id: loja.id,
      shop_name: loja.name ?? tokens.seller_name ?? null,
    });
    res.cookies.delete(TIKTOKSHOP_OAUTH_STATE_COOKIE);
    return res;
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Erro inesperado";
    const status = message.includes("TIKTOKSHOP_APP_KEY") ? 503 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
