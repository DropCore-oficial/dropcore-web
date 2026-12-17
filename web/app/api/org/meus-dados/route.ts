/**
 * GET/PATCH /api/org/meus-dados — telefone de alerta por WhatsApp do próprio colaborador
 * staff (owner/admin/operacional — operacional incluído em 2026-12-17 a pedido do Sr
 * Stark: "arruma pros membros do admin adicionar o WhatsApp também"; antes só
 * owner/admin e a Geovana ficava de fora). Mesmo critério do e-mail: telefone cadastrado
 * = recebe, sem opt-in separado (pedido explícito do Sr Stark, 2026-12-04). Nome de
 * exibição e senha continuam só via Supabase Auth direto no front
 * (app/org/meus-dados/page.tsx) — aqui é só o que precisa gravar em org_members (regra
 * inegociável 9 do CLAUDE.md: leitura/escrita nova sempre via RPC).
 */
import { NextResponse } from "next/server";
import { OrgAuthError, getMe } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function jsonNoStore(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET(req: Request) {
  try {
    const me = await getMe(req);
    if (me.role_base !== "owner" && me.role_base !== "admin" && me.role_base !== "operacional") {
      return jsonNoStore({ elegivel_whatsapp: false });
    }

    const { data, error } = await supabaseAdmin.rpc("fn_whatsapp_destinatario_por_user_id", {
      p_user_id: me.user_id,
    });
    if (error) return jsonNoStore({ error: error.message }, 500);

    const row = Array.isArray(data) ? data[0] : null;
    return jsonNoStore({
      elegivel_whatsapp: true,
      telefone: row?.telefone ?? "",
    });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return jsonNoStore({ error: e.message }, e.statusCode);
    const msg = e instanceof Error ? e.message : "Erro interno";
    return jsonNoStore({ error: msg }, 500);
  }
}

export async function PATCH(req: Request) {
  try {
    const me = await getMe(req);
    if (me.role_base !== "owner" && me.role_base !== "admin" && me.role_base !== "operacional") {
      return jsonNoStore({ error: "Alerta por WhatsApp é só pra membros staff da organização." }, 403);
    }

    const body = await req.json().catch(() => ({}));
    const telefone = String(body?.telefone ?? "").trim();

    if (telefone.replace(/\D/g, "").length < 10) {
      return jsonNoStore(
        { error: "Informe um telefone com DDD (mínimo 10 dígitos) — alerta administrativo é obrigatório pra owner/admin." },
        400,
      );
    }

    const { error } = await supabaseAdmin.rpc("fn_org_member_telefone_set", {
      p_user_id: me.user_id,
      p_telefone: telefone,
    });
    if (error) return jsonNoStore({ error: error.message }, 500);

    return jsonNoStore({ ok: true });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return jsonNoStore({ error: e.message }, e.statusCode);
    const msg = e instanceof Error ? e.message : "Erro interno";
    return jsonNoStore({ error: msg }, 500);
  }
}
