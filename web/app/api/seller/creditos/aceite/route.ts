/**
 * GET/POST /api/seller/creditos/aceite
 * Aceite retroativo das regras de crédito pra recargas lançadas manualmente pelo admin
 * (depósito aprovado sem credito_aceite_em — caso Vinz/Coimbra, decisão 2026-12-08).
 * GET: lista as recargas pendentes de aceite do seller logado (alimenta o modal).
 * POST: registra o aceite (versão atual dos termos) em TODAS as pendentes de uma vez.
 * Leitura/escrita via RPC SECURITY DEFINER (regra inegociável 9) — a rota valida o dono.
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { createClient } from "@supabase/supabase-js";
import { SELLER_CREDITO_TERMOS_VERSAO } from "@/lib/sellerCreditoTermos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function sellerDoToken(req: Request): Promise<{ sellerId: string } | { error: NextResponse }> {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!token) {
    return { error: NextResponse.json({ error: "Sem token de autenticação." }, { status: 401 }) };
  }

  const sbAnon = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false } }
  );
  const { data: userData, error: userErr } = await sbAnon.auth.getUser(token);
  if (userErr || !userData?.user) {
    return { error: NextResponse.json({ error: "Token inválido ou expirado." }, { status: 401 }) };
  }

  const { data: seller, error: sellerErr } = await supabaseAdmin
    .from("sellers")
    .select("id")
    .eq("user_id", userData.user.id)
    .maybeSingle();
  if (sellerErr || !seller) {
    return { error: NextResponse.json({ error: "Seller não encontrado." }, { status: 404 }) };
  }

  return { sellerId: seller.id as string };
}

export async function GET(req: Request) {
  const resolved = await sellerDoToken(req);
  if ("error" in resolved) return resolved.error;

  const { data, error } = await supabaseAdmin.rpc("fn_seller_creditos_aceite_pendente", {
    p_seller_id: resolved.sellerId,
  });
  if (error) {
    return NextResponse.json({ error: "Falha ao consultar recargas pendentes de aceite." }, { status: 500 });
  }

  return NextResponse.json({
    pendentes: data ?? [],
    termos_versao: SELLER_CREDITO_TERMOS_VERSAO,
  });
}

export async function POST(req: Request) {
  const resolved = await sellerDoToken(req);
  if ("error" in resolved) return resolved.error;

  const body = await req.json().catch(() => null);
  if (body?.aceite !== true) {
    return NextResponse.json({ error: "É necessário aceitar as regras de créditos." }, { status: 400 });
  }

  const { data: atualizados, error } = await supabaseAdmin.rpc("fn_seller_creditos_aceite_registrar", {
    p_seller_id: resolved.sellerId,
    p_versao: SELLER_CREDITO_TERMOS_VERSAO,
  });
  if (error) {
    return NextResponse.json({ error: "Falha ao registrar o aceite." }, { status: 500 });
  }

  return NextResponse.json({ ok: true, recargas_aceitas: atualizados ?? 0 });
}
