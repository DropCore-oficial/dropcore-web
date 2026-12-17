/**
 * POST /api/org/cd/pacotes-multi-fornecedor/etiqueta
 * Imprime a etiqueta ÚNICA de 1 pacote do ML pra fila de despacho do CD (`fn_cd_despacho_lista`
 * / tela "Pedidos pra despachar") — funciona pra pacote de 1 fornecedor só ou de 2+ juntos
 * (mesclagem já evita duplicar página quando vários pedidos do mesmo `marketplace_pack_id`
 * entram juntos). Não é mais escopada a 1 fornecedor — os `ids` podem vir de fornecedores
 * DIFERENTES. Valida que TODOS os ids pertencem a fornecedores `opera_no_cd=true` dessa org
 * antes de tocar em qualquer coisa — nunca confia só no corpo da requisição.
 */
import { NextResponse } from "next/server";
import { PDFDocument } from "pdf-lib";
import { OrgAuthError, orgErrorHttpStatus, requireOrgPermission } from "@/lib/apiOrgAuth";
import { calcularPrazoDespachoPedido } from "@/lib/pedidoSlaDespacho";
import { gerarPaginaInfoPedido, desenharInfoPedidoNaEtiqueta, type ItemInfoEtiqueta } from "@/lib/etiquetaInfoPagePdf";
import { normalizarEtiquetaMlPdf } from "@/lib/mercadoLivreApiClient";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Sem limite baixo nem travado em 1 número fixo: cada id ainda baixa 1 PDF (até
// FETCH_TIMEOUT_MS) e mescla tudo numa função só, então um lote realmente enorme pode
// estourar maxDuration — não travamos mais em 10, mas um teto bem folgado evita que um
// clique "selecionar todos" acidental numa lista gigante derrube a função sem gerar nada.
const MAX_IDS = 300;
const FETCH_TIMEOUT_MS = 45_000;
const MAX_SINGLE_PDF_BYTES = 12 * 1024 * 1024;

function base64ToUint8Array(raw: string): Uint8Array {
  const s = raw.trim();
  const m = /^data:application\/pdf[^;]*;base64,(.+)$/i.exec(s);
  const b64 = m ? m[1] : s;
  const buf = Buffer.from(b64, "base64");
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function bytesFromPedido(
  etiqueta_pdf_url: string | null | undefined,
  etiqueta_pdf_base64: string | null | undefined
): Promise<Uint8Array | null> {
  const url = etiqueta_pdf_url?.trim();
  if (url) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: ctrl.signal, redirect: "follow", headers: { Accept: "application/pdf,*/*" } });
      if (!res.ok) return null;
      const ab = await res.arrayBuffer();
      if (ab.byteLength > MAX_SINGLE_PDF_BYTES) return null;
      return new Uint8Array(ab);
    } finally {
      clearTimeout(t);
    }
  }
  const b64 = etiqueta_pdf_base64?.trim();
  if (b64) {
    const u8 = base64ToUint8Array(b64);
    if (u8.byteLength > MAX_SINGLE_PDF_BYTES) return null;
    return u8;
  }
  return null;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as { orgId?: string; ids?: unknown };
    const orgId = (body.orgId || "").trim();
    if (!orgId) return NextResponse.json({ error: "orgId é obrigatório." }, { status: 400 });
    await requireOrgPermission(req, orgId, "cd.despacho.executar");

    const rawIds = body.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return NextResponse.json({ error: "Informe ao menos um id de pedido em ids." }, { status: 400 });
    }
    if (rawIds.length > MAX_IDS) {
      return NextResponse.json({ error: `No máximo ${MAX_IDS} pedidos por vez.` }, { status: 400 });
    }
    const ids = [...new Set(rawIds.map((x) => String(x).trim()).filter(Boolean))];
    if (ids.length === 0) return NextResponse.json({ error: "Nenhum id válido." }, { status: 400 });

    const { data: rows, error: qErr } = await supabaseAdmin
      .from("pedidos")
      .select("id, seller_id, marketplace_numero, marketplace_pack_id, valor_fornecedor, criado_em, canal_venda, etiqueta_pdf_url, etiqueta_pdf_base64, fornecedor_id, sla_prazo_despacho")
      .eq("org_id", orgId)
      .in("id", ids);

    if (qErr) {
      console.error("[org/cd/pacotes-multi-fornecedor/etiqueta]", qErr.message);
      return NextResponse.json({ error: "Erro ao buscar pedidos." }, { status: 500 });
    }

    const byId = new Map((rows ?? []).map((r) => [r.id as string, r]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      return NextResponse.json({ error: "Alguns pedidos não foram encontrados nessa org.", missing }, { status: 400 });
    }
    // Nunca confia só no body — confere de novo que TODOS os pedidos são mesmo de
    // fornecedor do CD antes de tocar em qualquer etiqueta. `pedidos.fornecedor_id` não tem
    // FK de verdade pra `fornecedores` — não dá pra usar embed do PostgREST, busca à parte.
    const fornecedorIds = [...new Set((rows ?? []).map((r) => r.fornecedor_id).filter(Boolean))] as string[];
    const { data: fornecedoresRows, error: fErr } = fornecedorIds.length
      ? await supabaseAdmin.from("fornecedores").select("id, opera_no_cd").in("id", fornecedorIds)
      : { data: [] as Array<{ id: string; opera_no_cd: boolean }>, error: null };
    if (fErr) {
      console.error("[org/cd/pacotes-multi-fornecedor/etiqueta]", fErr.message);
      return NextResponse.json({ error: "Erro ao buscar fornecedores." }, { status: 500 });
    }
    const operaNoCdPorFornecedor = new Map((fornecedoresRows ?? []).map((f) => [f.id as string, !!f.opera_no_cd]));

    const naoCd = ids.filter((id) => {
      const fornecedorId = byId.get(id)!.fornecedor_id as string | null;
      return !fornecedorId || !operaNoCdPorFornecedor.get(fornecedorId);
    });
    if (naoCd.length > 0) {
      return NextResponse.json({ error: "Algum pedido selecionado não é de fornecedor do CD.", ids: naoCd }, { status: 403 });
    }

    const packIds = [...new Set((rows ?? []).map((r) => r.marketplace_pack_id).filter(Boolean))] as string[];
    const { data: irmaosDoPackRaw } = packIds.length
      ? await supabaseAdmin.from("pedidos").select("id, marketplace_pack_id, fornecedor_id").eq("org_id", orgId).in("marketplace_pack_id", packIds)
      : { data: [] as Array<{ id: string; marketplace_pack_id: string | null; fornecedor_id: string | null }> };
    const pedidoIdsParaItens = [...new Set([...ids, ...(irmaosDoPackRaw ?? []).map((r) => r.id)])];

    const [sellersRes, itensRes] = await Promise.all([
      supabaseAdmin.from("sellers").select("id, nome").in("id", [...new Set((rows ?? []).map((r) => r.seller_id))]),
      supabaseAdmin.from("pedido_itens").select("pedido_id, fornecedor_id, quantidade, skus(sku, nome_produto, cor, tamanho)").in("pedido_id", pedidoIdsParaItens),
    ]);
    const sellerNomeMap = new Map((sellersRes.data ?? []).map((s) => [s.id, s.nome as string]));
    const itensPorPedido = new Map<string, ItemInfoEtiqueta[]>();
    for (const row of itensRes.data ?? []) {
      const pid = row.pedido_id as string;
      const skusJoined = row.skus as unknown;
      const sku = (Array.isArray(skusJoined) ? skusJoined[0] : skusJoined) as
        | { sku?: string; nome_produto?: string | null; cor?: string | null; tamanho?: string | null }
        | null;
      const lista = itensPorPedido.get(pid) ?? [];
      lista.push({ sku: sku?.sku ?? null, nome_produto: sku?.nome_produto ?? null, cor: sku?.cor ?? null, tamanho: sku?.tamanho ?? null, quantidade: Number(row.quantidade ?? 1) });
      itensPorPedido.set(pid, lista);
    }
    const packIdPorPedido = new Map((irmaosDoPackRaw ?? []).map((r) => [r.id as string, r.marketplace_pack_id as string | null]));

    // Itens do pacote inteiro (as duas pontas/fornecedores juntos) — pra equipe do CD ver
    // tudo que precisa separar/embalar numa caixa só, não só a perna que acionou a impressão.
    function itensDoPacote(pedidoId: string, packId: string | null): ItemInfoEtiqueta[] {
      if (!packId) return itensPorPedido.get(pedidoId) ?? [];
      const todos: ItemInfoEtiqueta[] = [];
      for (const [pid, pkid] of packIdPorPedido.entries()) {
        if (pkid === packId) todos.push(...(itensPorPedido.get(pid) ?? []));
      }
      return todos.length > 0 ? todos : itensPorPedido.get(pedidoId) ?? [];
    }

    const buffers: Array<{ id: string; bytes: Uint8Array }> = [];
    const incluidos: string[] = [];
    const semEtiqueta: string[] = [];
    const falhaDownload: string[] = [];
    const packsJaIncluidos = new Set<string>();
    const duplicatasDoMesmoPack: string[] = [];

    for (const id of ids) {
      const row = byId.get(id)!;
      const packId = (row.marketplace_pack_id as string | null)?.trim() || null;
      if (packId) {
        if (packsJaIncluidos.has(packId)) {
          duplicatasDoMesmoPack.push(id);
          continue;
        }
        packsJaIncluidos.add(packId);
      }
      let bytes = await bytesFromPedido(row.etiqueta_pdf_url as string | null | undefined, row.etiqueta_pdf_base64 as string | null | undefined);
      if (!bytes) {
        const hasMeta = !!(row.etiqueta_pdf_url as string | null)?.trim() || !!(row.etiqueta_pdf_base64 as string | null)?.trim();
        if (!hasMeta) semEtiqueta.push(id);
        else falhaDownload.push(id);
        continue;
      }
      if (row.canal_venda === "mercado_livre") {
        bytes = await normalizarEtiquetaMlPdf(bytes);
      }
      buffers.push({ id, bytes });
      incluidos.push(id);
    }

    if (buffers.length === 0) {
      return NextResponse.json(
        {
          error: semEtiqueta.length > 0
            ? "Nenhum dos pedidos selecionados tem etiqueta oficial (PDF) disponível ainda."
            : "Não foi possível baixar a etiqueta. Tente de novo.",
          sem_etiqueta: semEtiqueta,
          falha_download: falhaDownload,
        },
        { status: 400 }
      );
    }

    const merged = await PDFDocument.create();
    for (const { id, bytes: buf } of buffers) {
      try {
        const doc = await PDFDocument.load(buf);
        const row = byId.get(id)!;
        const packId = (row.marketplace_pack_id as string | null)?.trim() || null;
        const infoParams = {
          marketplace_numero: (row.marketplace_numero as string | null) ?? null,
          seller_nome: sellerNomeMap.get(row.seller_id as string) ?? "—",
          valor_fornecedor: Number(row.valor_fornecedor ?? 0),
          criado_em: row.criado_em as string,
          itens: itensDoPacote(id, packId),
          sla_prazo_despacho: (row.sla_prazo_despacho as string | null) ?? null,
        };

        const copied = await merged.copyPages(doc, doc.getPageIndices());
        for (const page of copied) merged.addPage(page);

        let desenhouNaEtiqueta = false;
        if (row.canal_venda === "mercado_livre" && copied.length === 1) {
          const etiquetaPage = copied[0];
          const { width, height } = etiquetaPage.getSize();
          try {
            desenhouNaEtiqueta = await desenharInfoPedidoNaEtiqueta(merged, etiquetaPage, width, height, infoParams);
          } catch (e) {
            console.error("[org/cd/pacotes-multi-fornecedor/etiqueta] falha ao desenhar info na etiqueta ML:", e);
          }
        }
        if (!desenhouNaEtiqueta) {
          try {
            const primeiraPagina = doc.getPages()[0];
            const { width, height } = primeiraPagina.getSize();
            const infoBytes = await gerarPaginaInfoPedido({ width, height, ...infoParams });
            const infoDoc = await PDFDocument.load(infoBytes);
            const infoCopiada = await merged.copyPages(infoDoc, infoDoc.getPageIndices());
            const etiquetaIndex = merged.getPageCount() - copied.length;
            for (let i = 0; i < infoCopiada.length; i++) {
              merged.insertPage(etiquetaIndex + i, infoCopiada[i]);
            }
          } catch (e) {
            console.error("[org/cd/pacotes-multi-fornecedor/etiqueta] falha ao gerar página de info:", e);
          }
        }
      } catch (e) {
        console.error("[org/cd/pacotes-multi-fornecedor/etiqueta] PDF inválido ou corrompido", e);
      }
    }
    const pageCount = merged.getPageCount();
    if (pageCount === 0) {
      return NextResponse.json({ error: "Nenhum PDF válido para mesclar." }, { status: 400 });
    }
    const out = await merged.save();

    // Marca TODOS os ids do pacote (as duas pontas) como etiqueta impressa — é a mesma
    // etiqueta física, 1 clique cobre as duas.
    const idsParaMarcarImpresso = [...incluidos, ...duplicatasDoMesmoPack];
    if (idsParaMarcarImpresso.length > 0) {
      const agora = new Date().toISOString();
      const { error: marcarImpressaErr } = await supabaseAdmin
        .from("pedidos")
        .update({ etiqueta_impressa_em: agora })
        .in("id", idsParaMarcarImpresso)
        .is("etiqueta_impressa_em", null);
      if (marcarImpressaErr) {
        console.error("[org/cd/pacotes-multi-fornecedor/etiqueta] marcar etiqueta_impressa_em:", marcarImpressaErr.message);
      } else {
        for (const id of idsParaMarcarImpresso) {
          const canalVenda = (byId.get(id)?.canal_venda as string | null) ?? null;
          if (!canalVenda || canalVenda === "mercado_livre") continue;
          try {
            const prazo = await calcularPrazoDespachoPedido({ canalVenda, etiquetaImpressaEm: agora, sellerId: "", marketplaceNumero: null });
            if (prazo) {
              await supabaseAdmin.from("pedidos").update({ sla_prazo_despacho: prazo.toISOString() }).eq("id", id);
            }
          } catch (e: unknown) {
            console.error("[org/cd/pacotes-multi-fornecedor/etiqueta] sla_prazo_despacho:", id, e);
          }
        }
      }
    }

    const filename = `etiqueta-pacote-${pageCount}-paginas.pdf`;
    return new NextResponse(Buffer.from(out), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
        "Cache-Control": "no-store",
        ...(semEtiqueta.length + falhaDownload.length > 0
          ? { "X-Dropcore-Etiquetas-Aviso": encodeURIComponent(JSON.stringify({ omitidos: [...semEtiqueta, ...falhaDownload] })) }
          : {}),
      },
    });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
