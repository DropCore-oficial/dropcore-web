/**
 * GET /api/fornecedor/integracoes/upseller/baixas-pendentes
 * Lista quantas unidades vendidas por sellers ainda não foram repassadas pro ERP externo do
 * fornecedor (ver web/lib/fornecedorUpsellerExport.ts).
 */
import { NextResponse } from "next/server";
import { getFornecedorContextFromBearer } from "@/lib/fornecedorAuth";
import { listarBaixasPendentesUpseller } from "@/lib/fornecedorUpsellerExport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const ctx = await getFornecedorContextFromBearer(req);
    if (!ctx) {
      return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });
    }

    const itens = await listarBaixasPendentesUpseller({ orgId: ctx.org_id, fornecedorId: ctx.fornecedor_id });
    const total_unidades = itens.reduce((acc, item) => acc + item.quantidade_pendente, 0);

    return NextResponse.json({ itens, total_skus: itens.length, total_unidades });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
