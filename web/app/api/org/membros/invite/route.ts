/**
 * POST /api/org/membros/invite
 * Gera link de convite pra colaborador novo da org (ex: operador do CD) definir a própria
 * senha — mesmo padrão de /api/org/fornecedores/[id]/invite, só que pra membro de org.
 * Sempre nasce `operacional` (travado por CHECK no banco, não só aqui) — só owner/admin
 * pode gerar, e promover a admin/owner continua exigindo o fluxo separado
 * (/api/org/membros/set-role, só owner).
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireOrgPermission, getUserIdFromBearerOrCookies } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { resolveInvitePublicOrigin } from "@/lib/appOrigin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const orgId = (body?.orgId as string | undefined)?.trim();
    const email = (body?.email as string | undefined)?.trim()?.toLowerCase();
    const accessTypeId = (body?.accessTypeId as string | undefined)?.trim() || null;
    if (!orgId) return NextResponse.json({ error: "orgId é obrigatório." }, { status: 400 });
    if (!email || !email.includes("@")) return NextResponse.json({ error: "E-mail inválido." }, { status: 400 });

    await requireOrgPermission(req, orgId, "equipe.convidar_remover");
    const user_id = await getUserIdFromBearerOrCookies(req);
    if (!user_id) return NextResponse.json({ error: "Não autenticado" }, { status: 401 });

    const { data: existente } = await supabaseAdmin.rpc("rpc_get_user_id_by_email", { p_email: email });
    if (existente) {
      const { data: jaMembro } = await supabaseAdmin
        .from("org_members")
        .select("id")
        .eq("org_id", orgId)
        .eq("user_id", existente)
        .maybeSingle();
      if (jaMembro) {
        return NextResponse.json({ error: "Esse e-mail já é membro da organização." }, { status: 409 });
      }
    }

    const { data: inviteRow, error: inviteErr } = await supabaseAdmin
      .rpc("fn_org_membro_invite_criar", {
        p_org_id: orgId,
        p_email: email,
        p_criado_por_user_id: user_id,
        p_access_type_id: accessTypeId,
      })
      .single();
    if (inviteErr || !inviteRow) {
      return NextResponse.json({ error: inviteErr?.message ?? "Erro ao gerar convite." }, { status: 500 });
    }

    const { token, expira_em } = inviteRow as { token: string; expira_em: string };
    const baseUrl = resolveInvitePublicOrigin(req);
    const link = `${baseUrl}/org/membros/registrar/${token}`;

    return NextResponse.json({ ok: true, link, expira_em, email });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
