/**
 * GET /api/fornecedor/mercadolivre/sugerir-categoria?titulo=...
 * Sugere categoria do Mercado Livre a partir do título do produto — usado no cadastro do
 * fornecedor (aba "Mercado Livre"), pra capturar categoria+atributos na origem, antes do
 * seller publicar o anúncio. Endpoint público do ML (`mlSugerirCategoria`), não precisa de
 * token do Mercado Livre — só autentica o fornecedor pra não ficar aberto a qualquer um.
 */
import { NextResponse } from "next/server";
import { resolverFornecedorContexto } from "@/lib/fornecedorAuth";
import { mlSugerirCategoria, mlBuscarCaminhoCategoria } from "@/lib/mercadoLivreApiClient";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const ctx = await resolverFornecedorContexto(req);
    if (!ctx) {
      return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });
    }

    const titulo = new URL(req.url).searchParams.get("titulo")?.trim() ?? "";
    if (!titulo) {
      return NextResponse.json({ error: "Parâmetro 'titulo' obrigatório." }, { status: 400 });
    }

    const sugestoes = await mlSugerirCategoria(titulo);
    const comCaminho = await Promise.all(
      sugestoes.map(async (s) => ({
        categoryId: s.categoryId,
        categoryName: s.categoryName,
        domainId: s.domainId,
        caminho: await mlBuscarCaminhoCategoria(s.categoryId).catch(() => s.categoryName),
      }))
    );

    return NextResponse.json({ categorias: comCaminho });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
