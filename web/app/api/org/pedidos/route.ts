/**
 * GET /api/org/pedidos - Lista pedidos
 * POST /api/org/pedidos - Cria pedido e bloqueia saldo (block-sale integrado)
 * Body POST: { seller_id, fornecedor_id, valor_fornecedor, valor_dropcore, sku_id, nome_produto? }
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireMePermission, OrgAuthError, orgErrorHttpStatus } from "@/lib/apiOrgAuth";
import { executeBlockSale } from "@/lib/blockSale";
import { isInadimplente } from "@/lib/inadimplencia";
import { createOrderCore } from "@/lib/order/createOrderCore";
import { debitarEstoquePedido, reverterEstoquePedido } from "@/lib/order/estoquePedido";
import { dispararSyncEstoqueFornecedorSkus } from "@/lib/fornecedorEstoqueSyncOnChange";
import { notifyFornecedorPedidoParaPostar } from "@/lib/notifyFornecedorPedidoParaPostar";
import { notifySellerPedidoAtencao } from "@/lib/notifySellerPedidoAtencao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Erros do `createOrderCore` que devem bloquear a criação do pedido no portal ORG. */
const CORE_BLOCKING_ERRORS = new Set([
  "SELLER_NOT_FOUND",
  "FORNECEDOR_NOT_FOUND",
  "FORNECEDOR_NOT_LINKED",
  "FORNECEDOR_MISMATCH",
  "SELLER_INADIMPLENTE",
  "FORNECEDOR_INADIMPLENTE",
  "SKU_NOT_FOUND",
  "SKU_INACTIVE",
  "ESTOQUE_INSUFICIENTE",
  "CUSTO_INVALIDO",
  "LIMITE_PLANO_EXCEDIDO",
  "PEDIDO_DUPLICADO",
]);

function toNum(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return parseFloat(String(v ?? "0").replace(",", "."));
}

/** Grupo de abas da tela (mesma lógica de fornecedor/seller) — cada chave cobre vários
 * status reais de uma vez. */
const ABAS_STATUS: Record<string, string[]> = {
  pendencias: ["produto_nao_vinculado", "anuncio_sem_sku", "erro_saldo", "pendente_estoque", "bloqueado"],
  pra_enviar: ["enviado"],
  enviados: ["aguardando_repasse"],
  devolucao: ["em_devolucao", "devolvido", "devolucao_sem_fornecedor", "devolucao_nao_procede", "troca_em_andamento", "troca_concluida"],
  concluidos: ["entregue"],
  cancelados: ["cancelado"],
};
const TODOS_STATUS_VALIDOS = Object.values(ABAS_STATUS).flat();

/** "Em buffer" = enviado, veio do ML, sem etiqueta liberada ainda — mesma condição usada em
 * fornecedor/seller (lá via SQL na RPC; aqui via filtro encadeado porque essa rota não é
 * RPC, é `.from()` de antes da regra 9). Cuidado com NULL: `canal_venda.neq.mercado_livre`
 * sozinho não pega linha com canal_venda nulo (semântica de 3 valores do SQL) — por isso o
 * `canal_venda.is.null` explícito no "excluir". */
function aplicarFiltroBuffer<T>(q: T, bufferMl: "somente" | "excluir" | null): T {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let query = q as any;
  if (bufferMl === "somente") {
    query = query.eq("canal_venda", "mercado_livre").is("etiqueta_pdf_url", null).is("etiqueta_pdf_base64", null);
  } else if (bufferMl === "excluir") {
    query = query.or("canal_venda.is.null,canal_venda.neq.mercado_livre,etiqueta_pdf_url.not.is.null,etiqueta_pdf_base64.not.is.null");
  }
  return query;
}

/** "Etiqueta já impressa" (etiqueta_impressa_em preenchido) — não confundir com "etiqueta
 * existe" (etiqueta_pdf_url/base64): pedido pode ter o PDF disponível e ainda não ter sido
 * impresso pelo fornecedor (achado ao vivo 2026-11-03 — caía errado em "Para retirar" antes
 * de realmente ter sido impresso). Só entra em "Para retirar" quem já imprimiu de verdade. */
