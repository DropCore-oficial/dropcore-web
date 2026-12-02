/**
 * POST /api/org/fornecedores/[id]/invite
 * Gera token de convite para o fornecedor criar login.
 * Apenas admin/owner.
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireMePermission, OrgAuthError, orgErrorHttpStatus } from "@/lib/apiOrgAuth";
import { resolveInvitePublicOrigin } from "@/lib/appOrigin";
import { clampPortalTrialDiasConvite } from "@/lib/portalTrial";
import { applyPortalTrialFromInviteForFornecedor } from "@/lib/applyPortalTrialFromInvite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { org_id } = await requireMePermission(req, "fornecedores.convite");
    const { id: fornecedor_id } = await params;
    const body = await req.json().catch(() => ({}));
    const portal_trial_dias = clampPortalTrialDiasConvite(body?.portal_trial_dias);

    const { data: forn, error: fornErr } = await supabaseAdmin
      .from("fornecedores")
      .select("id, nome")
      .eq("id", fornecedor_id)
      .eq("org_id", org_id)
      .maybeSingle();

    if (fornErr || !forn) {
      return NextResponse.json({ error: "Fornecedor não encontrado." }, { status: 404 });
    }

    const { data: existente } = await supabaseAdmin
      .from("org_members")
      .select("id")
      .eq("org_id", org_id)
      .eq("fornecedor_id", fornecedor_id)
      .limit(1)
      .maybeSingle();

    if (existente) {
      return NextResponse.json(
        { error: "Este fornecedor já possui login ativo." },
        { status: 400 }
      );
    }

    await supabaseAdmin
      .from("fornecedor_invites")
      .update({ usado: true })
      .eq("fornecedor_id", fornecedor_id)
      .eq("usado", false);

    const { data: invite, error: inviteErr } = await supabaseAdmin
      .from("fornecedor_invites")
      .insert({ org_id, fornecedor_id, portal_trial_dias })
      .select("token, expira_em, portal_trial_dias")
      .single();

    if (inviteErr || !invite) {
      return NextResponse.json({ error: inviteErr?.message ?? "Erro ao gerar convite." }, { status: 500 });
    }

    // Trial vale desde a criação do convite — não espera o aceite (senão, sem aceite, nunca é aplicado).
    await applyPortalTrialFromInviteForFornecedor(supabaseAdmin, fornecedor_id, portal_trial_dias);
    // Reativa status caso um convite anterior tenha expirado sem aceite.
    await supabaseAdmin.from("fornecedores").update({ status: "ativo" }).eq("id", fornecedor_id);

    const baseUrl = resolveInvitePublicOrigin(req);
    const link = `${baseUrl}/fornecedor/register/${invite.token}`;

    return NextResponse.json({
      ok: true,
      fornecedor_nome: forn.nome,
      link,
      expira_em: invite.expira_em,
      portal_trial_dias: (invite as { portal_trial_dias?: number }).portal_trial_dias ?? portal_trial_dias,
    });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
