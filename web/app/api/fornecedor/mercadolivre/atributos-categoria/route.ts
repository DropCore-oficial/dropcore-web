/**
 * GET /api/fornecedor/mercadolivre/atributos-categoria?categoryId=...
 * Devolve os atributos da categoria do Mercado Livre (quais são obrigatórios, lista fechada
 * de valores quando houver) — usado no cadastro do fornecedor pra pedir só o que o ML exige
 * de verdade pra aquela categoria. Endpoint público do ML, só autentica o fornecedor.
 */
import { NextResponse } from "next/server";
import { resolverFornecedorContexto } from "@/lib/fornecedorAuth";
import { mlBuscarAtributosCategoria } from "@/lib/mercadoLivreApiClient";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const ctx = await resolverFornecedorContexto(req);
    if (!ctx) {
      return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });
    }

    const categoryId = new URL(req.url).searchParams.get("categoryId")?.trim() ?? "";
    if (!categoryId) {
      return NextResponse.json({ error: "Parâmetro 'categoryId' obrigatório." }, { status: 400 });
    }

    const atributos = await mlBuscarAtributosCategoria(categoryId);
    const visiveis = atributos.filter((a) => a.required && !a.hidden);

    return NextResponse.json({ atributos: visiveis });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
