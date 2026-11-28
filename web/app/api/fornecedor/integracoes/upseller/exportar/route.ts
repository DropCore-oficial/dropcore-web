/**
 * GET /api/fornecedor/integracoes/upseller/exportar
 * Baixa a planilha pronta no formato nativo da UpSeller (Estoque > Entrada/Saída > Saída
 * Manual > Importar SKU: SKU + Quantidade) com as unidades vendidas por sellers ainda não
 * repassadas. Não mexe no contador — confirmação é um passo separado
 * (POST /api/fornecedor/integracoes/upseller/confirmar), só depois que o fornecedor sobe o
 * arquivo de verdade no ERP dele.
 */
import { NextResponse } from "next/server";
import { getFornecedorContextFromBearer } from "@/lib/fornecedorAuth";
import { buildUpsellerSaidaManualXlsx, listarBaixasPendentesUpseller } from "@/lib/fornecedorUpsellerExport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const ctx = await getFornecedorContextFromBearer(req);
    if (!ctx) {
      return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });
    }

    const itens = await listarBaixasPendentesUpseller({ orgId: ctx.org_id, fornecedorId: ctx.fornecedor_id });
    if (itens.length === 0) {
      return NextResponse.json({ error: "Nenhuma baixa pendente pra exportar." }, { status: 400 });
    }

    const bytes = buildUpsellerSaidaManualXlsx(itens);
    const data = new Date().toISOString().slice(0, 10);

    return new NextResponse(Buffer.from(bytes), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="dropcore-upseller-saida-manual-${data}.xlsx"`,
      },
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
