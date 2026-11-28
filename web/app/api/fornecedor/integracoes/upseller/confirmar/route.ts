/**
 * POST /api/fornecedor/integracoes/upseller/confirmar
 * Fornecedor confirma que já subiu a planilha exportada no ERP externo — desconta exatamente
 * os itens informados do contador de baixa pendente (não zera tudo, ver
 * web/lib/fornecedorUpsellerExport.ts).
 */
import { NextResponse } from "next/server";
import { getFornecedorContextFromBearer } from "@/lib/fornecedorAuth";
import { confirmarBaixasPendentesUpseller } from "@/lib/fornecedorUpsellerExport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ItemConfirmar = { sku_id: string; quantidade: number };

function isItemConfirmar(v: unknown): v is ItemConfirmar {
  if (typeof v !== "object" || v == null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.sku_id === "string" && o.sku_id.trim().length > 0 && typeof o.quantidade === "number" && o.quantidade > 0;
}

export async function POST(req: Request) {
  try {
    const ctx = await getFornecedorContextFromBearer(req);
    if (!ctx) {
      return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const rawItens = Array.isArray((body as { itens?: unknown })?.itens) ? (body as { itens: unknown[] }).itens : [];
    const itens = rawItens.filter(isItemConfirmar);

    if (itens.length === 0) {
      return NextResponse.json({ error: "Nenhum item válido para confirmar." }, { status: 400 });
    }

    const confirmados = await confirmarBaixasPendentesUpseller({
      orgId: ctx.org_id,
      fornecedorId: ctx.fornecedor_id,
      itens,
    });

    return NextResponse.json({ ok: true, confirmados });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
