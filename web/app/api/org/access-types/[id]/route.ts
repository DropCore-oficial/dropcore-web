/**
 * DELETE /api/org/access-types/[id]?orgId=...
 * Exclui tipo de acesso — membros que usavam voltam pra null automaticamente (FK ON DELETE
 * SET NULL). Só owner/admin.
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireAdminForOrgId } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { searchParams } = new URL(req.url);
    const orgId = (searchParams.get("orgId") || "").trim();
    if (!orgId) return NextResponse.json({ error: "orgId é obrigatório." }, { status: 400 });
    await requireAdminForOrgId(req, orgId);

    const { id } = await params;
    const { data, error } = await supabaseAdmin.rpc("fn_org_access_type_excluir", { p_org_id: orgId, p_id: id }).maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "Tipo de acesso não encontrado." }, { status: 404 });

    return NextResponse.json({ ok: true });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
