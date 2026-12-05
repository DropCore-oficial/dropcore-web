/**
 * GET /api/seller/me
 * Retorna dados do seller autenticado: saldo, plano, org, extrato recente.
 * Requer Bearer token do seller (Supabase Auth).
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { createClient } from "@supabase/supabase-js";
import { isPortalTrialAtivo } from "@/lib/portalTrial";
import { MESES_MINIMOS_COM_FORNECEDOR, dataMinimaTrocaFornecedor, podeTrocarFornecedorAgora } from "@/lib/sellerFornecedorVinculo";
import { cadastroSellerDocumentoPendente, planoSellerDefinido, sellerCadastroPendente } from "@/lib/sellerDocumento";
import { fetchMensalidadeSellerPorPlano } from "@/lib/sellerPlanoPrecos";
import { getSellerCreditoResumo } from "@/lib/sellerCreditLots";
import {
  qtdFornecedorCdExtraCobravel,
  qtdFornecedorCdExtraCortesia,
  valorAddonCdFornecedorExtra,
} from "@/lib/cdFornecedorExtraAddonPrecos";
import { hojeYmdSaoPaulo } from "@/lib/mensalidadeDiaVencimento";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const auth = req.headers.get("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
    if (!token) {
      return NextResponse.json({ error: "Sem token de autenticação." }, { status: 401 });
    }

    // Valida o token e obtém o user
    const sbAnon = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false } }
    );
    const { data: userData, error: userErr } = await sbAnon.auth.getUser(token);
    if (userErr || !userData?.user) {
      return NextResponse.json({ error: "Token inválido ou expirado." }, { status: 401 });
    }

    const user_id = userData.user.id;

    // Busca o seller vinculado a esse user_id
    const { data: seller, error: sellerErr } = await supabaseAdmin
      .from("sellers")
      .select(
        "id, org_id, nome, documento, plano, plano_ciclo, plano_ciclo_carencia_fim, plano_ciclo_valor_travado, plano_ciclo_compromisso_fim, mensalidade_valor_travado, status, saldo_atual, saldo_bloqueado, saldo_bloqueado_devolucao, data_entrada, email, telefone, gestores_ia_addon_ativo"
      )
      .eq("user_id", user_id)
      .maybeSingle();

    if (sellerErr || !seller) {
      return NextResponse.json({ error: "Seller não encontrado para este usuário." }, { status: 404 });
    }

    if (seller.status === "bloqueado") {
      return NextResponse.json({ error: "Conta bloqueada. Entre em contato com o suporte." }, { status: 403 });
    }

    let logo_url: string | null = null;
    const lrLogo = await supabaseAdmin.from("sellers").select("logo_url").eq("id", seller.id).maybeSingle();
    if (lrLogo.error) {
      const missing =
        String(lrLogo.error.code ?? "") === "42703" ||
        String(lrLogo.error.message ?? "").toLowerCase().includes("logo_url") ||
        String(lrLogo.error.message ?? "").toLowerCase().includes("does not exist");
      if (!missing) {
        return NextResponse.json({ error: lrLogo.error.message }, { status: 500 });
      }
    } else {
      logo_url = (lrLogo.data as { logo_url?: string | null } | null)?.logo_url ?? null;
    }

    let fornecedor_id: string | null = null;
    let fornecedor_nome: string | null = null;
    let fornecedor_vinculado_em: string | null = null;
    let fornecedor_desvinculo_liberado = false;
    {
      const rFull = await supabaseAdmin
        .from("sellers")
        .select("fornecedor_id, fornecedor_vinculado_em, fornecedor_desvinculo_liberado")
        .eq("id", seller.id)
        .maybeSingle();
      if (rFull.error && (rFull.error.message?.includes("column") || rFull.error.code === "42703")) {
        const r2 = await supabaseAdmin.from("sellers").select("fornecedor_id").eq("id", seller.id).maybeSingle();
        fornecedor_id = (r2.data as { fornecedor_id?: string | null } | null)?.fornecedor_id ?? null;
      } else {
        const s2 = rFull.data as {
          fornecedor_id?: string | null;
          fornecedor_vinculado_em?: string | null;
          fornecedor_desvinculo_liberado?: boolean | null;
        } | null;
        fornecedor_id = s2?.fornecedor_id ?? null;
        fornecedor_vinculado_em = s2?.fornecedor_vinculado_em ?? null;
        fornecedor_desvinculo_liberado = Boolean(s2?.fornecedor_desvinculo_liberado);
      }
      if (fornecedor_id) {
        const { data: forn } = await supabaseAdmin.from("fornecedores").select("nome").eq("id", fornecedor_id).maybeSingle();
        fornecedor_nome = forn?.nome ?? null;
      }
    }

    // Fornecedor adicional do CD: o 1º vínculo é incluso na mensalidade, cada um a mais soma
    // R$49,90/mês (ver cdFornecedorExtraAddonPrecos.ts) — mostrado aqui pro seller entender
    // de onde vem o valor extra, mesma conta usada na geração real (gerarMensalidadesCicloOrg.ts).
    const { data: vinculosCdRows } = await supabaseAdmin
      .from("seller_fornecedor_vinculos")
      .select("vinculado_em, cortesia, cortesia_ate")
      .eq("seller_id", seller.id)
      .is("desvinculado_em", null);
    const vinculosCdParaCobranca = (vinculosCdRows ?? []) as {
      vinculado_em: string;
      cortesia: boolean;
      cortesia_ate: string | null;
    }[];
    const hojeCdYmd = hojeYmdSaoPaulo();
    const cd_fornecedor_extra_count = qtdFornecedorCdExtraCobravel(vinculosCdParaCobranca, hojeCdYmd);
    const cd_fornecedor_extra_valor_mensal = valorAddonCdFornecedorExtra(cd_fornecedor_extra_count);
    const cd_fornecedor_extra_cortesia_count = qtdFornecedorCdExtraCortesia(vinculosCdParaCobranca, hojeCdYmd);

    const podeTrocarArmazem = !fornecedor_id || podeTrocarFornecedorAgora(fornecedor_vinculado_em, fornecedor_desvinculo_liberado, false);
    const dataMinTroca = dataMinimaTrocaFornecedor(fornecedor_vinculado_em);
    const vinculo_fornecedor = {
      ativo: Boolean(fornecedor_id),
      vinculado_em: fornecedor_vinculado_em,
      pode_trocar_a_partir_de: dataMinTroca?.toISOString() ?? null,
      meses_minimos: MESES_MINIMOS_COM_FORNECEDOR,
      dentro_compromisso: Boolean(fornecedor_id) && !podeTrocarArmazem,
      liberado_antecipado: fornecedor_desvinculo_liberado,
    };

    // Extrato recente (últimas 200 movimentações do ledger — só pra lista visual "Extrato
    // recente"; analytics/KPIs usam fn_seller_dashboard_analytics_30d abaixo, que agrega
    // direto em pedidos sem cap de linha — achado ao vivo 2026-09-22: seller com mais de
    // 200 lançamentos no período tinha Lucro/Receita/Pedidos(mês) subcontados porque a
    // conta antiga somava só essas 200 linhas mais recentes em JS).
    const { data: extrato } = await supabaseAdmin
      .from("financial_ledger")
      .select("id, tipo, fornecedor_id, valor_total, status, data_evento, referencia, pedido_id, em_devolucao_entrega_confirmada_ml_em")
      .eq("org_id", seller.org_id)
      .eq("seller_id", seller.id)
      .order("data_evento", { ascending: false })
      .limit(200);

    const { data: analyticsRaw, error: analyticsErr } = await supabaseAdmin.rpc("fn_seller_dashboard_analytics_30d", {
      p_seller_id: seller.id,
      p_org_id: seller.org_id,
    });
    if (analyticsErr) console.error("[seller/me] fn_seller_dashboard_analytics_30d:", analyticsErr.message);
    const analytics_30d = analyticsErr ? null : analyticsRaw;

    // Enriquecer extrato com nome do fornecedor
    const fornIds = [...new Set((extrato ?? []).map((e) => e.fornecedor_id).filter(Boolean))] as string[];
    let fornNomes: Record<string, string> = {};
    if (fornIds.length > 0) {
      const { data: forns } = await supabaseAdmin.from("fornecedores").select("id, nome").in("id", fornIds);
      for (const f of forns ?? []) fornNomes[f.id] = f.nome;
    }

    // Buscar nome_produto dos pedidos vinculados ao extrato
    const pedidoIds = [...new Set((extrato ?? []).map((e) => e.pedido_id).filter(Boolean))] as string[];
    let pedidoNomes: Record<string, string> = {};
    let pedidoDetalhes: Record<string, { preco_venda: number | null; custo: number; canal_venda: string | null }> = {};
    let pedidoStatusById: Record<string, string> = {};
    if (pedidoIds.length > 0) {
      const { data: pedidosData } = await supabaseAdmin
        .from("pedidos")
        .select("id, nome_produto, preco_venda, valor_fornecedor, valor_dropcore, valor_total, status, canal_venda")
        .in("id", pedidoIds);
      type PedidoRow = {
        id: string;
        nome_produto: string | null;
        preco_venda: number | null;
        valor_fornecedor: number;
        valor_dropcore: number;
        valor_total: number;
        status: string;
        canal_venda: string | null;
      };
      for (const p of (pedidosData ?? []) as PedidoRow[]) {
        if (p.nome_produto) pedidoNomes[p.id] = p.nome_produto;
        pedidoDetalhes[p.id] = {
          preco_venda: p.preco_venda ? Number(p.preco_venda) : null,
          custo: Number(p.valor_total),
          canal_venda: p.canal_venda,
        };
        pedidoStatusById[p.id] = p.status;
      }
    }

    /** Se o ledger ficou BLOQUEADO mas o pedido já avançou, o extrato acompanha o pedido (evita dessincronia). */
    function statusExtratoAlinhadoPedido(
      tipo: string,
      ledgerStatus: string,
      pedidoId: string | null
    ): string {
      if (!pedidoId || (tipo !== "BLOQUEIO" && tipo !== "VENDA")) return ledgerStatus;
      if (ledgerStatus !== "BLOQUEADO") return ledgerStatus;
      const ps = pedidoStatusById[pedidoId];
      if (!ps) return ledgerStatus;
      if (ps === "aguardando_repasse") return "AGUARDANDO_REPASSE";
      if (ps === "entregue") return "ENTREGUE";
      if (ps === "devolvido") return "DEVOLVIDO";
      if (ps === "cancelado") return "CANCELADO";
      return ledgerStatus;
    }

    const extratoEnriquecido = (extrato ?? []).map((e) => ({
      id: e.id,
      tipo: e.tipo,
      valor_total: Number(e.valor_total),
      status: statusExtratoAlinhadoPedido(e.tipo, e.status, e.pedido_id ?? null),
      data_evento: e.data_evento,
      referencia: e.referencia,
      pedido_id: e.pedido_id,
      nome_produto: e.pedido_id ? (pedidoNomes[e.pedido_id] ?? null) : null,
      preco_venda: e.pedido_id ? (pedidoDetalhes[e.pedido_id]?.preco_venda ?? null) : null,
      custo: e.pedido_id ? (pedidoDetalhes[e.pedido_id]?.custo ?? null) : null,
      canal_venda: e.pedido_id ? (pedidoDetalhes[e.pedido_id]?.canal_venda ?? null) : null,
      fornecedor_nome: e.fornecedor_id ? (fornNomes[e.fornecedor_id] ?? "—") : null,
      em_devolucao_entrega_confirmada_ml_em: e.em_devolucao_entrega_confirmada_ml_em ?? null,
    }));

    /**
     * Com ledger v2 + trigger, `sellers.saldo_atual` já é o disponível (fn_seller_saldo_from_ledger.saldo_disponivel).
     * Subtrair saldo_bloqueado outra vez subestimava o disponível e misturava semântica com o cartão "Saldo total".
     */
    const saldoDisponivel = Math.max(0, Number(seller.saldo_atual ?? 0));

    /** Custo médio por pedido (BLOQUEIO/VENDA) para estimar quantos pedidos o saldo ainda cobre.
     * Fallback só entra em cena se a RPC de analytics falhar — o extrato capado em 200 linhas
     * ainda serve de aproximação razoável nesse caso raro. */
    function custoMedioPedidosRecentesFallback(): { media: number | null; amostra: number } {
      const linhas = extratoEnriquecido.filter(
        (e) => (e.tipo === "BLOQUEIO" || e.tipo === "VENDA") && String(e.status).toUpperCase() !== "CANCELADO"
      );
      if (linhas.length === 0) return { media: null, amostra: 0 };
      const soma = linhas.reduce((s, e) => s + (Number.isFinite(e.valor_total) ? e.valor_total : 0), 0);
      return { media: soma / linhas.length, amostra: linhas.length };
    }

    const analyticsPedidos30d = typeof analytics_30d?.pedidos_30d === "number" ? analytics_30d.pedidos_30d : null;
    const analyticsCusto30d = typeof analytics_30d?.custo_30d === "number" ? analytics_30d.custo_30d : null;

    let custoMedioPedido: number | null;
    let amostraPedidos: number;
    if (analyticsPedidos30d != null && analyticsPedidos30d > 0 && analyticsCusto30d != null) {
      custoMedioPedido = analyticsCusto30d / analyticsPedidos30d;
      amostraPedidos = analyticsPedidos30d;
    } else {
      const fallback = custoMedioPedidosRecentesFallback();
      custoMedioPedido = fallback.media;
      amostraPedidos = fallback.amostra;
    }

    const pedidosEstimados =
      custoMedioPedido != null && custoMedioPedido > 0 ? Math.floor(saldoDisponivel / custoMedioPedido) : null;

    let saldo_alerta_nivel: "ok" | "atencao" | "critico" = "ok";
    if (pedidosEstimados != null) {
      if (pedidosEstimados < 2 || saldoDisponivel <= 0) saldo_alerta_nivel = "critico";
      else if (pedidosEstimados < 8) saldo_alerta_nivel = "atencao";
    } else {
      if (saldoDisponivel < 100) saldo_alerta_nivel = "critico";
      else if (saldoDisponivel < 400) saldo_alerta_nivel = "atencao";
    }

    const saldo_alerta = {
      nivel: saldo_alerta_nivel,
      saldo_disponivel: saldoDisponivel,
      custo_medio_pedido: custoMedioPedido != null && custoMedioPedido > 0 ? Math.round(custoMedioPedido * 100) / 100 : null,
      amostra_pedidos: amostraPedidos,
      pedidos_estimados: pedidosEstimados,
    };

    // KPIs do mês atual — vem da RPC (sem cap de linha); cai pro extrato capado só se a RPC falhar.
    let pedidosMesCount: number;
    let totalMes: number;
    if (typeof analytics_30d?.pedidos_mes === "number" && typeof analytics_30d?.volume_mes === "number") {
      pedidosMesCount = analytics_30d.pedidos_mes;
      totalMes = analytics_30d.volume_mes;
    } else {
      const now = new Date();
      const inicioMes = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const pedidosMesFallback = extratoEnriquecido.filter(
        (e) => (e.tipo === "BLOQUEIO" || e.tipo === "VENDA") && e.data_evento >= inicioMes && e.status !== "CANCELADO"
      );
      pedidosMesCount = pedidosMesFallback.length;
      totalMes = pedidosMesFallback.reduce((s, e) => s + e.valor_total, 0);
    }

    // Depósitos PIX recentes
    const { data: depositos } = await supabaseAdmin
      .from("seller_depositos_pix")
      .select("id, valor, status, criado_em, aprovado_em, credito_expira_em")
      .eq("org_id", seller.org_id)
      .eq("seller_id", seller.id)
      .order("criado_em", { ascending: false })
      .limit(10);

    let credito_resumo: Awaited<ReturnType<typeof getSellerCreditoResumo>> | null = null;
    try {
      credito_resumo = await getSellerCreditoResumo(seller.id);
    } catch {
      credito_resumo = null;
    }

    const cadastro_dados_pendente = cadastroSellerDocumentoPendente(seller.documento);
    const plano_pendente = !planoSellerDefinido(seller.plano);
    const cadastro_pendente = sellerCadastroPendente(seller.documento, seller.plano);

    const [plano_precos_mensalidade, pedidosAtencaoRes, anunciosProblemaRes] = await Promise.all([
      fetchMensalidadeSellerPorPlano(supabaseAdmin),
      supabaseAdmin
        .from("pedidos")
        .select("id", { count: "exact", head: true })
        .eq("org_id", seller.org_id)
        .eq("seller_id", seller.id)
        .in("status", ["bloqueado", "pendente_estoque"]),
      // Placeholder de venda que nunca completou (produto fora do catálogo / anúncio sem
      // SKU) — não é "pedido" travado com dinheiro, é cadastro/anúncio pra corrigir. Card
      // separado do de cima pra não misturar as duas naturezas.
      supabaseAdmin
        .from("pedidos")
        .select("id", { count: "exact", head: true })
        .eq("org_id", seller.org_id)
        .eq("seller_id", seller.id)
        .in("status", ["produto_nao_vinculado", "anuncio_sem_sku"]),
    ]);
    const pedidosAtencaoCount = pedidosAtencaoRes.count;
    const anunciosProblemaCount = anunciosProblemaRes.count;

    return NextResponse.json({
      ok: true,
      cadastro_pendente,
      cadastro_dados_pendente,
      plano_pendente,
      plano_precos_mensalidade,
      seller: {
        id: seller.id,
        org_id: seller.org_id,
        nome: seller.nome,
        documento: seller.documento ? String(seller.documento).replace(/\d(?=\d{4})/g, "*") : null,
        plano: seller.plano,
        plano_ciclo: (seller as { plano_ciclo?: string | null }).plano_ciclo ?? "mensal",
        plano_ciclo_carencia_fim: (seller as { plano_ciclo_carencia_fim?: string | null }).plano_ciclo_carencia_fim ?? null,
        plano_ciclo_valor_travado: (seller as { plano_ciclo_valor_travado?: number | null }).plano_ciclo_valor_travado ?? null,
        plano_ciclo_compromisso_fim: (seller as { plano_ciclo_compromisso_fim?: string | null }).plano_ciclo_compromisso_fim ?? null,
        mensalidade_valor_travado: (seller as { mensalidade_valor_travado?: number | null }).mensalidade_valor_travado ?? null,
        gestores_ia_addon_ativo: seller.gestores_ia_addon_ativo === true,
        cd_fornecedor_extra_count,
        cd_fornecedor_extra_valor_mensal,
        cd_fornecedor_extra_cortesia_count,
        status: seller.status,
        saldo_atual: Number(seller.saldo_atual ?? 0),
        saldo_bloqueado: Number(seller.saldo_bloqueado ?? 0),
        saldo_bloqueado_devolucao: Number(seller.saldo_bloqueado_devolucao ?? 0),
        saldo_disponivel: saldoDisponivel,
        data_entrada: seller.data_entrada,
        email: seller.email,
        telefone: seller.telefone,
        fornecedor_id,
        fornecedor_nome,
        trial_valido_ate: (seller as { trial_valido_ate?: string | null }).trial_valido_ate ?? null,
        trial_ativo: isPortalTrialAtivo((seller as { trial_valido_ate?: string | null }).trial_valido_ate),
        logo_url,
      },
      kpis: {
        pedidos_mes: pedidosMesCount,
        total_mes: totalMes,
        pedidos_atencao: pedidosAtencaoCount ?? 0,
        anuncios_problema: anunciosProblemaCount ?? 0,
      },
      saldo_alerta: saldo_alerta,
      vinculo_fornecedor: vinculo_fornecedor,
      analytics_30d,
      extrato: extratoEnriquecido,
      depositos: depositos ?? [],
      credito_resumo,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
