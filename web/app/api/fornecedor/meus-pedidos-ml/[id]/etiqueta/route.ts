/**
 * GET /api/fornecedor/meus-pedidos-ml/[id]/etiqueta — etiqueta pronta pra imprimir, no mesmo
 * formato que o fornecedor já vê nos pedidos de seller (recorte térmico + tabela de produto
 * desenhada embaixo, ver lib/etiquetaInfoPagePdf.ts). Busca na API do ML na hora se ainda
 * não tiver sido buscada antes (cacheada em fornecedor_pedidos_ml.etiqueta_pdf_base64 depois
 * da 1ª vez).
 */
import { NextResponse } from "next/server";
import { PDFDocument } from "pdf-lib";
import { getFornecedorContextFromBearer } from "@/lib/fornecedorAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { buscarEGravarEtiquetaFornecedor, marcarEtiquetaImpressaFornecedor } from "@/lib/fornecedorMercadoLivrePedidoIngest";
import { desenharInfoPedidoNaEtiqueta, type ItemInfoEtiqueta } from "@/lib/etiquetaInfoPagePdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await getFornecedorContextFromBearer(req);
    if (!ctx) return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });

    const { id } = await params;
    if (!id) return NextResponse.json({ error: "ID é obrigatório." }, { status: 400 });

    const { data: rpcData, error } = await supabaseAdmin
      .rpc("fn_fornecedor_pedido_ml_etiqueta_get", { p_fornecedor_id: ctx.fornecedor_id, p_id: id })
      .maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!rpcData) return NextResponse.json({ error: "Pedido não encontrado." }, { status: 404 });

    const data = rpcData as {
      etiqueta_pdf_base64: string | null;
      marketplace_numero: string;
      comprador_nome: string | null;
      valor_total: number | null;
      itens: ItemInfoEtiqueta[] | null;
      criado_em_ml: string | null;
    };

    let pdfBase64 = data.etiqueta_pdf_base64;
    if (!pdfBase64) {
      const busca = await buscarEGravarEtiquetaFornecedor({
        fornecedorId: ctx.fornecedor_id,
        marketplaceNumero: data.marketplace_numero,
      });
      if (!busca.ok) return NextResponse.json({ error: busca.motivo }, { status: 400 });
      pdfBase64 = busca.pdfBase64;
    }

    const doc = await PDFDocument.load(Buffer.from(pdfBase64, "base64"));
    const page = doc.getPages()[0];
    const { width, height } = page.getSize();

    // seller_nome/valor_fornecedor/criado_em só são usados por gerarPaginaInfoPedido (página
    // separada, canal não-ML) — desenharInfoPedidoNaEtiqueta só desenha marketplace_numero +
    // itens de verdade; os outros campos ficam aqui só pra satisfazer o tipo compartilhado.
    await desenharInfoPedidoNaEtiqueta(doc, page, width, height, {
      marketplace_numero: data.marketplace_numero,
      seller_nome: data.comprador_nome ?? "—",
      valor_fornecedor: Number(data.valor_total ?? 0),
      criado_em: data.criado_em_ml ?? new Date().toISOString(),
      itens: data.itens ?? [],
    });

    await marcarEtiquetaImpressaFornecedor({ fornecedorId: ctx.fornecedor_id, marketplaceNumero: data.marketplace_numero });

    const out = await doc.save();
    return new NextResponse(Buffer.from(out), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="etiqueta-${data.marketplace_numero}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
