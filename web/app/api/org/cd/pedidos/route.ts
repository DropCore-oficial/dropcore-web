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

// Mesma granularidade de app/fornecedor/pedidos.tsx: uma aba por status, não uma aba
// "Pendências" genérica juntando os 5 (achado 2026-12-03, Sr Stark) — fornecedor não tem
// esse agrupamento, tem Erro/Sem estoque/Bloqueado como abas próprias ao lado de Buffer/Pra
// enviar/etc. Fora do catálogo/Anúncio sem SKU não existem no fornecedor (produto nem tem
// SKU vinculado ainda), copiados do STATUS_LABEL de app/admin/pedidos.tsx.
const PENDENCIA_BUCKET_STATUS: Record<string, string> = {
  erro: "erro_saldo",
  sem_estoque: "pendente_estoque",
  bloqueado: "bloqueado",
  fora_catalogo: "produto_nao_vinculado",
  anuncio_sem_sku: "anuncio_sem_sku",
};
const PACOTE_BUCKETS = ["buffer", "nota_fiscal", "pra_enviar", "retirada", "enviados"] as const;
const BUCKETS = ["todos", ...PACOTE_BUCKETS, ...Object.keys(PENDENCIA_BUCKET_STATUS)] as const;

type PendenciaRow = {
  pedido_id: string | null;
  seller_id: string | null;
  seller_nome: string | null;
  fornecedor_id: string | null;
  fornecedor_nome: string | null;
  nome_produto: string | null;
  marketplace_numero: string | null;
  valor_total: number | null;
  status: string | null;
  motivo_bloqueio: string | null;
  criado_em: string | null;
  total_count: number;
  total_count_erro: number;
  total_count_sem_estoque: number;
  total_count_bloqueado: number;
  total_count_fora_catalogo: number;
  total_count_anuncio_sem_sku: number;
};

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

    const isTodos = bucket === "todos";
    const pendenciaStatus = PENDENCIA_BUCKET_STATUS[bucket] ?? null;
    const isPendenciaBucket = pendenciaStatus != null;

    type Row = {
      pack_key: string | null;
      total_count: number;
      total_count_buffer: number;
      total_count_nota_fiscal: number;
      total_count_pra_enviar: number;
      total_count_retirada: number;
      total_count_enviados: number;
    };

    // Pendências (bloqueado/erro_saldo/pendente_estoque/produto_nao_vinculado/
    // anuncio_sem_sku) é outra RPC — esses pedidos podem nem ter pedido_itens ainda (ver
    // fn_cd_despacho_pendencias_lista), não dá pra montar "pacote" como as outras 4 abas.
    // Chama sempre, mesmo fora da aba: os contadores são calculados independente do
    // p_status pedido, então nenhum badge zera ao trocar de aba. Em "Todos" (achado
    // 2026-12-03, Sr Stark: fornecedor tem Todos, CD tinha que ter também), p_status=null
    // traz os 5 tipos juntos de uma vez — a própria função já suporta isso.
    const pendenciasPromise = supabaseAdmin.rpc("fn_cd_despacho_pendencias_lista", {
      p_org_id: orgId,
      p_status: isTodos ? null : pendenciaStatus,
      p_fornecedor_id: fornecedorId,
      p_limit: isTodos || isPendenciaBucket ? limit : 1,
      p_offset: isTodos ? 0 : isPendenciaBucket ? offset : 0,
    });

    // "Todos" não tem bucket único em fn_cd_despacho_lista (ela só devolve 1 bucket por
    // chamada) — busca os 4 em paralelo e junta, marcando cada pacote com seu bucket real
    // pro badge certo aparecer na lista combinada.
    const despachoPromise = isTodos
      ? Promise.all(
          PACOTE_BUCKETS.map((b) =>
            supabaseAdmin
              .rpc("fn_cd_despacho_lista", { p_org_id: orgId, p_status_bucket: b, p_fornecedor_id: fornecedorId, p_limit: limit, p_offset: 0 })
              .then((r) => ({ ...r, bucket: b }))
          )
        )
      : supabaseAdmin
          .rpc("fn_cd_despacho_lista", { p_org_id: orgId, p_status_bucket: bucket, p_fornecedor_id: fornecedorId, p_limit: limit, p_offset: offset })
          .then((r) => [{ ...r, bucket }]);

    const [pendenciasRes, despachoResList] = await Promise.all([pendenciasPromise, despachoPromise]);

    if (pendenciasRes.error) {
      console.error("[org/cd/pedidos GET] pendencias:", pendenciasRes.error.message);
      return NextResponse.json({ error: "Erro ao buscar pendências." }, { status: 500 });
    }
    const despachoErro = despachoResList.find((r) => r.error);
    if (despachoErro?.error) {
      console.error("[org/cd/pedidos GET]", despachoErro.error.message);
      return NextResponse.json({ error: "Erro ao buscar pedidos." }, { status: 500 });
    }

    const pendenciaRows = (pendenciasRes.data ?? []) as PendenciaRow[];
    const pendenciaContadores = pendenciaRows[0];
    const pendencias = pendenciaRows.filter((r) => r.pedido_id != null);

    // Contadores das 4 abas de pacote vêm sempre prontos em QUALQUER chamada de
    // fn_cd_despacho_lista (calculados sobre o conjunto inteiro, não só o bucket pedido) —
    // usa a 1ª resposta da lista, não precisa somar nada.
    const contadores = (despachoResList[0]?.data as Row[] | null)?.[0];
    const pacotes = despachoResList.flatMap((r) =>
      ((r.data ?? []) as Row[]).filter((row) => row.pack_key != null).map((row) => ({ ...row, bucket: (r as { bucket: string }).bucket }))
    );

    return NextResponse.json({
      ok: true,
      pacotes: isPendenciaBucket ? [] : pacotes,
      pendencias: isPendenciaBucket || isTodos ? pendencias : [],
      total: isTodos ? pacotes.length + pendencias.length : isPendenciaBucket ? (pendenciaContadores?.total_count ?? 0) : (contadores?.total_count ?? 0),
      page,
      limit,
      abas: {
        todos:
          (contadores?.total_count_buffer ?? 0) +
          (contadores?.total_count_nota_fiscal ?? 0) +
          (contadores?.total_count_pra_enviar ?? 0) +
          (contadores?.total_count_retirada ?? 0) +
          (contadores?.total_count_enviados ?? 0) +
          (pendenciaContadores?.total_count_erro ?? 0) +
          (pendenciaContadores?.total_count_sem_estoque ?? 0) +
          (pendenciaContadores?.total_count_bloqueado ?? 0) +
          (pendenciaContadores?.total_count_fora_catalogo ?? 0) +
          (pendenciaContadores?.total_count_anuncio_sem_sku ?? 0),
        buffer: contadores?.total_count_buffer ?? 0,
        nota_fiscal: contadores?.total_count_nota_fiscal ?? 0,
        pra_enviar: contadores?.total_count_pra_enviar ?? 0,
        retirada: contadores?.total_count_retirada ?? 0,
        enviados: contadores?.total_count_enviados ?? 0,
        erro: pendenciaContadores?.total_count_erro ?? 0,
        sem_estoque: pendenciaContadores?.total_count_sem_estoque ?? 0,
        bloqueado: pendenciaContadores?.total_count_bloqueado ?? 0,
        fora_catalogo: pendenciaContadores?.total_count_fora_catalogo ?? 0,
        anuncio_sem_sku: pendenciaContadores?.total_count_anuncio_sem_sku ?? 0,
      },
    });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
