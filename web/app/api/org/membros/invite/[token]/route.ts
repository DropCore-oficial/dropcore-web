/**
 * GET  /api/org/membros/invite/[token] — valida token e retorna org/email (tela pública)
 * POST /api/org/membros/invite/[token] — pessoa define a senha, cria conta e vira membro
 *   Body POST: { senha: string }
 *
 * Mesma lógica de /api/fornecedor/invite/[token] (cria conta nova; se o e-mail já tem conta,
 * confirma a senha e reusa o user_id) — só que o vínculo final é em org_members via
 * fn_org_membro_invite_aceitar, sempre role_base='operacional' (travado no banco).
 */
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }> };

function isEmailAlreadyRegisteredError(msg: string): boolean {
  const m = msg.toLowerCase();
  return (
    m.includes("already") || m.includes("registered") || m.includes("exists") ||
    m.includes("duplicate") || m.includes("já foi regist") || m.includes("already been registered")
  );
}

/**
 * Service role, não anon — achado real 2026-12-01 testando o convite ao vivo: com a chave
 * anon, `signInWithPassword` sempre falhava com "captcha protection" (projeto tem captcha
 * ligado pro login público), então essa verificação nunca validava senha nenhuma, certa ou
 * errada. Chamada 100% server-side; não amplia o que o servidor já pode fazer via supabaseAdmin.
 */
async function verifyExistingUserPassword(email: string, password: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRole) return { ok: false as const, error: "Configuração do servidor incompleta." };
  const client = createClient(url, serviceRole, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    return { ok: false as const, error: "Este e-mail já tem conta. Confirme a senha ou use «Esqueci a senha» no login." };
  }
  await client.auth.signOut();
  return { ok: true as const, userId: data.user.id };
}

export async function GET(_req: Request, { params }: Params) {
  try {
    const { token } = await params;
    const { data, error } = await supabaseAdmin.rpc("fn_org_membro_invite_validar", { p_token: token }).single();
    if (error || !data) {
      return NextResponse.json({ error: "Convite não encontrado." }, { status: 400 });
    }
    const row = data as { org_nome: string; email: string; valido: boolean; motivo: string | null };
    if (!row.valido) {
      return NextResponse.json({ error: row.motivo ?? "Convite inválido." }, { status: 400 });
    }
    return NextResponse.json({ ok: true, org_nome: row.org_nome, email: row.email });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request, { params }: Params) {
  try {
    const { token } = await params;
    const { data: validacao, error: valErr } = await supabaseAdmin
      .rpc("fn_org_membro_invite_validar", { p_token: token })
      .single();
    if (valErr || !validacao) {
      return NextResponse.json({ error: "Convite não encontrado." }, { status: 400 });
    }
    const invite = validacao as { email: string; valido: boolean; motivo: string | null };
    if (!invite.valido) {
      return NextResponse.json({ error: invite.motivo ?? "Convite inválido." }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const senha = String(body?.senha ?? "");
    if (!senha || senha.length < 6) {
      return NextResponse.json({ error: "Senha deve ter pelo menos 6 caracteres." }, { status: 400 });
    }

    const email = invite.email;
    const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.createUser({
      email,
      password: senha,
      email_confirm: true,
    });

    let user_id: string | undefined;
    if (authErr || !authData?.user) {
      const msg = authErr?.message ?? "Erro ao criar conta.";
      if (isEmailAlreadyRegisteredError(msg)) {
        const verified = await verifyExistingUserPassword(email, senha);
        if (!verified.ok) return NextResponse.json({ error: verified.error }, { status: 400 });
        user_id = verified.userId;
      } else {
        return NextResponse.json({ error: msg }, { status: 500 });
      }
    } else {
      user_id = authData.user.id;
    }

    const { data: aceite, error: aceiteErr } = await supabaseAdmin
      .rpc("fn_org_membro_invite_aceitar", { p_token: token, p_user_id: user_id! })
      .single();
    if (aceiteErr || !aceite) {
      return NextResponse.json({ error: aceiteErr?.message ?? "Erro ao vincular conta." }, { status: 500 });
    }
    const resultado = aceite as { ok: boolean; motivo: string | null; org_id: string | null };
    if (!resultado.ok) {
      return NextResponse.json({ error: resultado.motivo ?? "Não foi possível aceitar o convite." }, { status: 400 });
    }

    return NextResponse.json({ ok: true, message: "Conta criada. Pode fazer login." });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
