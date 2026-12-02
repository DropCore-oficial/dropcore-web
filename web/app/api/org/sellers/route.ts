import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireMePermission, OrgAuthError, orgErrorHttpStatus } from "@/lib/apiOrgAuth";
import { mensalidadeDiaVencimentoFromDataEntrada } from "@/lib/mensalidadeDiaVencimento";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Segurança: owner/admin sempre; operacional só com permissão "sellers.ver"/"sellers.editar" (requireMePermission). Dados filtrados por org_id — um seller (cadastro) não tem login; quem acessa é sempre membro da org, vendo só sellers da própria org.
export async function GET(req: Request) {
  try {
    const { org_id } = await requireMePermission(req, "sellers.ver");
    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status")?.trim();
    const q = searchParams.get("q")?.trim().toLowerCase();
    const page = Math.max(1, Number(searchParams.get("page") ?? "1") || 1);
    const limit = Math.min(300, Math.max(1, Number(searchParams.get("limit") ?? "50") || 50));
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    let query = supabaseAdmin
      .from("sellers")
      .select("id, nome, documento, plano, status, saldo_atual, saldo_bloqueado, data_entrada, criado_em, user_id", {
        count: "exact",
      })
      .eq("org_id", org_id)
      .order("nome", { ascending: true })
      .range(from, to);

    if (status && ["ativo", "inativo", "bloqueado"].includes(status)) {
      query = query.eq("status", status);
    }
    if (q) {
      query = query.or(`nome.ilike.%${q}%,documento.ilike.%${q}%`);
    }

    const { data, error, count } = await query;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const { data: invitesAtivos } = await supabaseAdmin
      .from("seller_invites")
      .select("seller_id, expira_em")
      .eq("org_id", org_id)
      .eq("usado", false)
      .gte("expira_em", new Date().toISOString());
    const conviteExpiraEmMap = new Map(
      (invitesAtivos ?? []).map((i) => [i.seller_id as string, i.expira_em as string])
    );

    const enriched = (data ?? []).map((s) => ({
      ...s,
      convite_pendente_expira_em: !s.user_id ? conviteExpiraEmMap.get(s.id) ?? null : null,
    }));

    return NextResponse.json({ items: enriched, total_count: count ?? enriched.length });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}

export async function POST(req: Request) {
  try {
    const { org_id } = await requireMePermission(req, "sellers.editar");
    const body = await req.json();
    const nome = String(body?.nome ?? "").trim();
    const documentoRaw = body?.documento != null ? String(body.documento).trim() : "";
    const documento = documentoRaw === "" ? null : documentoRaw;
    const planoRaw = body?.plano != null ? String(body.plano).trim() : "";
    const planoLc = planoRaw.toLowerCase();
    const plano = planoLc === "pro" ? "Pro" : planoLc === "starter" ? "Starter" : null;
    const status = ["ativo", "inativo", "bloqueado"].includes(String(body?.status ?? "").toLowerCase())
      ? String(body.status).toLowerCase()
      : "ativo";

    if (!nome) return NextResponse.json({ error: "Nome é obrigatório." }, { status: 400 });

    const dataEntrada = body?.data_entrada || new Date().toISOString().slice(0, 10);
    const insertData: Record<string, unknown> = {
      org_id,
      nome,
      documento,
      plano,
      status,
      saldo_atual: 0,
      saldo_bloqueado: 0,
      data_entrada: dataEntrada,
      mensalidade_dia_vencimento: mensalidadeDiaVencimentoFromDataEntrada(String(dataEntrada)),
    };

    if (body?.email !== undefined) insertData.email = body.email ? String(body.email).trim() : null;
    if (body?.telefone !== undefined) insertData.telefone = body.telefone ? String(body.telefone).trim() : null;
    if (body?.cep !== undefined) insertData.cep = body.cep ? String(body.cep).trim() : null;
    if (body?.endereco !== undefined) insertData.endereco = body.endereco ? String(body.endereco).trim() : null;
    if (body?.nome_responsavel !== undefined) insertData.nome_responsavel = body.nome_responsavel ? String(body.nome_responsavel).trim() : null;
    if (body?.cpf_responsavel !== undefined) insertData.cpf_responsavel = body.cpf_responsavel ? String(body.cpf_responsavel).trim() : null;
    if (body?.data_nascimento !== undefined) insertData.data_nascimento = body.data_nascimento ? String(body.data_nascimento).trim() : null;
    if (body?.nome_banco !== undefined) insertData.nome_banco = body.nome_banco ? String(body.nome_banco).trim() : null;
    if (body?.nome_no_banco !== undefined) insertData.nome_no_banco = body.nome_no_banco ? String(body.nome_no_banco).trim() : null;
    if (body?.agencia !== undefined) insertData.agencia = body.agencia ? String(body.agencia).trim() : null;
    if (body?.conta !== undefined) insertData.conta = body.conta ? String(body.conta).trim() : null;
    if (body?.tipo_conta !== undefined) insertData.tipo_conta = body.tipo_conta ? String(body.tipo_conta).trim() : null;

    const { data, error } = await supabaseAdmin
      .from("sellers")
      .insert(insertData)
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json(data);
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
