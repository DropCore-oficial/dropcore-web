/**
 * GET  /api/fornecedor/meus-pedidos-ml — lista os pedidos da própria conta ML do fornecedor.
 * POST /api/fornecedor/meus-pedidos-ml — pull manual (botão "Atualizar"), varre os últimos
 * 30 dias via /orders/search e ingere o que achar — idempotente, seguro de rodar sempre.
 */
import { NextResponse } from "next/server";
import { getFornecedorContextFromBearer } from "@/lib/fornecedorAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { sincronizarPedidosMlDoFornecedor } from "@/lib/fornecedorMercadoLivrePedidoIngest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: Request) {
  try {
    const ctx = await getFornecedorContextFromBearer(req);
    if (!ctx) return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });

    const { data, error } = await supabaseAdmin.rpc("fn_fornecedor_pedido_ml_listar", {
      p_fornecedor_id: ctx.fornecedor_id,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ ok: true, pedidos: data ?? [] });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const ctx = await getFornecedorContextFromBearer(req);
    if (!ctx) return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });

    const resultado = await sincronizarPedidosMlDoFornecedor({ fornecedorId: ctx.fornecedor_id, orgId: ctx.org_id });
    if (!resultado.ok) return NextResponse.json({ error: resultado.motivo }, { status: 400 });

    return NextResponse.json({ ok: true, processados: resultado.processados });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
