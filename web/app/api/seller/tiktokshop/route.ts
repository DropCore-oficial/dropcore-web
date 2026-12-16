/**
 * GET /api/seller/tiktokshop — status da conexão com o TikTok Shop (sem tokens, via RPC
 * fn_seller_tiktokshop_integracao_status).
 * DELETE /api/seller/tiktokshop — desconecta (remove a linha) — tts_shop_id é único, uma
 * loja TikTok só liga a 1 seller por vez (mesma lição do ml_user_id de 2026-09-22).
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getSellerFromToken } from "@/lib/sellerSessionAuth";
import { logAdminAction } from "@/lib/adminAuditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StatusRow = {
  conectado: boolean;
  tts_seller_name: string | null;
  tts_shop_id: string | null;
  tts_shop_region: string | null;
  access_token_expira_em: string | null;
  refresh_token_expira_em: string | null;
};

export async function GET(req: Request) {
  const seller = await getSellerFromToken(req);
  if (!seller) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }

  const { data, error } = await supabaseAdmin.rpc("fn_seller_tiktokshop_integracao_status", {
    p_seller_id: seller.id,
  });

  if (error) {
    console.error("[seller/tiktokshop GET]", error.message);
    return NextResponse.json({ error: "Erro ao carregar integração TikTok Shop." }, { status: 500 });
  }

  const row = (Array.isArray(data) ? data[0] : data) as StatusRow | null | undefined;

  return NextResponse.json({
    connected: Boolean(row?.conectado),
    shop_name: row?.tts_seller_name ?? null,
    shop_id: row?.tts_shop_id ?? null,
    shop_region: row?.tts_shop_region ?? null,
    access_token_expires_at: row?.access_token_expira_em ?? null,
    refresh_token_expires_at: row?.refresh_token_expira_em ?? null,
  });
}

export async function DELETE(req: Request) {
  const seller = await getSellerFromToken(req);
  if (!seller) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }

  const { error } = await supabaseAdmin.rpc("fn_seller_tiktokshop_integracao_delete", {
    p_seller_id: seller.id,
  });

  if (error) {
    console.error("[seller/tiktokshop DELETE]", error.message);
    return NextResponse.json({ error: "Erro ao desconectar o TikTok Shop." }, { status: 500 });
  }

  await logAdminAction({
    req,
    orgId: seller.org_id,
    actorUserId: seller.user_id,
    action: "marketplace.tiktokshop.desconectar",
    targetTable: "seller_tiktokshop_integrations",
    targetId: seller.id,
  });

  return NextResponse.json({ ok: true, connected: false });
}
