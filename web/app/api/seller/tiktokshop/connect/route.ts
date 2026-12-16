/**
 * GET /api/seller/tiktokshop/connect — redireciona pra tela de autorização do TikTok Shop
 * (services.tiktokshop.com, pelo service_id do app DropCore). Espelho de
 * /api/seller/mercadolivre/connect: link direto sem checar sessão aqui — a troca do código
 * exige sessão autenticada no POST /api/seller/tiktokshop/oauth na volta. O state leva o
 * prefixo "tts_" porque a página de retorno (integracoes-marketplace) é a MESMA do ML — é
 * o prefixo que diz qual painel deve consumir o ?code= (ver TIKTOKSHOP_OAUTH_STATE_PREFIX).
 */
import { NextResponse } from "next/server";
import {
  TIKTOKSHOP_OAUTH_STATE_COOKIE,
  TIKTOKSHOP_OAUTH_STATE_MAX_AGE_SECONDS,
  TIKTOKSHOP_OAUTH_STATE_PREFIX,
  buildTiktokShopAuthorizationUrl,
} from "@/lib/tiktokShopOAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const state = `${TIKTOKSHOP_OAUTH_STATE_PREFIX}${crypto.randomUUID()}`;
    const url = buildTiktokShopAuthorizationUrl(state);
    const res = NextResponse.redirect(url);
    res.cookies.set(TIKTOKSHOP_OAUTH_STATE_COOKIE, state, {
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: TIKTOKSHOP_OAUTH_STATE_MAX_AGE_SECONDS,
    });
    return res;
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: message }, { status: 503 });
  }
}
