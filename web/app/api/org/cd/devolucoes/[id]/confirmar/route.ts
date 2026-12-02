/**
 * POST /api/org/cd/devolucoes/[id]/confirmar — equipe do CD confirma que recebeu a
 * devolução "tudo certo" em nome do fornecedor (a peça chega fisicamente no CD, não na casa
 * dele). Libera o valor pro saldo do seller na hora (mesma RPC atômica de
 * /api/fornecedor/devolucoes/[id]/confirmar), só muda a origem da autenticação (ver
 * requireCdFornecedorContext).
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireCdFornecedorContext } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifySellerPedidoAtencao } from "@/lib/notifySellerPedidoAtencao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const body = (await req.json().catch(() => ({}))) as { orgId?: string; fornecedorId?: string };
    const orgId = (body.orgId || "").trim();
    const fornecedorId = (body.fornecedorId || "").trim();
    if (!orgId || !fornecedorId) {
      return NextResponse.json({ error: "orgId e fornecedorId são obrigatórios." }, { status: 400 });
    }
    const ctx = await requireCdFornecedorContext(req, orgId, fornecedorId, "cd.devolucao.confirmar");

    const { id } = await params;

    const { data, error } = await supabaseAdmin
      .rpc("fn_devolucao_fornecedor_confirmar", { p_ledger_id: id, p_fornecedor_id: ctx.fornecedor_id })
      .single();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const resultado = data as { ok: boolean; motivo: string | null } | null;
    if (!resultado?.ok) {
      return NextResponse.json({ error: resultado?.motivo ?? "Não foi possível confirmar." }, { status: 400 });
    }

    const { data: ledgerRow } = await supabaseAdmin.from("financial_ledger").select("org_id, seller_id, pedido_id").eq("id", id).maybeSingle();
    if (ledgerRow?.seller_id) {
      await notifySellerPedidoAtencao({
        org_id: ledgerRow.org_id,
        seller_id: ledgerRow.seller_id,
        pedido_id: ledgerRow.pedido_id,
        tipo: "devolucao_confirmada_fornecedor_seller",
        motivo: "O fornecedor confirmou o recebimento da devolução — o valor já foi liberado pro seu saldo.",
      });
    }

    return NextResponse.json({ ok: true, mensagem: "Devolução confirmada. Valor liberado pro saldo do seller." });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