function aplicarFiltroEtiquetaImpressa<T>(q: T, etiquetaImpressa: "somente" | "excluir" | null): T {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let query = q as any;
  if (etiquetaImpressa === "somente") {
    query = query.not("etiqueta_impressa_em", "is", null);
  } else if (etiquetaImpressa === "excluir") {
    query = query.is("etiqueta_impressa_em", null);
  }
  return query;
}

/** Resolve ids de seller/fornecedor cujo nome bate com a busca — pra incluir no OR do
 * filtro principal (busca por produto/pedido já é direto na tabela pedidos). */
async function resolverIdsPorNome(orgId: string, busca: string): Promise<{ sellerIds: string[]; fornecedorIds: string[] }> {
  const [sellersRes, fornRes] = await Promise.all([
    supabaseAdmin.from("sellers").select("id").eq("org_id", orgId).ilike("nome", `%${busca}%`),
    supabaseAdmin.from("fornecedores").select("id").eq("org_id", orgId).ilike("nome", `%${busca}%`),
  ]);
  return {
    sellerIds: (sellersRes.data ?? []).map((s) => s.id),
    fornecedorIds: (fornRes.data ?? []).map((f) => f.id),
  };
}

export async function GET(req: Request) {
  try {
    const { org_id } = await requireMePermission(req, "pedidos.ver");
    const { searchParams } = new URL(req.url);
    const statusParam = searchParams.get("status")?.trim();
    const statusArray = statusParam
      ? statusParam.split(",").map((s) => s.trim()).filter((s) => TODOS_STATUS_VALIDOS.includes(s))
      : null;
    const bufferMlParam = searchParams.get("buffer_ml")?.trim();
    const bufferMl = bufferMlParam === "somente" || bufferMlParam === "excluir" ? bufferMlParam : null;
    const etiquetaImpressaParam = searchParams.get("etiqueta_impressa")?.trim();
    const etiquetaImpressa = etiquetaImpressaParam === "somente" || etiquetaImpressaParam === "excluir" ? etiquetaImpressaParam : null;
    // "somente" = só pedidos com devolução CONTESTADA pendente de decisão (ledger
    // EM_DEVOLUCAO + fornecedor_contestou_em). Filtro no SERVIDOR de propósito — bug real
    // 2026-12-07: o chip "Contestadas" filtrava só a página carregada no front, e uma
    // contestação de 22 dias atrás (88 devoluções mais novas na frente = página 5) ficou
    // invisível com o contador em zero, enquanto o e-mail cobrava decisão todo dia.
    const contestadasParam = searchParams.get("contestadas")?.trim();
    const soContestadas = contestadasParam === "somente" || contestadasParam === "1";
    const busca = searchParams.get("busca")?.trim() || null;
    const desde = searchParams.get("desde")?.trim() || null;
    const desdeValido = desde && !Number.isNaN(new Date(desde).getTime()) ? desde : null;
    const ate = searchParams.get("ate")?.trim() || null;
    const ateValido = ate && !Number.isNaN(new Date(ate).getTime()) ? ate : null;
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
    const pageSize = Math.min(300, Math.max(1, parseInt(searchParams.get("limit") || "20", 10) || 20));
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let idsPorNome: { sellerIds: string[]; fornecedorIds: string[] } | null = null;
    if (busca) idsPorNome = await resolverIdsPorNome(org_id, busca);

    function aplicarFiltrosComuns<T>(q: T): T {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let query = q as any;
      if (desdeValido) query = query.gte("criado_em", desdeValido);
      if (ateValido) query = query.lte("criado_em", ateValido);
      if (busca) {
        const ors = [`nome_produto.ilike.%${busca}%`, `marketplace_numero.ilike.%${busca}%`];
        if (idsPorNome?.sellerIds.length) ors.push(`seller_id.in.(${idsPorNome.sellerIds.join(",")})`);
        if (idsPorNome?.fornecedorIds.length) ors.push(`fornecedor_id.in.(${idsPorNome.fornecedorIds.join(",")})`);
        query = query.or(ors.join(","));
      }
      return query;
    }

    // Ids dos pedidos com contestação pendente — sempre buscados (alimentam o contador do
    // chip no front mesmo fora do filtro; volume é pequeno por natureza).
    const { data: contestadasLedger } = await supabaseAdmin
      .from("financial_ledger")
      .select("pedido_id")
      .eq("org_id", org_id)
      .eq("status", "EM_DEVOLUCAO")
      .not("fornecedor_contestou_em", "is", null)
      .not("pedido_id", "is", null);
    const contestadasIds = [...new Set((contestadasLedger ?? []).map((r) => r.pedido_id as string))];

    let query = supabaseAdmin
      .from("pedidos")
      .select(
        "id, seller_id, fornecedor_id, sku_id, nome_produto, marketplace_numero, preco_venda, valor_fornecedor, valor_dropcore, valor_total, status, motivo_bloqueio, cancelado_motivo, ledger_id, criado_em, e_teste, canal_venda, etiqueta_pdf_url, etiqueta_pdf_base64, pedido_origem_troca_id, pedido_reposicao_id",
        { count: "exact" }
      )
      .eq("org_id", org_id)
      .order("criado_em", { ascending: false })
      .range(from, to);
    query = aplicarFiltrosComuns(query);
    if (statusArray && statusArray.length > 0) query = query.in("status", statusArray);
    if (soContestadas) {
      // Lista vazia → id impossível, devolve 0 linhas (PostgREST não aceita in() vazio).
      query = query.in("id", contestadasIds.length ? contestadasIds : ["00000000-0000-0000-0000-000000000000"]);
    }
    query = aplicarFiltroBuffer(query, bufferMl);
    query = aplicarFiltroEtiquetaImpressa(query, etiquetaImpressa);

    const { data, error, count } = await query;
    if (error) {
      if (error.message?.includes("does not exist") || error.code === "42P01") {
        return NextResponse.json({ org_id, pedidos: [], total: 0, page, limit: pageSize, sellers: [], fornecedores: [], abas: {} });
      }
      console.error("[pedidos GET]", error.message);
      return NextResponse.json({ error: "Erro ao buscar pedidos." }, { status: 500 });
    }

    // Contagem por aba — sempre respeitando busca/período (não o status, cada aba é seu
    // próprio balde) + o total geral.
    const contarGrupo = (
      statuses: string[] | null,
      bufferFiltro: "somente" | "excluir" | null = null,
      etiquetaFiltro: "somente" | "excluir" | null = null
    ) => {
      let q = supabaseAdmin.from("pedidos").select("id", { count: "exact", head: true }).eq("org_id", org_id);
      q = aplicarFiltrosComuns(q);
      if (statuses) q = q.in("status", statuses);
      q = aplicarFiltroBuffer(q, bufferFiltro);
      q = aplicarFiltroEtiquetaImpressa(q, etiquetaFiltro);
      return q;
    };
    const [cTodos, cPendencias, cPraEnviar, cBuffer, cRetirada, cEnviados, cDevolucao, cConcluidos, cCancelados] = await Promise.all([
      contarGrupo(null),
      contarGrupo(ABAS_STATUS.pendencias),
      contarGrupo(ABAS_STATUS.pra_enviar, "excluir", "excluir"),
      contarGrupo(ABAS_STATUS.pra_enviar, "somente"),
      contarGrupo(ABAS_STATUS.pra_enviar, null, "somente"),
      contarGrupo(ABAS_STATUS.enviados),
      contarGrupo(ABAS_STATUS.devolucao),
      contarGrupo(ABAS_STATUS.concluidos),
      contarGrupo(ABAS_STATUS.cancelados),
    ]);
    const abas = {
      todos: cTodos.count ?? 0,
      pendencias: cPendencias.count ?? 0,
      pra_enviar: cPraEnviar.count ?? 0,
      buffer: cBuffer.count ?? 0,
      retirada: cRetirada.count ?? 0,
      enviados: cEnviados.count ?? 0,
      devolucao: cDevolucao.count ?? 0,
      concluidos: cConcluidos.count ?? 0,
      cancelados: cCancelados.count ?? 0,
      // Contagem REAL de contestadas pendentes (banco inteiro, não a página carregada).
      contestadas: contestadasIds.length,
    };

    // Enriquecer com nomes de seller e fornecedor
    const sellerIds = [...new Set((data ?? []).map((p) => p.seller_id))];
    const fornIds = [...new Set((data ?? []).map((p) => p.fornecedor_id))];

    const [sellersRes, fornRes, sellersOrgRes, fornecedoresOrgRes] = await Promise.all([
      sellerIds.length > 0
        ? supabaseAdmin.from("sellers").select("id, nome").in("id", sellerIds)
        : { data: [] },
      fornIds.length > 0
        ? supabaseAdmin.from("fornecedores").select("id, nome").in("id", fornIds)
        : { data: [] },
      // Lista completa da org (não só quem tem pedido) — usada pra popular os selects da tela.
      supabaseAdmin.from("sellers").select("id, nome, documento").eq("org_id", org_id).order("nome", { ascending: true }),
      supabaseAdmin.from("fornecedores").select("id, nome").eq("org_id", org_id).order("nome", { ascending: true }),
    ]);

    const sellersMap = new Map((sellersRes.data ?? []).map((s) => [s.id, s.nome]));
    const fornMap = new Map((fornRes.data ?? []).map((f) => [f.id, f.nome]));

    // Pedido de reposição de troca referenciado pelo original — busca só o marketplace_numero
    // pra mostrar o link direto no card, sem o admin precisar procurar em Concluídos
    // (achado real 2026-11-15: pedido ficava "perdido" no meio de 150 concluídos).
    const reposicaoIds = [...new Set((data ?? []).map((p) => p.pedido_reposicao_id).filter(Boolean))] as string[];
    const { data: reposicaoRows } = reposicaoIds.length
      ? await supabaseAdmin.from("pedidos").select("id, marketplace_numero").in("id", reposicaoIds)
      : { data: [] as Array<{ id: string; marketplace_numero: string | null }> };
    const reposicaoMap = new Map((reposicaoRows ?? []).map((r) => [r.id, r.marketplace_numero]));

    const enriched = (data ?? []).map((p) => ({
      ...p,
      seller_nome: sellersMap.get(p.seller_id) ?? "—",
      fornecedor_nome: fornMap.get(p.fornecedor_id) ?? "—",
      pedido_reposicao_marketplace_numero: p.pedido_reposicao_id ? reposicaoMap.get(p.pedido_reposicao_id) ?? null : null,
    }));

    return NextResponse.json({
      org_id,
      pedidos: enriched,
      total: count ?? enriched.length,
      page,
      limit: pageSize,
      sellers: sellersOrgRes.data ?? [],
      fornecedores: (fornecedoresOrgRes.data ?? []).filter((f) => f.id && f.nome),
      abas,
    });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}

export async function POST(req: Request) {
  try {
    const { org_id, plano } = await requireMePermission(req, "pedidos.criar_manual");
    const body = await req.json();
    const seller_id = body?.seller_id ?? null;
    const fornecedor_id = body?.fornecedor_id ?? null;
    const valor_fornecedor = toNum(body?.valor_fornecedor);
    const valor_dropcore = toNum(body?.valor_dropcore);
    const sku_id =
      body?.sku_id != null && String(body.sku_id).trim() !== ""
        ? String(body.sku_id).trim()
        : null;
    const nome_produto = body?.nome_produto ? String(body.nome_produto).trim() : null;
    const preco_venda = body?.preco_venda ? toNum(body.preco_venda) : null;

    if (!seller_id || !fornecedor_id) {
      return NextResponse.json({ error: "seller_id e fornecedor_id são obrigatórios." }, { status: 400 });
    }
    if (valor_fornecedor < 0 || valor_dropcore < 0) {
      return NextResponse.json({ error: "valor_fornecedor e valor_dropcore devem ser >= 0." }, { status: 400 });
    }
    const valor_total = valor_fornecedor + valor_dropcore;
    if (valor_total <= 0) {
      return NextResponse.json({ error: "valor_total deve ser positivo." }, { status: 400 });
    }

    if (sku_id == null) {
      return NextResponse.json(
        {
          ok: false,
          error: "SKU é obrigatório para criar pedido pelo painel da organização.",
          error_code: "SKU_REQUIRED_ORG_ORDER",
        },
        { status: 422 }
      );
    }

    // TODO: no futuro usar essa referencia_externa para bloqueio de duplicidade (igual ERP).
    const referenciaExternaGerada = `ORG-${String(org_id).trim()}-${String(seller_id).trim()}-${Date.now()}`;

    // TODO: reforçar com índice único parcial em banco após saneamento/backfill de dados.
    const { data: pedidoDup, error: pedidoDupErr } = await supabaseAdmin
      .from("pedidos")
      .select("id, status, referencia_externa")
      .eq("org_id", org_id)
      .eq("seller_id", seller_id)
      .eq("referencia_externa", referenciaExternaGerada)
      .order("criado_em", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (pedidoDupErr) {
      console.error("[pedidos POST] duplicate-check:", pedidoDupErr.message);
      return NextResponse.json({ ok: false, error: "Erro ao validar duplicidade do pedido." }, { status: 500 });
    }
    if (pedidoDup) {
      return NextResponse.json(
        {
          ok: false,
          error: "Já existe pedido com esta referência externa.",
          error_code: "PEDIDO_DUPLICADO",
          pedido_existente: {
            pedido_id: pedidoDup.id,
            status: pedidoDup.status,
            referencia_externa: pedidoDup.referencia_externa,
          },
        },
        { status: 409 }
      );
    }

    const coreResult = await createOrderCore({
      org_id,
      seller_id,
      fornecedor_id,
      origem: "org",
      itens: [
        {
          sku_id,
          quantidade: 1,
        },
      ],
      pedido_meta: {
        referencia_externa: referenciaExternaGerada,
      },
      opcoes: {
        validar_estoque: false,
        baixar_estoque: false,
        permitir_multiplos_itens: false,
        validar_valores_por_sku: false,
      },
    });
    if (coreResult.ok === false) {
      console.warn("[ORDER_CORE_VALIDATION_FAIL]", coreResult);
      const code = coreResult.error_code;
      if (code && CORE_BLOCKING_ERRORS.has(code)) {
        const status =
          typeof coreResult.http_status_sugerido === "number" ? coreResult.http_status_sugerido : 400;
        return NextResponse.json(
          {
            ok: false,
            error: coreResult.error_message ?? "Validação do pedido falhou.",
            error_code: code,
            detalhes: coreResult.detalhes,
          },
          { status }
        );
      }
      const nbStatus =
        typeof coreResult.http_status_sugerido === "number" ? coreResult.http_status_sugerido : 422;
      return NextResponse.json(
        {
          ok: false,
          error: coreResult.error_message ?? "Validação do pedido não concluída.",
          error_code: code ?? "ORDER_CORE_FAILED",
          detalhes: coreResult.detalhes,
        },
        { status: nbStatus }
      );
    }

    const valorFornecedorCore = coreResult.valor_fornecedor ?? 0;
    const valorDropcoreCore = coreResult.valor_dropcore ?? 0;
    const valorTotalCore = coreResult.valor_total ?? 0;
    if (valorTotalCore <= 0) {
      return NextResponse.json(
        {
          ok: false,
          error: "Valores do pedido inválidos no catálogo.",
          error_code: "CORE_VALUES_INVALID",
        },
        { status: 422 }
      );
    }

    // Todas as validações de negócio (plano, inadimplência, SKU habilitado) rodam ANTES do
    // débito de estoque — débito é a última etapa reversível-mas-cara, não a primeira; um
    // early-return de regra de negócio nunca pode deixar estoque debitado sem pedido (achado
    // 2026-10-12: todos esses `return` abaixo ficavam depois do débito e nenhum revertia).
    const orgPlano = String(plano ?? "starter").toLowerCase();

    // Regra: fornecedor premium só para plano Pro
    const { data: forn, error: fornErr } = await supabaseAdmin
      .from("fornecedores")
      .select("premium")
      .eq("id", fornecedor_id)
      .eq("org_id", org_id)
      .maybeSingle();
    if (fornErr) {
      console.error("[pedidos POST] fornecedor query:", fornErr.message);
      return NextResponse.json({ error: "Erro ao verificar fornecedor." }, { status: 500 });
    }
    if (!forn) return NextResponse.json({ error: "Fornecedor não encontrado." }, { status: 404 });
    if (forn.premium && orgPlano !== "pro") {
      return NextResponse.json(
        { error: "Este fornecedor é Premium. Disponível apenas no Plano Pro.", code: "FORNECEDOR_PREMIUM" },
        { status: 403 }
      );
    }

    // Regra: limite 200 vendas/mês para Starter
    if (orgPlano === "starter") {
      const inicioMes = new Date();
      inicioMes.setDate(1);
      inicioMes.setHours(0, 0, 0, 0);
      const { count, error: countErr } = await supabaseAdmin
        .from("pedidos")
        .select("id", { count: "exact", head: true })
        .eq("org_id", org_id)
        .gte("criado_em", inicioMes.toISOString())
        .or("status.eq.enviado,status.eq.aguardando_repasse,status.eq.entregue,status.eq.devolvido");
      if (!countErr && typeof count === "number" && count >= 200) {
        return NextResponse.json(
          { error: "Limite de 200 vendas do plano Starter atingido. Faça upgrade para Pro." },
          { status: 403 }
        );
      }
    }

    // Regra: inadimplência bloqueia pedido
    const [sellerInadimplente, fornInadimplente] = await Promise.all([
      isInadimplente(supabaseAdmin, org_id, "seller", seller_id),
      isInadimplente(supabaseAdmin, org_id, "fornecedor", fornecedor_id),
    ]);
    if (sellerInadimplente) {
      return NextResponse.json(
        { error: "Seller inadimplente. Regularize as mensalidades pendentes antes de criar pedidos.", code: "SELLER_INADIMPLENTE" },
        { status: 403 }
      );
    }
    if (fornInadimplente) {
      return NextResponse.json(
        { error: "Fornecedor inadimplente. Regularize as mensalidades pendentes antes de criar pedidos.", code: "FORNECEDOR_INADIMPLENTE" },
        { status: 403 }
      );
    }

    const { data: sellerRow, error: sellerLookupErr } = await supabaseAdmin
      .from("sellers")
      .select("id, plano, fornecedor_id")
      .eq("id", seller_id)
      .eq("org_id", org_id)
      .maybeSingle();
    if (sellerLookupErr) {
      console.error("[pedidos POST] seller:", sellerLookupErr.message);
      return NextResponse.json({ error: "Erro ao verificar seller." }, { status: 500 });
    }
    if (!sellerRow) {
      return NextResponse.json({ error: "Seller não encontrado nesta organização." }, { status: 404 });
    }
    if (String(sellerRow.fornecedor_id ?? "") !== String(fornecedor_id)) {
      return NextResponse.json(
        { error: "O fornecedor_id do pedido não coincide com o fornecedor ligado a este seller." },
        { status: 400 }
      );
    }

    if (sku_id) {
      const { data: skuCheck, error: skuErr } = await supabaseAdmin
        .from("skus")
        .select("id, sku, org_id, fornecedor_id, status")
        .eq("id", sku_id)
        .maybeSingle();
      if (skuErr) {
        console.error("[pedidos POST] sku:", skuErr.message);
        return NextResponse.json({ error: "Erro ao validar SKU." }, { status: 500 });
      }
      if (!skuCheck || String(skuCheck.org_id) !== org_id || String(skuCheck.fornecedor_id ?? "") !== String(fornecedor_id)) {
        return NextResponse.json({ error: "SKU inválido para este pedido (org/fornecedor)." }, { status: 400 });
      }
      if (String(skuCheck.status ?? "").toLowerCase() !== "ativo") {
        return NextResponse.json({ error: "SKU inativo — não pode ser usado no pedido." }, { status: 400 });
      }
    }

    const debitoEstoque = await debitarEstoquePedido([
      {
        sku_id,
        quantidade: 1,
      },
    ]);
    if (!debitoEstoque.ok) {
      const status =
        debitoEstoque.error_code === "ESTOQUE_INSUFICIENTE"
          ? 409
          : debitoEstoque.error_code === "ESTOQUE_INPUT_INVALIDO" || debitoEstoque.error_code === "SKU_NOT_FOUND"
            ? 400
            : 500;
      return NextResponse.json(
        {
          ok: false,
          error: debitoEstoque.error_message ?? "Falha ao debitar estoque.",
          error_code: debitoEstoque.error_code ?? "ESTOQUE_DEBITO_FAILED",
          detalhes: debitoEstoque.detalhes,
        },
        { status }
      );
    }
    const estoqueDebitos = debitoEstoque.debitos ?? [];
    const tryReverterEstoque = async (): Promise<void> => {
      if (estoqueDebitos.length === 0) return;
      const rev = await reverterEstoquePedido(estoqueDebitos);
      if (!rev.ok) {
        console.error("[pedidos POST] falha ao reverter estoque:", rev.error_code, rev.error_message, rev.detalhes);
      }
    };

    // 1) Criar pedido (status enviado; ledger_id preenchido após block-sale)
    const { data: pedido, error: insertErr } = await supabaseAdmin
      .from("pedidos")
      .insert({
        org_id,
        seller_id,
        fornecedor_id,
        valor_fornecedor: valorFornecedorCore,
        valor_dropcore: valorDropcoreCore,
        valor_total: valorTotalCore,
        status: "enviado",
        referencia_externa: referenciaExternaGerada,
        sku_id: sku_id ?? null,
        nome_produto: nome_produto ?? null,
        preco_venda: preco_venda ?? null,
      })
      .select("id, valor_total, criado_em")
      .single();

    if (insertErr) {
      const isUniqueViolation =
        insertErr.code === "23505" ||
        String(insertErr.message ?? "").toLowerCase().includes("duplicate key") ||
        String(insertErr.message ?? "").includes("23505");
      await tryReverterEstoque();
      if (isUniqueViolation) {
        return NextResponse.json(
          {
            ok: false,
            error: "Já existe pedido com esta referência externa.",
            error_code: "PEDIDO_DUPLICADO",
          },
          { status: 409 }
        );
      }
      if (insertErr.message?.includes("does not exist") || insertErr.code === "42P01") {
        return NextResponse.json(
          { error: "Tabela pedidos não existe. Execute o script create-pedidos.sql." },
          { status: 503 }
        );
      }
      console.error("[pedidos POST] insert:", insertErr.message);
      return NextResponse.json({ error: "Erro ao criar pedido." }, { status: 500 });
    }

    // 1b) Salvar item do pedido se SKU informado
    if (sku_id) {
      const { error: pedidoItensErr } = await supabaseAdmin.from("pedido_itens").insert({
        pedido_id: pedido.id,
        sku_id,
        nome_produto: nome_produto ?? null,
        quantidade: 1,
        preco_unitario: valorTotalCore,
        valor_total: valorTotalCore,
        fornecedor_id,
        valor_fornecedor: valorFornecedorCore,
        valor_dropcore: valorDropcoreCore,
      });
      if (pedidoItensErr) {
        await tryReverterEstoque();
        await supabaseAdmin.from("pedidos").update({ status: "cancelado" }).eq("id", pedido.id);
        console.error("[pedidos POST] pedido_itens:", pedidoItensErr.message);
        return NextResponse.json({ error: "Erro ao criar itens do pedido.", pedido_id: pedido.id }, { status: 500 });
      }
    }

    // 2) Bloquear saldo (block-sale)
    const blockResult = await executeBlockSale({
      org_id,
      seller_id,
      fornecedor_id,
      pedido_id: pedido.id,
      valor_fornecedor: valorFornecedorCore,
      valor_dropcore: valorDropcoreCore,
    });

    if (!blockResult.ok) {
      await tryReverterEstoque();
      if (blockResult.code === "SALDO_INSUFICIENTE") {
        await supabaseAdmin.from("pedidos").update({ status: "erro_saldo" }).eq("id", pedido.id);
        notifySellerPedidoAtencao({
          org_id,
          seller_id,
          pedido_id: pedido.id,
          tipo: "erro_saldo",
          motivo: `Saldo insuficiente para o pedido${referenciaExternaGerada ? ` ${referenciaExternaGerada}` : ""} (R$ ${blockResult.valor_total.toFixed(2)}). Saldo disponível: R$ ${blockResult.saldo_disponivel.toFixed(2)}. Recarregue seus créditos DropCore.`,
        });
        return NextResponse.json(
          {
            error: "Saldo insuficiente para este pedido.",
            code: "SALDO_INSUFICIENTE",
            saldo_disponivel: blockResult.saldo_disponivel,
            valor_total: blockResult.valor_total,
            pedido_id: pedido.id,
          },
          { status: 402 }
        );
      }
      await supabaseAdmin.from("pedidos").update({ status: "cancelado" }).eq("id", pedido.id);
      return NextResponse.json(
        {
          error:
            blockResult.code === "SELLER_NAO_ENCONTRADO"
              ? "Seller não encontrado."
              : blockResult.code === "LEDGER_NAO_DISPONIVEL"
                ? "Ledger não disponível."
                : blockResult.message ?? "Erro ao bloquear saldo.",
          pedido_id: pedido.id,
        },
        { status: blockResult.code === "SELLER_NAO_ENCONTRADO" ? 404 : 500 }
      );
    }

    // 3) Atualizar pedido com ledger_id
    await supabaseAdmin
      .from("pedidos")
      .update({ ledger_id: blockResult.ledger_id, atualizado_em: new Date().toISOString() })
      .eq("id", pedido.id);

    await notifyFornecedorPedidoParaPostar({
      org_id,
      fornecedor_id,
      pedido_id: pedido.id,
      valor_fornecedor: valorFornecedorCore,
    });

    notifySellerPedidoAtencao({
      org_id,
      seller_id,
      pedido_id: pedido.id,
      tipo: "pedido_novo",
      motivo: `Novo pedido${referenciaExternaGerada ? ` ${referenciaExternaGerada}` : ""} de R$ ${blockResult.valor_total.toFixed(2)} recebido.${preco_venda ? ` Vendido por R$ ${preco_venda.toFixed(2)}.` : ""}`,
    });

    const skuCodesEstoque = estoqueDebitos.map((d) => d.sku).filter((s): s is string => Boolean(s?.trim()));
    if (skuCodesEstoque.length > 0) {
      dispararSyncEstoqueFornecedorSkus({
        orgId: org_id,
        fornecedorId: fornecedor_id,
        skuCodes: skuCodesEstoque,
      });
    }

    return NextResponse.json({
      ok: true,
      pedido_id: pedido.id,
      ledger_id: blockResult.ledger_id,
      valor_total: blockResult.valor_total,
      status: blockResult.status,
      ciclo_repasse: blockResult.ciclo_repasse,
      criado_em: pedido.criado_em,
    });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
