/**
 * GET /api/org/cd/pedidos?orgId=...&status=...&fornecedorId=(opcional)
 * Fila única de despacho do CD pro operador — não exige escolher 1 fornecedor antes (achado
 * 2026-11-30: operador de armazém não pensa em "qual fornecedor", pensa em "o que separar
 * agora", e repetir o fluxo por fornecedor não escala com o CD crescendo). A unidade é o
 * PACOTE físico (ver fn_cd_despacho_lista) — já cobre sozinho o caso de pacote com 2+
 * fornecedores juntos (mesmo shipping_id no ML, 1 etiqueta só). `fornecedorId` vira filtro
 * opcional, não obrigatório.
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireOrgPermission } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BUCKETS = ["buffer", "pra_enviar", "retirada", "enviados"] as const;

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const orgId = (searchParams.get("orgId") || "").trim();
    if (!orgId) return NextResponse.json({ error: "orgId é obrigatório." }, { status: 400 });
    await requireOrgPermission(req, orgId, "cd.despacho.ver");

    const bucketParam = (searchParams.get("status") || "pra_enviar").trim();
    const bucket = (BUCKETS as readonly string[]).includes(bucketParam) ? bucketParam : "pra_enviar";
    const fornecedorId = searchParams.get("fornecedorId")?.trim() || null;
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "20", 10) || 20));
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
    const offset = (page - 1) * limit;

    const { data: rows, error } = await supabaseAdmin.rpc("fn_cd_despacho_lista", {
      p_org_id: orgId,
      p_status_bucket: bucket,
      p_fornecedor_id: fornecedorId,
      p_limit: limit,
      p_offset: offset,
    });

    if (error) {
      console.error("[org/cd/pedidos GET]", error.message);
      return NextResponse.json({ error: "Erro ao buscar pedidos." }, { status: 500 });
    }

    type Row = {
      pack_key: string | null;
      total_count: number;
      total_count_buffer: number;
      total_count_pra_enviar: number;
      total_count_retirada: number;
      total_count_enviados: number;
    };
    const allRows = (rows ?? []) as Row[];
    const contadores = allRows[0];
    const pacotes = allRows.filter((r) => r.pack_key != null);

    return NextResponse.json({
      ok: true,
      pacotes,
      total: contadores?.total_count ?? 0,
      page,
      limit,
      abas: {
        buffer: contadores?.total_count_buffer ?? 0,
        pra_enviar: contadores?.total_count_pra_enviar ?? 0,
        retirada: contadores?.total_count_retirada ?? 0,
        enviados: contadores?.total_count_enviados ?? 0,
      },
    });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
