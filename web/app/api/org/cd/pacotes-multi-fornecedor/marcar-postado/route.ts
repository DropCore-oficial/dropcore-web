/**
 * POST /api/org/cd/pacotes-multi-fornecedor/marcar-postado
 * Marca como postadas TODAS as pontas de 1 pacote da fila de despacho do CD de uma vez —
 * funciona pra pacote de 1 fornecedor só ou de 2+ juntos. Fisicamente é 1 ação só (1 caixa
 * postada), mas cada ponta continua promovendo o próprio ledger financeiro separado
 * (`promoverPedidoParaPostado` já isola por `pedido_id`/`ledger_id`, nada de dinheiro se
 * mistura entre fornecedores).
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireOrgPermission, getUserIdFromBearerOrCookies } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { promoverPedidoParaPostado } from "@/lib/pedidoPostadoPromote";
import { logAdminAction } from "@/lib/adminAuditLog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as { orgId?: string; ids?: unknown };
    const orgId = (body.orgId || "").trim();
    if (!orgId) return NextResponse.json({ error: "orgId é obrigatório." }, { status: 400 });
    const staff = await requireOrgPermission(req, orgId, "cd.despacho.executar");
    const userId = await getUserIdFromBearerOrCookies(req);

    const rawIds = body.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return NextResponse.json({ error: "Informe ao menos um id de pedido em ids." }, { status: 400 });
    }
    const ids = [...new Set(rawIds.map((x) => String(x).trim()).filter(Boolean))];
    if (ids.length === 0) return NextResponse.json({ error: "Nenhum id válido." }, { status: 400 });

    const { data: rows, error: qErr } = await supabaseAdmin
      .from("pedidos")
      .select("id, status, ledger_id, org_id, etiqueta_pdf_url, etiqueta_pdf_base64, etiqueta_impressa_em, fornecedor_id")
      .eq("org_id", orgId)
      .in("id", ids);
    if (qErr) return NextResponse.json({ error: qErr.message }, { status: 500 });

    const byId = new Map((rows ?? []).map((r) => [r.id as string, r]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      return NextResponse.json({ error: "Alguns pedidos não foram encontrados nessa org.", missing }, { status: 400 });
    }

    // `pedidos.fornecedor_id` não tem FK de verdade pra `fornecedores` — não dá pra usar
    // embed do PostgREST (`fornecedores(...)`), tem que buscar à parte e juntar em código.
    const fornecedorIds = [...new Set((rows ?? []).map((r) => r.fornecedor_id).filter(Boolean))] as string[];
    const { data: fornecedoresRows, error: fErr } = fornecedorIds.length
      ? await supabaseAdmin.from("fornecedores").select("id, opera_no_cd").in("id", fornecedorIds)
      : { data: [] as Array<{ id: string; opera_no_cd: boolean }>, error: null };
    if (fErr) return NextResponse.json({ error: fErr.message }, { status: 500 });
    const operaNoCdPorFornecedor = new Map((fornecedoresRows ?? []).map((f) => [f.id as string, !!f.opera_no_cd]));

    const naoCd = ids.filter((id) => {
      const fornecedorId = byId.get(id)!.fornecedor_id as string | null;
      return !fornecedorId || !operaNoCdPorFornecedor.get(fornecedorId);
    });
    if (naoCd.length > 0) {
      return NextResponse.json({ error: "Algum pedido selecionado não é de fornecedor do CD.", ids: naoCd }, { status: 403 });
    }

    const resultados: Record<string, { ok: boolean; error?: string }> = {};
    for (const id of ids) {
      const pedido = byId.get(id)!;
      if (pedido.status !== "enviado") {
        resultados[id] = { ok: false, error: `Status atual é "${pedido.status}".` };
        continue;
      }
      if (!pedido.etiqueta_pdf_url && !pedido.etiqueta_pdf_base64) {
        resultados[id] = { ok: false, error: "Sem etiqueta real." };
        continue;
      }
      if (!pedido.etiqueta_impressa_em) {
        resultados[id] = { ok: false, error: "Etiqueta ainda não foi impressa." };
        continue;
      }
      const promote = await promoverPedidoParaPostado({
        org_id: orgId,
        pedido_id: id,
        ledger_id: pedido.ledger_id,
        evento: {
          tipo: "pedido_postado_manual",
          origem: "manual",
          actor_id: userId,
          actor_tipo: "admin",
          descricao: "Operador do CD DropCore marcou o pacote (2+ fornecedores) como postado.",
          metadata: { via: "admin/cd/pacotes-multi-fornecedor", pacote_ids: ids },
        },
      });
      resultados[id] = promote.ok ? { ok: true } : { ok: false, error: promote.error };
    }

    const falhas = Object.entries(resultados).filter(([, r]) => !r.ok);
    if (userId) {
      await logAdminAction({ req, orgId, actorUserId: userId, action: "cd.pacote_multi_fornecedor_marcar_postado", targetTable: "pedidos", targetId: ids[0] });
    }

    if (falhas.length === ids.length) {
      return NextResponse.json({ error: "Não foi possível marcar nenhum pedido como postado.", resultados }, { status: 400 });
    }

    return NextResponse.json({ ok: true, resultados, role_base: staff.role_base });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
