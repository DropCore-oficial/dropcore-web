/**
 * POST /api/fornecedor/meus-pedidos-ml/etiquetas-combinadas
 * Mescla a etiqueta (já no mesmo formato DropCore — crop térmico + tabela de produto) de
 * vários pedidos ML do fornecedor num único PDF pra impressão em lote. Mesmo padrão de
 * `/api/fornecedor/pedidos/etiquetas-combinadas` (tela normal de pedidos) — busca ao vivo no
 * ML quem ainda não tem etiqueta cacheada, igual o botão individual já faz.
 */
import { NextResponse } from "next/server";
import { PDFDocument } from "pdf-lib";
import { getFornecedorContextFromBearer } from "@/lib/fornecedorAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { buscarEGravarEtiquetaFornecedor, marcarEtiquetaImpressaFornecedor } from "@/lib/fornecedorMercadoLivrePedidoIngest";
import { desenharInfoPedidoNaEtiqueta, type ItemInfoEtiqueta } from "@/lib/etiquetaInfoPagePdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const MAX_IDS = 40;

type PedidoMlEtiquetaRow = {
  id: string;
  etiqueta_pdf_base64: string | null;
  marketplace_numero: string;
  marketplace_pack_id: string | null;
  comprador_nome: string | null;
  valor_total: number | null;
  itens: ItemInfoEtiqueta[] | null;
  criado_em_ml: string | null;
};

export async function POST(req: Request) {
  try {
    const ctx = await getFornecedorContextFromBearer(req);
    if (!ctx) return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });

    let body: { ids?: unknown };
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Corpo JSON inválido." }, { status: 400 });
    }

    const rawIds = body.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return NextResponse.json({ error: "Informe ao menos um id de pedido em ids." }, { status: 400 });
    }
    if (rawIds.length > MAX_IDS) {
      return NextResponse.json({ error: `No máximo ${MAX_IDS} pedidos por vez.` }, { status: 400 });
    }
    const ids = [...new Set(rawIds.map((x) => String(x).trim()).filter(Boolean))];
    if (ids.length === 0) return NextResponse.json({ error: "Nenhum id válido." }, { status: 400 });

    const { data: rowsRaw, error } = await supabaseAdmin.rpc("fn_fornecedor_pedido_ml_etiqueta_get_lote", {
      p_fornecedor_id: ctx.fornecedor_id,
      p_ids: ids,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const rows = (rowsRaw ?? []) as PedidoMlEtiquetaRow[];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      return NextResponse.json({ error: "Alguns pedidos não foram encontrados.", missing }, { status: 400 });
    }

    // Pedidos do mesmo pack do ML compartilham a mesma etiqueta física — só o primeiro de
    // cada pack entra no PDF mesclado (mesmo racional de `/api/fornecedor/pedidos/etiquetas-combinadas`).
    const packsJaIncluidos = new Set<string>();
    const duplicatasDoMesmoPack: string[] = [];
    const semEtiqueta: string[] = [];
    const buffers: Array<{ id: string; bytes: Uint8Array }> = [];

    for (const id of ids) {
      const row = byId.get(id)!;
      const packId = row.marketplace_pack_id?.trim() || null;
      if (packId) {
        if (packsJaIncluidos.has(packId)) {
          duplicatasDoMesmoPack.push(id);
          continue;
        }
        packsJaIncluidos.add(packId);
      }

      let pdfBase64 = row.etiqueta_pdf_base64;
      if (!pdfBase64) {
        const busca = await buscarEGravarEtiquetaFornecedor({
          fornecedorId: ctx.fornecedor_id,
          marketplaceNumero: row.marketplace_numero,
        });
        if (!busca.ok) {
          semEtiqueta.push(id);
          continue;
        }
        pdfBase64 = busca.pdfBase64;
      }
      buffers.push({ id, bytes: Buffer.from(pdfBase64, "base64") });
    }

    if (buffers.length === 0) {
      return NextResponse.json(
        { error: "Nenhum dos pedidos selecionados tem etiqueta disponível.", sem_etiqueta: semEtiqueta },
        { status: 400 }
      );
    }

    const merged = await PDFDocument.create();
    for (const { id, bytes } of buffers) {
      try {
        const doc = await PDFDocument.load(bytes);
        const page = doc.getPages()[0];
        const { width, height } = page.getSize();
        const row = byId.get(id)!;

        await desenharInfoPedidoNaEtiqueta(doc, page, width, height, {
          marketplace_numero: row.marketplace_numero,
          seller_nome: row.comprador_nome ?? "—",
          valor_fornecedor: Number(row.valor_total ?? 0),
          criado_em: row.criado_em_ml ?? new Date().toISOString(),
          itens: row.itens ?? [],
        });

        const copied = await merged.copyPages(doc, doc.getPageIndices());
        for (const p of copied) merged.addPage(p);
      } catch (e) {
        console.error("[fornecedor/meus-pedidos-ml/etiquetas-combinadas] PDF inválido:", id, e);
      }
    }

    const pageCount = merged.getPageCount();
    if (pageCount === 0) {
      return NextResponse.json({ error: "Nenhum PDF válido para mesclar." }, { status: 400 });
    }
    const out = await merged.save();

    // Mesma etiqueta física pras duplicatas do mesmo pack (1 clique cobre as duas pontas).
    for (const { id } of buffers) {
      await marcarEtiquetaImpressaFornecedor({ fornecedorId: ctx.fornecedor_id, marketplaceNumero: byId.get(id)!.marketplace_numero });
    }
    for (const id of duplicatasDoMesmoPack) {
      await marcarEtiquetaImpressaFornecedor({ fornecedorId: ctx.fornecedor_id, marketplaceNumero: byId.get(id)!.marketplace_numero });
    }

    const filename = `meus-pedidos-etiquetas-${pageCount}-paginas.pdf`;
    return new NextResponse(Buffer.from(out), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "no-store",
        ...(semEtiqueta.length > 0
          ? { "X-Dropcore-Etiquetas-Aviso": encodeURIComponent(JSON.stringify({ omitidos: [...semEtiqueta, ...duplicatasDoMesmoPack] })) }
          : {}),
      },
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
