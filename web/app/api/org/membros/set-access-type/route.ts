/**
 * POST /api/org/membros/set-access-type
 * Atribui (ou remove, access_type_id=null) um tipo de acesso a um membro operacional. Só
 * owner/admin. Owner/admin nunca precisam disso — já têm acesso completo.
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireAdminForOrgId } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const orgId = (body?.orgId as string | undefined)?.trim();
    const memberId = (body?.memberId as string | undefined)?.trim();
    const accessTypeId = (body?.accessTypeId as string | undefined)?.trim() || null;
    if (!orgId) return NextResponse.json({ error: "orgId é obrigatório." }, { status: 400 });
    if (!memberId) return NextResponse.json({ error: "memberId é obrigatório." }, { status: 400 });

    await requireAdminForOrgId(req, orgId);

    const { data, error } = await supabaseAdmin
      .rpc("fn_org_membro_access_type_set", { p_org_id: orgId, p_member_id: memberId, p_access_type_id: accessTypeId })
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const resultado = data as { ok: boolean; motivo: string | null };
    if (!resultado.ok) return NextResponse.json({ error: resultado.motivo ?? "Não foi possível atribuir." }, { status: 400 });

    return NextResponse.json({ ok: true });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
