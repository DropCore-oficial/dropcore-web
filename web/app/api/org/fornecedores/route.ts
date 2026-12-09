import { NextResponse } from "next/server";
import {
  OrgAuthError,
  orgErrorHttpStatus,
  requireMePermission,
  requireOrgPermission,
} from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { mensalidadeDiaVencimentoHojeSaoPaulo } from "@/lib/mensalidadeDiaVencimento";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const orgId = (searchParams.get("orgId") || "").trim();
    if (!orgId) {
      return NextResponse.json({ error: "orgId é obrigatório" }, { status: 400 });
    }

    await requireOrgPermission(req, orgId, "fornecedores.ver");

    const { data, error } = await supabaseAdmin
      .from("fornecedores")
      .select(
        "id, nome, org_id, status, premium, sla_postagem_dias, janela_validacao_dias, criado_em, cnpj, telefone, email_comercial, opera_no_cd, cd_fulfillment_taxa_valor, chave_pix, nome_banco, nome_no_banco, agencia, conta, tipo_conta"
      )
      .eq("org_id", orgId)
      .order("nome", { ascending: true });

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const [{ data: membros }, { data: invitesAtivos }] = await Promise.all([
      supabaseAdmin.from("org_members").select("fornecedor_id").eq("org_id", orgId).not("fornecedor_id", "is", null),
      supabaseAdmin
        .from("fornecedor_invites")
        .select("fornecedor_id, expira_em")
        .eq("org_id", orgId)
        .eq("usado", false)
        .gte("expira_em", new Date().toISOString()),
    ]);
    const comMembro = new Set((membros ?? []).map((m) => m.fornecedor_id as string));
    const conviteExpiraEmMap = new Map(
      (invitesAtivos ?? []).map((i) => [i.fornecedor_id as string, i.expira_em as string])
    );

    const enriched = (data ?? []).map((f) => ({
      ...f,
      convite_pendente_expira_em: !comMembro.has(f.id) ? conviteExpiraEmMap.get(f.id) ?? null : null,
    }));

    return NextResponse.json(enriched);
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) {
      return NextResponse.json({ error: e.message }, { status: e.statusCode });
    }
    const msg = e instanceof Error ? e.message : "Erro no GET /api/org/fornecedores";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

/**
 * POST /api/org/fornecedores
 * Body: { nome: string }
 * Cria novo fornecedor na org. Apenas admin/owner.
 */
export async function POST(req: Request) {
  try {
    const { org_id } = await requireMePermission(req, "fornecedores.editar");
    const body = await req.json().catch(() => ({}));
    const nome = String(body?.nome ?? "").trim();
    if (!nome) {
      return NextResponse.json({ error: "Nome é obrigatório." }, { status: 400 });
    }

    const { data, error } = await supabaseAdmin
      .from("fornecedores")
      .insert({
        org_id,
        nome,
        status: "ativo",
        mensalidade_dia_vencimento: mensalidadeDiaVencimentoHojeSaoPaulo(),
      })
      .select("id, nome, org_id, status, premium, criado_em")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json(data);
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
