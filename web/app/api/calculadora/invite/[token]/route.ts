import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { GESTORES_IA_AVULSO_CONTRATO_ANUAL_CARENCIA_DIAS } from "@/lib/gestoresIaAvulsoPlanos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }> };

type InviteRow = {
  id: string;
  token: string;
  email_alvo: string | null;
  validade_dias: number;
  expira_em: string;
  usado: boolean;
  inclui_gestores_ia: boolean;
  gestores_ia_ciclo: "mensal" | "anual" | null;
  gestores_ia_desconto_tipo: "valor" | "percentual" | null;
  gestores_ia_desconto_valor: number | null;
};

async function resolveInvite(token: string): Promise<{ invite: InviteRow | null; error: string | null }> {
  const { data, error } = await supabaseAdmin
    .from("calculadora_invites")
    .select(
      "id, token, email_alvo, validade_dias, expira_em, usado, inclui_gestores_ia, gestores_ia_ciclo, gestores_ia_desconto_tipo, gestores_ia_desconto_valor"
    )
    .eq("token", token)
    .maybeSingle<InviteRow>();

  if (error || !data) return { invite: null, error: "Convite não encontrado." };
  if (data.usado) return { invite: null, error: "Este convite já foi utilizado." };
  if (new Date(data.expira_em).getTime() < Date.now()) {
    return { invite: null, error: "Este convite expirou." };
  }
  return { invite: data, error: null };
}

