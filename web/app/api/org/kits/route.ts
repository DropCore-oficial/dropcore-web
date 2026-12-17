/**
 * POST /api/org/kits — cria a família de variantes de um KIT (lógica UpSeller) pro
 * fornecedor, via RPC fn_sku_kit_criar_familia (regra 9: escrita nova sempre por RPC,
 * grant só service_role; a rota valida o staff antes de chamar).
 *
 * Body: {
 *   orgId, fornecedorId, prefixo ("DIE"), nomeProduto, quantidadePorKit (1..6),
 *   variantes: [{ componenteSku, cor, tamanho }, ...],
 *   custoBaseKit? (opcional; default = soma dos componentes — v1 cobra sempre a soma,
 *   ver lib/kitComponentes.ts)
 * }
 *
 * Convenção de SKU travada com o Sr Stark (2026-12-17): PREFIXO-KIT-PPPVVV — bloco do
 * produto muda por kit diferente, bloco da variante por cor/tamanho (espelho do SKU
 * físico). A numeração é alocada pela RPC com advisory lock (sem corrida).
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireOrgPermission } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_VARIANTES = 30;

type VarianteInput = { componenteSku?: unknown; cor?: unknown; tamanho?: unknown };

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const orgId = String(body?.orgId ?? "").trim();
    const fornecedorId = String(body?.fornecedorId ?? "").trim();
    const prefixo = String(body?.prefixo ?? "").trim();
    const nomeProduto = String(body?.nomeProduto ?? "").trim();
    const quantidadePorKit = Number(body?.quantidadePorKit);
    const variantesRaw = Array.isArray(body?.variantes) ? (body.variantes as VarianteInput[]) : [];
    const custoBaseKit = body?.custoBaseKit != null ? Number(body.custoBaseKit) : null;

    if (!orgId) return NextResponse.json({ error: "orgId é obrigatório" }, { status: 400 });
    if (!fornecedorId) return NextResponse.json({ error: "fornecedorId é obrigatório" }, { status: 400 });
    if (!prefixo) return NextResponse.json({ error: "prefixo é obrigatório" }, { status: 400 });
    if (!nomeProduto) return NextResponse.json({ error: "nomeProduto é obrigatório" }, { status: 400 });
    if (!Number.isInteger(quantidadePorKit) || quantidadePorKit < 1 || quantidadePorKit > 6) {
      return NextResponse.json({ error: "quantidadePorKit deve ser inteiro entre 1 e 6" }, { status: 400 });
    }
    if (variantesRaw.length === 0 || variantesRaw.length > MAX_VARIANTES) {
      return NextResponse.json({ error: `variantes deve ter de 1 a ${MAX_VARIANTES} itens` }, { status: 400 });
    }
    if (custoBaseKit != null && (!Number.isFinite(custoBaseKit) || custoBaseKit <= 0)) {
      return NextResponse.json({ error: "custoBaseKit inválido" }, { status: 400 });
    }

    const variantes = variantesRaw.map((v) => ({
      componente_sku: String(v?.componenteSku ?? "").trim(),
      cor: v?.cor != null ? String(v.cor).trim() || null : null,
      tamanho: v?.tamanho != null ? String(v.tamanho).trim() || null : null,
    }));
    if (variantes.some((v) => !v.componente_sku)) {
      return NextResponse.json({ error: "toda variante precisa de componenteSku" }, { status: 400 });
    }

    await requireOrgPermission(req, orgId, "catalogo.editar");

    const { data, error } = await supabaseAdmin.rpc("fn_sku_kit_criar_familia", {
      p_org_id: orgId,
      p_fornecedor_id: fornecedorId,
      p_prefixo: prefixo,
      p_nome_produto: nomeProduto,
      p_quantidade_por_kit: quantidadePorKit,
      p_variantes: variantes,
      p_custo_base_kit: custoBaseKit,
    });

    if (error) {
      // Mensagens de validação da RPC (componente inexistente, kit de kit) voltam cruas
      // pro admin — são acionáveis ("Componente X não encontrado").
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    return NextResponse.json({ ok: true, variantes: data ?? [] });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
