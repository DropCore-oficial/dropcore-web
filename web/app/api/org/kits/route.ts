/**
 * POST /api/org/kits — cria a família de variantes de um KIT (lógica UpSeller) pro
 * fornecedor, via RPC fn_sku_kit_criar_familia (regra 9: escrita nova sempre por RPC,
 * grant só service_role; a rota valida o staff antes de chamar).
 *
 * Body: {
 *   orgId, fornecedorId, prefixo ("DIE"), nomeProduto,
 *   variantes: [{ cor, tamanho, componentes: [{ componenteSku, quantidade }] }, ...],
 *   custoBaseKit? (opcional; default = soma dos componentes — v1 cobra sempre a soma,
 *   ver lib/kitComponentes.ts)
 * }
 *
 * Cada variante aceita 1+ componentes — cobre "cor única" (1 componente, N unidades
 * do mesmo SKU) e "cores variadas" (2+ componentes diferentes, ex: 1 branca + 1 azul),
 * decisão do Sr Stark 2026-12-18 ("djulio tem mais de uma cor, quero combinar, não
 * uma única cor"). O motor (submitSellerErpPedido) e o trigger de estoque já suportam
 * múltiplos componentes desde o desenho original — só a criação mudou.
 *
 * Convenção de SKU travada com o Sr Stark (2026-12-17): PREFIXOKITpppvvv — bloco do
 * produto muda por kit diferente, bloco da variante por cor/tamanho (espelho do SKU
 * físico). A numeração é alocada pela RPC com advisory lock (sem corrida).
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireOrgPermission } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_VARIANTES = 30;
const MAX_COMPONENTES_POR_VARIANTE = 6;

type ComponenteInput = { componenteSku?: unknown; quantidade?: unknown };
type VarianteInput = { cor?: unknown; tamanho?: unknown; componentes?: unknown };

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const fornecedorId = String(body?.fornecedorId ?? "").trim();
    const prefixo = String(body?.prefixo ?? "").trim();
    const nomeProduto = String(body?.nomeProduto ?? "").trim();
    const variantesRaw = Array.isArray(body?.variantes) ? (body.variantes as VarianteInput[]) : [];
    const custoBaseKit = body?.custoBaseKit != null ? Number(body.custoBaseKit) : null;

    if (!fornecedorId) return NextResponse.json({ error: "fornecedorId é obrigatório" }, { status: 400 });

    // orgId derivado do fornecedor (antes da checagem de permissão, que precisa dele).
    let orgId = String(body?.orgId ?? "").trim();
    if (!orgId) {
      const { data: fornRow } = await supabaseAdmin
        .from("fornecedores")
        .select("org_id")
        .eq("id", fornecedorId)
        .maybeSingle();
      orgId = String((fornRow as { org_id?: string } | null)?.org_id ?? "").trim();
    }
    if (!orgId) return NextResponse.json({ error: "Fornecedor não encontrado." }, { status: 404 });
    if (!prefixo) return NextResponse.json({ error: "prefixo é obrigatório" }, { status: 400 });
    if (!nomeProduto) return NextResponse.json({ error: "nomeProduto é obrigatório" }, { status: 400 });
    if (variantesRaw.length === 0 || variantesRaw.length > MAX_VARIANTES) {
      return NextResponse.json({ error: `variantes deve ter de 1 a ${MAX_VARIANTES} itens` }, { status: 400 });
    }
    if (custoBaseKit != null && (!Number.isFinite(custoBaseKit) || custoBaseKit <= 0)) {
      return NextResponse.json({ error: "custoBaseKit inválido" }, { status: 400 });
    }

    const variantes = variantesRaw.map((v) => {
      const componentesRaw = Array.isArray(v?.componentes) ? (v.componentes as ComponenteInput[]) : [];
      return {
        cor: v?.cor != null ? String(v.cor).trim() || null : null,
        tamanho: v?.tamanho != null ? String(v.tamanho).trim() || null : null,
        componentes: componentesRaw.map((c) => ({
          sku: String(c?.componenteSku ?? "").trim(),
          quantidade: Number(c?.quantidade),
        })),
      };
    });

    for (const v of variantes) {
      if (v.componentes.length === 0 || v.componentes.length > MAX_COMPONENTES_POR_VARIANTE) {
        return NextResponse.json(
          { error: `cada variante precisa de 1 a ${MAX_COMPONENTES_POR_VARIANTE} componentes` },
          { status: 400 }
        );
      }
      for (const c of v.componentes) {
        if (!c.sku) return NextResponse.json({ error: "todo componente precisa de componenteSku" }, { status: 400 });
        if (!Number.isInteger(c.quantidade) || c.quantidade < 1 || c.quantidade > 6) {
          return NextResponse.json(
            { error: `quantidade do componente ${c.sku} deve ser inteiro entre 1 e 6` },
            { status: 400 }
          );
        }
      }
    }

    await requireOrgPermission(req, orgId, "catalogo.editar");

    const { data, error } = await supabaseAdmin.rpc("fn_sku_kit_criar_familia", {
      p_org_id: orgId,
      p_fornecedor_id: fornecedorId,
      p_prefixo: prefixo,
      p_nome_produto: nomeProduto,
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