export async function GET(_req: Request, { params }: Params) {
  try {
    const { token } = await params;
    const { invite, error } = await resolveInvite(token);

    if (!invite || error) {
      return NextResponse.json({ error }, { status: 400 });
    }

    return NextResponse.json({
      ok: true,
      email_alvo: invite.email_alvo,
      validade_dias: invite.validade_dias,
      expira_em: invite.expira_em,
      inclui_gestores_ia: invite.inclui_gestores_ia,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Erro inesperado.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

function computeValidoAte(baseISO: string | null, validadeDias: number): string {
  const now = new Date();
  const base = baseISO ? new Date(baseISO) : now;
  const start = base.getTime() > now.getTime() ? base : now;
  const end = new Date(start.getTime());
  end.setDate(end.getDate() + validadeDias);
  return end.toISOString();
}

function isDuplicateUserError(authErr: { message?: string } | null | undefined): boolean {
  const m = (authErr?.message ?? "").toLowerCase();
  return (
    m.includes("already") ||
    m.includes("registered") ||
    m.includes("exists") ||
    m.includes("duplicate") ||
    m.includes("unique")
  );
}

/** Lista páginas até achar e-mail (convite nominativo). Limite de páginas por segurança. */
async function findUserIdByEmail(emailNorm: string): Promise<string | null> {
  const target = emailNorm.toLowerCase();
  let page = 1;
  const perPage = 200;
  const maxPages = 40;

  while (page <= maxPages) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage });
    if (error) {
      console.error("listUsers:", error.message);
      return null;
    }
    const users = data?.users ?? [];
    const hit = users.find((u) => (u.email ?? "").toLowerCase() === target);
    if (hit?.id) return hit.id;
    if (users.length < perPage) break;
    page += 1;
  }
  return null;
}

export async function POST(req: Request, { params }: Params) {
  try {
    const { token } = await params;
    const { invite, error: inviteError } = await resolveInvite(token);
    if (!invite || inviteError) {
      return NextResponse.json({ error: inviteError }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const email = String(body?.email ?? "").trim().toLowerCase();
    const senha = String(body?.senha ?? "");

    if (!email || !email.includes("@")) {
      return NextResponse.json({ error: "E-mail inválido." }, { status: 400 });
    }
    if (senha.length < 6) {
      return NextResponse.json({ error: "Senha deve ter pelo menos 6 caracteres." }, { status: 400 });
    }
    if (invite.email_alvo && invite.email_alvo.toLowerCase() !== email) {
      return NextResponse.json(
        { error: `Este convite é válido apenas para ${invite.email_alvo}.` },
        { status: 400 },
      );
    }

    // Service role, não anon — achado real 2026-12-01: com a chave anon, signInWithPassword
    // sempre falha com "captcha protection" (projeto tem captcha ligado pro login público),
    // então essa checagem nunca validava senha nenhuma. Chamada 100% server-side.
    const sbAnon = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      { auth: { persistSession: false } },
    );

    const existing = await sbAnon.auth.signInWithPassword({ email, password: senha });
    let userId: string | null = existing.data.user?.id ?? null;
    let linkedExistingAccount = false;

    if (!userId) {
      const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.createUser({
        email,
        password: senha,
        email_confirm: true,
      });

      if (authErr || !authData?.user) {
        const msg = authErr?.message ?? "Erro ao criar conta.";
        const nominativo =
          invite.email_alvo != null && invite.email_alvo.toLowerCase() === email;

        if (isDuplicateUserError(authErr) && nominativo) {
          const existingId = await findUserIdByEmail(email);
          if (!existingId) {
            return NextResponse.json(
              { error: "Conta já existe, mas não foi possível localizar o usuário. Tente /calculadora/login." },
              { status: 500 },
            );
          }
          userId = existingId;
          linkedExistingAccount = true;
        } else if (isDuplicateUserError(authErr)) {
          return NextResponse.json(
            {
              error:
                "Este e-mail já tem conta na DropCore. Entre em /calculadora/login com sua senha. Se esqueceu a senha, use “Esqueci a senha” no login.",
            },
            { status: 400 },
          );
        } else {
          return NextResponse.json({ error: msg }, { status: 500 });
        }
      } else {
        userId = authData.user.id;
      }
    }

    const { data: currentAssin, error: assinReadErr } = await supabaseAdmin
      .from("calculadora_assinantes")
      .select("id, valido_ate, ativo, inclui_gestores_ia")
      .eq("user_id", userId)
      .maybeSingle<{
        id: string;
        valido_ate: string;
        ativo: boolean;
        inclui_gestores_ia: boolean;
      }>();

    if (assinReadErr) {
      return NextResponse.json(
        {
          error:
            "Tabela calculadora_assinantes indisponível. Execute o script create-calculadora-assinantes.sql no Supabase.",
        },
        { status: 503 },
      );
    }

    // Convite com ciclo "anual" escolhido pelo admin aplica direto a mesma regra de
    // carência do fluxo manual (60 dias sem cobrança) em vez dos `validade_dias` genéricos —
    // mantém os dois caminhos consistentes (ver fn_gestores_ia_avulso_contrato_anual_iniciar).
    const escolheuAnualNoConvite = invite.inclui_gestores_ia && invite.gestores_ia_ciclo === "anual";
    const novoValidoAte = escolheuAnualNoConvite
      ? new Date(
          Math.max(
            currentAssin?.valido_ate ? new Date(currentAssin.valido_ate).getTime() : 0,
            Date.now() + GESTORES_IA_AVULSO_CONTRATO_ANUAL_CARENCIA_DIAS * 24 * 60 * 60 * 1000,
          ),
        ).toISOString()
      : computeValidoAte(currentAssin?.valido_ate ?? null, invite.validade_dias);

    const { data: assinUpsert, error: upsertErr } = await supabaseAdmin
      .from("calculadora_assinantes")
      .upsert(
        {
          user_id: userId,
          valido_ate: novoValidoAte,
          ativo: true,
          // Nunca remove o pacote se a conta já tinha — só liga quando o convite usado inclui.
          inclui_gestores_ia: currentAssin?.inclui_gestores_ia === true || invite.inclui_gestores_ia === true,
        },
        { onConflict: "user_id" },
      )
      .select("id")
      .single();

    if (upsertErr) {
      return NextResponse.json({ error: "Erro ao ativar assinatura: " + upsertErr.message }, { status: 500 });
    }

    // Ciclo/desconto só aplicam quando o convite de Gestores de IA especifica — convite sem
    // isso (ou convite só-calculadora) não mexe no que a conta já tinha. Linha-satélite já
    // existe nesse ponto (trigger em calculadora_assinantes garante no insert/upsert acima).
    const planoGestoresIaPatch: Record<string, unknown> = {};
    if (invite.inclui_gestores_ia && invite.gestores_ia_ciclo) {
      planoGestoresIaPatch.gestores_ia_ciclo = invite.gestores_ia_ciclo;
      if (invite.gestores_ia_ciclo === "anual") {
        planoGestoresIaPatch.gestores_ia_contrato_aceite_em = new Date().toISOString();
      }
    }
    if (invite.inclui_gestores_ia && invite.gestores_ia_desconto_tipo) {
      planoGestoresIaPatch.gestores_ia_desconto_tipo = invite.gestores_ia_desconto_tipo;
      planoGestoresIaPatch.gestores_ia_desconto_valor = invite.gestores_ia_desconto_valor;
    }
    if (Object.keys(planoGestoresIaPatch).length > 0) {
      const { error: planoErr } = await supabaseAdmin
        .from("calculadora_assinante_plano_gestores_ia")
        .update(planoGestoresIaPatch)
        .eq("assinante_id", assinUpsert.id);
      if (planoErr) {
        return NextResponse.json({ error: "Erro ao ativar assinatura: " + planoErr.message }, { status: 500 });
      }
    }

    const { error: markErr } = await supabaseAdmin
      .from("calculadora_invites")
      .update({ usado: true, usado_em: new Date().toISOString() })
      .eq("id", invite.id);

    if (markErr) {
      return NextResponse.json(
        { error: "Assinatura criada, mas falhou ao consumir convite: " + markErr.message },
        { status: 500 },
      );
    }

    return NextResponse.json({
      ok: true,
      message: linkedExistingAccount
        ? "Acesso da calculadora atualizado na sua conta. Entre com a senha que você já usa."
        : "Conta criada e assinatura ativada com sucesso.",
      linkedExistingAccount,
      inclui_gestores_ia: invite.inclui_gestores_ia,
    });
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Erro inesperado.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
