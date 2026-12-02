/**
 * DELETE /api/org/mensalidades/[id] — Remove mensalidade pendente (erro de geração ou teste).
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireMePermission, OrgAuthError, orgErrorHttpStatus } from "@/lib/apiOrgAuth";
import { logAdminAction } from "@/lib/adminAuditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { user_id, org_id } = await requireMePermission(req, "mensalidades.excluir");
    const { id } = await params;

    const { data: row, error: fetchErr } = await supabaseAdmin
      .from("financial_mensalidades")
      .select("id, status")
      .eq("id", id)
      .eq("org_id", org_id)
      .maybeSingle();

    if (fetchErr) return NextResponse.json({ error: fetchErr.message }, { status: 500 });
    if (!row) {
      return NextResponse.json({ error: "Mensalidade não encontrada." }, { status: 404 });
    }
    if (!["pendente", "inadimplente"].includes(row.status)) {
      return NextResponse.json(
        { error: "Só é possível excluir mensalidades ainda não pagas (pendente ou inadimplente)." },
        { status: 400 }
      );
    }

    const { error: delErr } = await supabaseAdmin
      .from("financial_mensalidades")
      .delete()
      .eq("id", id)
      .eq("org_id", org_id);

    if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 });

    await logAdminAction({
      req,
      orgId: org_id,
      actorUserId: user_id,
      action: "mensalidade.excluir",
      targetTable: "financial_mensalidades",
      targetId: id,
      detalhes: { status_anterior: row.status },
    });

    return NextResponse.json({ ok: true });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
