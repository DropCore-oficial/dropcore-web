/**
 * GET  /api/org/access-types?orgId=... — lista tipos de acesso da org + quantos membros usam
 * POST /api/org/access-types — cria ou atualiza (body com `id` = atualiza)
 * Fase 1 do sistema de permissões granulares (ver web/lib/orgPermissions.ts) — só
 * owner/admin mexe aqui. Ainda não liga nenhuma permissão de verdade nas rotas (Fase 2).
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireAdminForOrgId } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { sanitizarPermissoes } from "@/lib/orgPermissions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const orgId = (searchParams.get("orgId") || "").trim();
    if (!orgId) return NextResponse.json({ error: "orgId é obrigatório." }, { status: 400 });
    await requireAdminForOrgId(req, orgId);

    const { data, error } = await supabaseAdmin.rpc("fn_org_access_type_listar", { p_org_id: orgId });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ ok: true, tipos: data ?? [] });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const orgId = (body?.orgId as string | undefined)?.trim();
    const id = (body?.id as string | undefined)?.trim() || null;
    const nome = (body?.nome as string | undefined)?.trim();
    if (!orgId) return NextResponse.json({ error: "orgId é obrigatório." }, { status: 400 });
    if (!nome) return NextResponse.json({ error: "Nome do tipo de acesso é obrigatório." }, { status: 400 });

    const { user_id } = await requireAdminForOrgId(req, orgId);
    const permissoes = sanitizarPermissoes(body?.permissoes);

    const { data, error } = await supabaseAdmin
      .rpc("fn_org_access_type_upsert", { p_org_id: orgId, p_id: id, p_nome: nome, p_permissoes: permissoes, p_user_id: user_id })
      .single();

    if (error) {
      const msg = error.message?.includes("duplicate key") ? "Já existe um tipo de acesso com esse nome." : error.message;
      return NextResponse.json({ error: msg }, { status: 400 });
    }

    return NextResponse.json({ ok: true, tipo: data });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
