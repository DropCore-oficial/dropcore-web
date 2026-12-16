/**
 * Detecção de devolução real no Mercado Livre — código determinístico, sem IA/gestor
 * nenhum envolvido. Roda pra TODO seller com integração direta ML ativa
 * (`seller_mercadolivre_integrations`), independente de add-on de Gestores de IA, saldo ou
 * teto de gasto — devolução é risco financeiro, não feature paga.
 *
 * Achado real 2026-10-29: o seller Vinz Collection teve devolução no ML que não apareceu em
 * nenhuma tabela do DropCore porque o único código que lia "claims" do ML era da Amanda
 * (gestor de reputação), que descarta de propósito reclamação sem foto — e "sem foto" é
 * justamente o caso mais comum de devolução real ("cliente mudou de ideia"). Essa rotina é
 * separada e não depende daquele pipeline.
 *
 * Critério de classificação (pode precisar calibração depois de ver volume real em produção
 * — não há staging hoje pra validar antes): `rules_engine_triage` contém "repentant"
 * (arrependimento, classificação do próprio ML) OU zero evidências anexadas. Reclamação com
 * evidência e que não é "repentant" fica fora daqui — é domínio de disputa fornecedor×seller,
 * não devolução.
 *
 * Fase 2 (2026-10-30): trava o dinheiro automaticamente (sem clique do admin) quando o
 * pedido resolvido tem `ledger_id` — e destrava sozinho se a reclamação do ML fechar sem
 * virar devolução de verdade e ninguém (fornecedor) tiver mexido ainda. Usa o `fornecedorId`
 * resolvido via catálogo (não o `financial_ledger.fornecedor_id`, que pode estar errado —
 * achado real: Galileus conectado ao Consenso mas vende produto Djulios).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import {
  getValidMercadoLivreAccessToken,
  mlBuscarReclamacoesAbertas,
  mlBuscarReclamacoesRecentes,
  mlBuscarMotivoReclamacao,
  mlBuscarEvidenciasReclamacao,
  mlReclamacaoAindaAberta,
  mlDevolucaoEntregueFisicamente,
  mlBuscarOrderDetalheBruto,
  mlBuscarShipmentDetalheBruto,
  mlBuscarClaimDetalhe,
  mlBuscarReclamacaoDetalheBruto,
  type MercadoLivreAuthContext,
  type MercadoLivreReclamacao,
} from "@/lib/mercadoLivreApiClient";
import { resolverPedidoEFornecedorPorReclamacao } from "@/lib/mercadoLivreClaimResolucao";
import { registrarDevolucaoPosRepasse } from "@/lib/devolucaoPosRepasse";
import { notifySellerPedidoAtencao } from "@/lib/notifySellerPedidoAtencao";
import { notifyAdminsDevolucaoMl } from "@/lib/notifyAdminsDevolucaoMl";
import { notifyFornecedorDevolucao } from "@/lib/notifyFornecedorDevolucao";
import { notifyFornecedorEntregaDevolucaoConfirmada } from "@/lib/notifyFornecedorEntregaDevolucaoConfirmada";

type Criterio = "repentant" | "sem_evidencia";

/** Claims com `type === "cancel_purchase"` são cancelamento/pacote-não-entregue (problema de
 * transporte — o comprador nunca recebeu o produto) — não existe peça física nenhuma
 * voltando pro fornecedor, então NUNCA é devolução de verdade, não importa evidência ou
 * classificação do ML. Achado real 2026-11-10: sem esse filtro, qualquer cancelamento sem
 * foto virava "possível devolução" (falso positivo, notificava seller/admin à toa, nunca
 * resolvia ledger_id porque não tem pedido físico pra casar). */
const TYPES_NUNCA_DEVOLUCAO = new Set(["cancel_purchase"]);

/** `reason_id` começando com "PNR" é sempre problema de ENTREGA (transportadora não
 * conseguiu entregar, endereço errado, etc.) — mesma família de "cancel_purchase", nunca
 * produto-com-defeito/arrependimento. Validado em 13 claims reais 2026-11-10: as 10
 * `cancel_purchase` E as 2 `mediations` sem resolução eram todas PNR; a única devolução de
 * verdade do lote era `PDD9939`. Devolução de produto usa prefixo `PDD`. */
function reasonIdNuncaDevolucao(reasonId: string): boolean {
  return reasonId.startsWith("PNR");
}

/** Pedido do Sr Stark 2026-11-10: só vale a pena chamar de "devolução" se o cliente
 * realmente RECEBEU o produto antes — senão não tem peça nenhuma física pra voltar, é só
 * confirmar com o shipment de verdade em vez de confiar só em type/reasonId. Se não der pra
 * confirmar (shipment não encontrado, API falhou), devolve `false` de propósito — mais vale
 * não registrar ainda (a varredura periódica tenta de novo depois) do que registrar uma
 * devolução errada sem entrega confirmada. */
async function clienteRecebeuProduto(reclamacao: MercadoLivreReclamacao, ctx: MercadoLivreAuthContext): Promise<boolean> {
  try {
    let shipmentId: string | null = null;
    if (reclamacao.resource === "shipment") {
      shipmentId = reclamacao.resourceId;
    } else if (reclamacao.resource === "order") {
      const order = await mlBuscarOrderDetalheBruto(reclamacao.resourceId, ctx);
      const shippingId = (order as { shipping?: { id?: number | string } } | null)?.shipping?.id;
      if (shippingId != null) shipmentId = String(shippingId);
    }
    if (!shipmentId) return false;

    const shipment = await mlBuscarShipmentDetalheBruto(shipmentId, ctx);
    const status = (shipment as { status?: string } | null)?.status;
    const dateDelivered = (shipment as { status_history?: { date_delivered?: string | null } } | null)?.status_history
      ?.date_delivered;
    return status === "delivered" || Boolean(dateDelivered);
  } catch {
    return false;
  }
}

async function classificarReclamacao(
  reclamacao: MercadoLivreReclamacao,
  ctx: { accessToken: string; mlUserId: string }
): Promise<{ criterio: Criterio; rulesEngineTriage: string[] } | null> {
  if (TYPES_NUNCA_DEVOLUCAO.has(reclamacao.type)) return null;
  if (reasonIdNuncaDevolucao(reclamacao.reasonId)) return null;
  if (!(await clienteRecebeuProduto(reclamacao, ctx))) return null;

  const [motivo, evidencias] = await Promise.all([
    mlBuscarMotivoReclamacao(reclamacao.reasonId, ctx).catch(() => null),
    mlBuscarEvidenciasReclamacao(reclamacao.id, ctx).catch(() => []),
  ]);
  const rulesEngineTriage = motivo?.rulesEngineTriage ?? [];
  if (rulesEngineTriage.includes("repentant")) return { criterio: "repentant", rulesEngineTriage };
  if (evidencias.length === 0) return { criterio: "sem_evidencia", rulesEngineTriage };
  return null;
}

/** Corpo por-reclamação compartilhado entre o caminho de webhook (`detectarDevolucaoMl`,
 * só claims `opened`) e a varredura diária de segurança (`varrerDevolucoesMlTodosSellers`,
 * qualquer status) — classifica, registra, trava dinheiro e notifica. Chamador já garantiu
 * que `reclamacao.id` não está em `seller_ml_devolucoes_detectadas` ainda. */
async function processarReclamacaoDevolucao(
  reclamacao: MercadoLivreReclamacao,
  ctx: MercadoLivreAuthContext,
  sellerId: string,
  orgId: string,
  sellerNome: string | null
): Promise<boolean> {
  const classificacao = await classificarReclamacao(reclamacao, ctx);
  if (!classificacao) return false;

  const { pedido, fornecedorId } = await resolverPedidoEFornecedorPorReclamacao(sellerId, reclamacao, ctx);

  // Pedido com item de mais de 1 fornecedor do CD gera 1 financial_ledger por fornecedor
  // (ver blockSale.ts) — pedidos.ledger_id guarda só o primeiro/representativo, então não dá
  // pra confiar nele aqui: resolve a linha que pertence de fato ao fornecedorId já apurado
  // (via SKU, não via pedidos.fornecedor_id). Cai no representativo só se não achar nenhuma
  // linha específica desse fornecedor (legado, ou fornecedorId não resolvido).
  let ledgerIdDoFornecedor: string | null = pedido?.ledger_id ?? null;
  if (pedido?.id && fornecedorId) {
    const { data: ledgerMatch } = await supabaseAdmin
      .from("financial_ledger")
      .select("id")
      .eq("pedido_id", pedido.id)
      .eq("fornecedor_id", fornecedorId)
      .in("tipo", ["BLOQUEIO", "VENDA"])
      .order("data_evento", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (ledgerMatch?.id) ledgerIdDoFornecedor = ledgerMatch.id;
  }

  const { data: registro } = await supabaseAdmin
    .rpc("fn_ml_devolucao_detectada_registrar", {
      p_org_id: orgId,
      p_seller_id: sellerId,
      p_ml_claim_id: String(reclamacao.id),
      p_ml_resource: reclamacao.resource,
      p_ml_resource_id: reclamacao.resourceId,
      p_ml_reason_id: reclamacao.reasonId,
      p_ml_rules_engine_triage: classificacao.rulesEngineTriage,
      p_criterio: classificacao.criterio,
      p_pedido_id: pedido?.id ?? null,
      p_ledger_id: ledgerIdDoFornecedor,
      p_fornecedor_id: fornecedorId,
    })
    .single();

  const linha = registro as { ja_existia: boolean; devolucao_id: string } | null;
  if (!linha || linha.ja_existia) return false;

  // Trava automática — só existe dinheiro pra travar quando o pedido tem ledger_id (nem
  // todo pedido resolvido tem: ex. "produto fora do catálogo" nunca gerou saldo).
  let devolucaoPosRepasseRegistrada = false;
  if (ledgerIdDoFornecedor) {
    const { data: travaResultado } = await supabaseAdmin
      .rpc("fn_devolucao_auto_travar", { p_ledger_id: ledgerIdDoFornecedor })
      .single();
    const travou = (travaResultado as { ok: boolean } | null)?.ok ?? false;

    if (travou && !fornecedorId && pedido?.id) {
      // Travou o dinheiro, mas não dá pra saber de qual fornecedor é o produto (SKU não
      // mapeado em lugar nenhum) — mesmo padrão visual de "produto fora do catálogo":
      // mostra o problema no card do pedido em vez de silenciosamente escolher errado.
      await supabaseAdmin
        .from("pedidos")
        .update({
          status: "devolucao_sem_fornecedor",
          motivo_bloqueio:
            "Devolução detectada, mas não foi possível confirmar automaticamente qual fornecedor fabricou/despachou esse item. Peça pro admin resolver.",
        })
        .eq("id", pedido.id);
    }

    // `fn_devolucao_auto_travar` recusa travar um ledger que já está `PAGO` (não tem mais o
    // que bloquear, o repasse já saiu) — achado real 2026-11-11: sem esse fallback, a
    // devolução ficava só notificada (com um aviso de "48h pra confirmar" sem sentido, já que
    // nada estava travado), sem nenhum rastro financeiro. Mesmo efeito da ação manual que o
    // admin já tinha em /admin/pedidos: vira débito a descontar do próximo repasse.
    if (!travou && fornecedorId) {
      const { data: ledgerAtual } = await supabaseAdmin
        .from("financial_ledger")
        .select("status")
        .eq("id", ledgerIdDoFornecedor)
        .maybeSingle();
      if (ledgerAtual?.status === "PAGO") {
        const resultado = await registrarDevolucaoPosRepasse(orgId, ledgerIdDoFornecedor);
        if (resultado.ok) {
          devolucaoPosRepasseRegistrada = true;
        } else {
          console.error(
            `[mlDevolucaoDeteccao] falha ao registrar devolução pós-repasse (ledger ${ledgerIdDoFornecedor}):`,
            resultado.error
          );
        }
      }
    }
  }

  await Promise.all([
    notifySellerPedidoAtencao({
      org_id: orgId,
      seller_id: sellerId,
      pedido_id: pedido?.id ?? null,
      tipo: "devolucao_ml_provavel_seller",
      motivo:
        classificacao.criterio === "repentant"
          ? "O Mercado Livre classificou uma reclamação sua como arrependimento de compra (possível devolução)."
          : "Identificamos uma reclamação sem foto/evidência no Mercado Livre — padrão comum de devolução.",
    }),
    notifyAdminsDevolucaoMl({
      org_id: orgId,
      seller_id: sellerId,
      seller_nome: sellerNome,
      pedido_id: pedido?.id ?? null,
      ml_claim_id: String(reclamacao.id),
      criterio: classificacao.criterio,
    }),
    // Se já virou débito pós-repasse, `registrarDevolucaoPosRepasse` já notificou o fornecedor
    // com a mensagem certa (desconto no próximo ciclo) — mandar também o aviso genérico de
    // "48h pra confirmar" aqui seria contraditório, já que não existe nada travado pra
    // confirmar nesse caso.
    fornecedorId && ledgerIdDoFornecedor && !devolucaoPosRepasseRegistrada
      ? notifyFornecedorDevolucao({ org_id: orgId, fornecedor_id: fornecedorId, ledger_id: ledgerIdDoFornecedor })
      : Promise.resolve(),
  ]);

  await supabaseAdmin.rpc("fn_ml_devolucao_detectada_marcar_notificado", { p_id: linha.devolucao_id });
  return true;
}

export async function detectarDevolucaoMl(sellerId: string, orgId: string, sellerNome: string | null): Promise<void> {
  const ctx = await getValidMercadoLivreAccessToken(sellerId);
  if (!ctx) return;

  const reclamacoes = await mlBuscarReclamacoesAbertas(ctx);
  if (reclamacoes.length === 0) return;

  const claimIds = reclamacoes.map((r) => String(r.id));
  const { data: existentes } = await supabaseAdmin.rpc("fn_ml_devolucao_detectada_claim_ids_existentes", {
    p_ml_claim_ids: claimIds,
  });
  const jaConhecidos = new Set((existentes ?? []) as string[]);

  for (const r of reclamacoes) {
    if (jaConhecidos.has(String(r.id))) continue;
    await processarReclamacaoDevolucao(r, ctx, sellerId, orgId, sellerNome);
  }
}

/** Janela de dias pra trás que a varredura diária considera — `mlBuscarReclamacoesRecentes`
 * não filtra por data na API, então o corte é feito aqui comparando `dateCreated`. 20 dias
 * cobre qualquer intervalo realista entre a reclamação abrir/fechar no ML e alguém notar
 * manualmente, sem reprocessar o histórico inteiro (claims de meses atrás) toda vez. */
const JANELA_VARREDURA_DIAS = 20;

/** Varredura diária de segurança — achado real 2026-11-10: tanto o webhook quanto
 * `detectarDevolucaoMl` só enxergam claims com `status=opened`; uma devolução que o ML já
 * FECHOU com decisão a favor do comprador (`resolution.reason: "item_returned"`) mas ainda
 * tem ação obrigatória pendente pro vendedor (ex.: `return_review_ok`, com prazo real)
 * passa batido pros dois — e o webhook pode simplesmente nunca chegar (confirmado: 9
 * devoluções reais em 2 sellers, nenhuma notificada, 3 já tinham sido pagas pro fornecedor
 * antes de alguém notar). Essa rotina roda 1x/dia pra TODO seller com integração ML ativa,
 * sem depender de webhook nenhum, usando `mlBuscarReclamacoesRecentes` (sem filtro de
 * status) + o mesmo pipeline de classificação/trava/notificação do webhook
 * (`processarReclamacaoDevolucao`). Não é tempo real — é a rede de segurança pro caso o
 * tempo real falhar, que é exatamente o que falhou aqui. */
export async function varrerDevolucoesMlTodosSellers(): Promise<{
  sellersVarridos: number;
  reclamacoesNovas: number;
  erros: number;
}> {
  const { data: integracoes, error: integErr } = await supabaseAdmin
    .from("seller_mercadolivre_integrations")
    .select("seller_id")
    .not("ml_user_id", "is", null);
  if (integErr || !integracoes) {
    console.error("[varredura-devolucao-ml] erro ao listar integrações:", integErr?.message);
    return { sellersVarridos: 0, reclamacoesNovas: 0, erros: 1 };
  }

  const sellerIds = [...new Set(integracoes.map((i) => i.seller_id as string))];
  const { data: sellersRows } = await supabaseAdmin.from("sellers").select("id, org_id, nome").in("id", sellerIds);
  const sellerInfo = new Map((sellersRows ?? []).map((s) => [s.id as string, { orgId: s.org_id as string, nome: s.nome as string | null }]));

  const corteDesde = Date.now() - JANELA_VARREDURA_DIAS * 24 * 60 * 60 * 1000;

  let sellersVarridos = 0;
  let reclamacoesNovas = 0;
  let erros = 0;

  for (const sellerId of sellerIds) {
    const info = sellerInfo.get(sellerId);
    if (!info) continue;

    try {
      const ctx = await getValidMercadoLivreAccessToken(sellerId);
      if (!ctx) continue;
      sellersVarridos++;

      const reclamacoes = (await mlBuscarReclamacoesRecentes(ctx)).filter(
        (r) => new Date(r.dateCreated).getTime() >= corteDesde
      );
      if (reclamacoes.length === 0) continue;

      const claimIds = reclamacoes.map((r) => String(r.id));
      const { data: existentes } = await supabaseAdmin.rpc("fn_ml_devolucao_detectada_claim_ids_existentes", {
        p_ml_claim_ids: claimIds,
      });
      const jaConhecidos = new Set((existentes ?? []) as string[]);

      for (const r of reclamacoes) {
        if (jaConhecidos.has(String(r.id))) continue;
        try {
          const registrou = await processarReclamacaoDevolucao(r, ctx, sellerId, info.orgId, info.nome);
          if (registrou) reclamacoesNovas++;
        } catch (e) {
          erros++;
          console.error(`[varredura-devolucao-ml] erro ao processar claim ${r.id} do seller ${sellerId}:`, e);
        }
      }
    } catch (e) {
      erros++;
      console.error(`[varredura-devolucao-ml] erro no seller ${sellerId}:`, e);
    }
  }

  return { sellersVarridos, reclamacoesNovas, erros };
}

/** Janela pra trás (por `pedidos.atualizado_em`) que essa varredura considera ao listar
 * pedidos "entregue" pra checar — mesma lógica de `JANELA_VARREDURA_DIAS`, só que mais larga
 * porque aqui não há webhook nenhum alimentando isso, é 100% dependente dessa varredura. */
const JANELA_VARREDURA_PEDIDOS_DIAS = 45;

/** Ponto cego real da varredura por claim (`varrerDevolucoesMlTodosSellers`): devolução simples
 * ("direito de arrependimento", sem disputa formal) pode nunca aparecer em
 * `/post-purchase/v1/claims/search` — nem com `status=opened`, nem sem filtro de status (achado
 * ao vivo 2026-11-11, seller Vinz Collection: 3 claims reais e fechadas, zero retornadas pela
 * busca com limit=200). O sinal que NUNCA falha é o próprio `status` do pedido, direto em
 * `GET /orders/{id}`: vira `"cancelled"` com `cancel_detail.group === "mediations"` e sempre
 * lista o(s) id(s) da claim em `mediations[]`. Essa varredura parte dos NOSSOS pedidos
 * "entregue" (não de uma lista de claim do ML) — pra cada um, confere o status real; se achar
 * mediation ainda não conhecida, busca a claim individual por id (`mlBuscarClaimDetalhe`, que
 * funciona mesmo pra claim sumida da busca) e processa pelo MESMO pipeline de sempre
 * (classificação, trava de ledger, notificação) — zero duplicação de lógica. */
export async function varrerPedidosEntreguesPorMediacao(): Promise<{
  pedidosVerificados: number;
  reclamacoesNovas: number;
  erros: number;
}> {
  const corteDesde = new Date(Date.now() - JANELA_VARREDURA_PEDIDOS_DIAS * 24 * 60 * 60 * 1000).toISOString();

  const { data: pedidos, error } = await supabaseAdmin
    .from("pedidos")
    .select("id, marketplace_numero, seller_id")
    .eq("status", "entregue")
    .not("marketplace_numero", "is", null)
    .gte("atualizado_em", corteDesde);
  if (error || !pedidos) {
    console.error("[varredura-pedidos-mediacao] erro ao listar pedidos:", error?.message);
    return { pedidosVerificados: 0, reclamacoesNovas: 0, erros: 1 };
  }
  if (pedidos.length === 0) return { pedidosVerificados: 0, reclamacoesNovas: 0, erros: 0 };

  const sellerIds = [...new Set(pedidos.map((p) => p.seller_id as string))];
  const { data: sellersRows } = await supabaseAdmin.from("sellers").select("id, org_id, nome").in("id", sellerIds);
  const sellerInfo = new Map(
    (sellersRows ?? []).map((s) => [s.id as string, { orgId: s.org_id as string, nome: s.nome as string | null }])
  );

  const ctxCache = new Map<string, MercadoLivreAuthContext | null>();
  let pedidosVerificados = 0;
  let reclamacoesNovas = 0;
  let erros = 0;

  for (const pedido of pedidos) {
    const sellerId = pedido.seller_id as string;
    const info = sellerInfo.get(sellerId);
    if (!info) continue;

    try {
      let ctx = ctxCache.get(sellerId);
      if (ctx === undefined) {
        ctx = await getValidMercadoLivreAccessToken(sellerId);
        ctxCache.set(sellerId, ctx);
      }
      if (!ctx) continue;

      pedidosVerificados++;
      const order = await mlBuscarOrderDetalheBruto(String(pedido.marketplace_numero), ctx);
      const orderInfo = order as
        | { status?: string; cancel_detail?: { group?: string }; mediations?: Array<{ id: number }> }
        | null;
      if (orderInfo?.status !== "cancelled" || orderInfo.cancel_detail?.group !== "mediations") continue;

      const mediationIds = (orderInfo.mediations ?? []).map((m) => String(m.id));
      if (mediationIds.length === 0) continue;

      const { data: existentes } = await supabaseAdmin.rpc("fn_ml_devolucao_detectada_claim_ids_existentes", {
        p_ml_claim_ids: mediationIds,
      });
      const jaConhecidos = new Set((existentes ?? []) as string[]);

      for (const claimId of mediationIds) {
        if (jaConhecidos.has(claimId)) continue;
        try {
          const claim = await mlBuscarClaimDetalhe(claimId, ctx);
          if (!claim) continue;
          const registrou = await processarReclamacaoDevolucao(claim, ctx, sellerId, info.orgId, info.nome);
          if (registrou) reclamacoesNovas++;
        } catch (e) {
          erros++;
          console.error(`[varredura-pedidos-mediacao] erro ao processar mediation ${claimId} do pedido ${pedido.id}:`, e);
        }
      }
    } catch (e) {
      erros++;
      console.error(`[varredura-pedidos-mediacao] erro no pedido ${pedido.id}:`, e);
    }
  }

  return { pedidosVerificados, reclamacoesNovas, erros };
}

/** Entry point chamado pelo webhook do ML (tópico "claims") — resolve o seller pelo
 * `ml_user_id` e roda a detecção. Nunca propaga erro: o webhook já respondeu 200 antes
 * disso rodar (via `after()`), um erro aqui não pode derrubar nada. */
export async function detectarDevolucaoMlPorMlUserId(mlUserId: string): Promise<void> {
  try {
    const { data: integ } = await supabaseAdmin
      .from("seller_mercadolivre_integrations")
      .select("seller_id")
      .eq("ml_user_id", mlUserId)
      .maybeSingle();
    if (!integ?.seller_id) return;

    const { data: sellerRow } = await supabaseAdmin
      .from("sellers")
      .select("org_id, nome")
      .eq("id", integ.seller_id)
      .maybeSingle();
    if (!sellerRow?.org_id) return;

    await detectarDevolucaoMl(integ.seller_id, sellerRow.org_id, sellerRow.nome ?? null);
  } catch (e) {
    console.error("[webhook mercadolivre] erro ao detectar devolução:", e);
  }
}

/** Destrava sozinho devoluções travadas automaticamente cuja reclamação do ML já fechou sem
 * o fornecedor ter confirmado/contestado nada — roda junto com a detecção a cada webhook de
 * "claims" desse seller (claim pode fechar por desistência do comprador). */
export async function reavaliarDevolucoesAbertasPorMlUserId(mlUserId: string): Promise<void> {
  try {
    const { data: integ } = await supabaseAdmin
      .from("seller_mercadolivre_integrations")
      .select("seller_id")
      .eq("ml_user_id", mlUserId)
      .maybeSingle();
    if (!integ?.seller_id) return;

    const ctx = await getValidMercadoLivreAccessToken(integ.seller_id);
    if (!ctx) return;

    const { data: abertas } = await supabaseAdmin
      .from("seller_ml_devolucoes_detectadas")
      .select("id, ml_claim_id, ledger_id, financial_ledger!inner(status, fornecedor_confirmou_recebimento_em, fornecedor_contestou_em)")
      .eq("seller_id", integ.seller_id)
      .not("ledger_id", "is", null)
      // Registro compartilhado com o TikTok desde a Fase 7 (claim "tts:{return_id}") —
      // linha do TikTok nunca é consultada na API do ML (seria lixo dos dois lados).
      .not("ml_claim_id", "like", "tts:%")
      .eq("financial_ledger.status", "EM_DEVOLUCAO");

    for (const row of (abertas ?? []) as unknown as Array<{
      ledger_id: string;
      ml_claim_id: string;
      financial_ledger: { fornecedor_confirmou_recebimento_em: string | null; fornecedor_contestou_em: string | null };
    }>) {
      if (row.financial_ledger.fornecedor_confirmou_recebimento_em || row.financial_ledger.fornecedor_contestou_em) continue;

      const aindaAberta = await mlReclamacaoAindaAberta(row.ml_claim_id, ctx);
      if (aindaAberta) continue;

      await supabaseAdmin.rpc("fn_devolucao_auto_destravar", { p_ledger_id: row.ledger_id });
    }
  } catch (e) {
    console.error("[webhook mercadolivre] erro ao reavaliar devoluções abertas:", e);
  }
}

const PRAZO_CONFIRMACAO_HORAS = 72;

/** Checa, pra toda devolução travada (`EM_DEVOLUCAO`) ainda sem confirmação/contestação do
 * fornecedor, se o Mercado Livre já confirmou a entrega física da peça no endereço dele (via
 * `mlDevolucaoEntregueFisicamente`, testado ao vivo 2026-11-10). Na primeira vez que detecta
 * entrega, grava o timestamp (`fn_devolucao_marcar_entrega_confirmada_ml`) e dispara o aviso
 * com prazo real pro fornecedor — é esse timestamp que `devolucaoLiberacaoAutomatica.ts` usa
 * pra saber quando os 72h de silêncio venceram (não mais a data de entrada em devolução).
 * Roda junto com `varrerDevolucoesMlTodosSellers` (mesmo cron, mesma cadência). */
export async function verificarEntregasFisicasDevolucao(): Promise<{
  verificadas: number;
  entregasConfirmadas: number;
  erros: number;
}> {
  const { data: pendentes, error } = await supabaseAdmin
    .from("seller_ml_devolucoes_detectadas")
    .select("ml_claim_id, seller_id, org_id, ledger_id, fornecedor_id")
    .not("ledger_id", "is", null)
    // Linha do TikTok (Fase 7) tem desfecho próprio em tiktokShopDevolucaoDeteccao.ts.
    .not("ml_claim_id", "like", "tts:%");
  if (error) {
    console.error("[verificar-entregas-fisicas-devolucao] erro ao listar pendentes:", error.message);
    return { verificadas: 0, entregasConfirmadas: 0, erros: 1 };
  }
  if (!pendentes || pendentes.length === 0) return { verificadas: 0, entregasConfirmadas: 0, erros: 0 };

  const ledgerIds = [...new Set(pendentes.map((p) => p.ledger_id as string))];
  const { data: ledgers } = await supabaseAdmin
    .from("financial_ledger")
    .select("id, status, em_devolucao_entrega_confirmada_ml_em, fornecedor_confirmou_recebimento_em, fornecedor_contestou_em")
    .in("id", ledgerIds)
    .eq("status", "EM_DEVOLUCAO")
    .is("em_devolucao_entrega_confirmada_ml_em", null)
    .is("fornecedor_confirmou_recebimento_em", null)
    .is("fornecedor_contestou_em", null);

  const ledgersElegiveis = new Set((ledgers ?? []).map((l) => l.id as string));
  const alvo = pendentes.filter((p) => ledgersElegiveis.has(p.ledger_id as string));
  if (alvo.length === 0) return { verificadas: 0, entregasConfirmadas: 0, erros: 0 };

  const ctxCache = new Map<string, MercadoLivreAuthContext | null>();
  let verificadas = 0;
  let entregasConfirmadas = 0;
  let erros = 0;

  for (const row of alvo) {
    const sellerId = row.seller_id as string;
    try {
      let ctx = ctxCache.get(sellerId);
      if (ctx === undefined) {
        ctx = await getValidMercadoLivreAccessToken(sellerId);
        ctxCache.set(sellerId, ctx);
      }
      if (!ctx) continue;

      verificadas++;
      const entregue = await mlDevolucaoEntregueFisicamente(String(row.ml_claim_id), ctx);
      if (!entregue) continue;

      const { data: marcado } = await supabaseAdmin
        .rpc("fn_devolucao_marcar_entrega_confirmada_ml", { p_ledger_id: row.ledger_id })
        .single();
      const resultado = marcado as { ok: boolean; ja_confirmada: boolean } | null;
      if (!resultado?.ok || resultado.ja_confirmada) continue;

      entregasConfirmadas++;
      if (row.fornecedor_id) {
        await notifyFornecedorEntregaDevolucaoConfirmada({
          org_id: row.org_id as string,
          fornecedor_id: row.fornecedor_id as string,
          ledger_id: row.ledger_id as string,
          prazoHoras: PRAZO_CONFIRMACAO_HORAS,
        });
      }
    } catch (e) {
      erros++;
      console.error(`[verificar-entregas-fisicas-devolucao] erro na claim ${row.ml_claim_id} (seller ${sellerId}):`, e);
    }
  }

  return { verificadas, entregasConfirmadas, erros };
}

/** Passo 4 da varredura (2026-12-09): devolução travada cujo claim o ML já FECHOU sem o
 * sinal de entrega física nunca ter chegado — era o buraco que criava "zumbi" (achado
 * real: 19 linhas EM_DEVOLUCAO com claim encerrado há semanas, R$ 667,50 presos; 17
 * `item_returned` que o passo 3 nunca confirmou + 1 cobertura sem retorno + 1 prazo de
 * devolução expirado). Desfechos tratados (allowlist conservadora, qualquer outro motivo
 * de fechamento só loga e deixa travado pra análise humana):
 * - `item_returned` → carimba a confirmação de chegada AGORA (mesma RPC/notify do passo
 *   3), o fornecedor ganha as 72h normais pra contestar e a liberação automática assume.
 * - `return_expired` / `coverage_decision` → não existe (nem vai existir) retorno físico;
 *   venda mantida: `fn_devolucao_venda_mantida_liberar` devolve a linha pro fluxo do
 *   fornecedor (AGUARDANDO_REPASSE no próximo ciclo).
 * Linha contestada pelo fornecedor nunca é tocada aqui (segue o fluxo humano). */
export async function processarClaimsFechadosDevolucao(): Promise<{
  verificadas: number;
  entregasCarimbadas: number;
  vendasMantidas: number;
  desfechosDesconhecidos: number;
  erros: number;
}> {
  const { data: pendentes, error } = await supabaseAdmin
    .from("seller_ml_devolucoes_detectadas")
    .select("ml_claim_id, seller_id, org_id, ledger_id, fornecedor_id, pedido_id")
    .not("ledger_id", "is", null)
    // Linha do TikTok (Fase 7) tem desfecho próprio em tiktokShopDevolucaoDeteccao.ts.
    .not("ml_claim_id", "like", "tts:%");
  if (error) {
    console.error("[claims-fechados-devolucao] erro ao listar pendentes:", error.message);
    return { verificadas: 0, entregasCarimbadas: 0, vendasMantidas: 0, desfechosDesconhecidos: 0, erros: 1 };
  }
  if (!pendentes || pendentes.length === 0) {
    return { verificadas: 0, entregasCarimbadas: 0, vendasMantidas: 0, desfechosDesconhecidos: 0, erros: 0 };
  }

  const ledgerIds = [...new Set(pendentes.map((p) => p.ledger_id as string))];
  const { data: ledgers } = await supabaseAdmin
    .from("financial_ledger")
    .select("id")
    .in("id", ledgerIds)
    .eq("status", "EM_DEVOLUCAO")
    .is("em_devolucao_entrega_confirmada_ml_em", null)
    .is("fornecedor_contestou_em", null);
  const elegiveis = new Set((ledgers ?? []).map((l) => l.id as string));
  const alvo = pendentes.filter((p) => elegiveis.has(p.ledger_id as string));
  if (alvo.length === 0) {
    return { verificadas: 0, entregasCarimbadas: 0, vendasMantidas: 0, desfechosDesconhecidos: 0, erros: 0 };
  }

  const ctxCache = new Map<string, MercadoLivreAuthContext | null>();
  let verificadas = 0;
  let entregasCarimbadas = 0;
  let vendasMantidas = 0;
  let desfechosDesconhecidos = 0;
  let erros = 0;

  for (const row of alvo) {
    const sellerId = row.seller_id as string;
    try {
      let ctx = ctxCache.get(sellerId);
      if (ctx === undefined) {
        ctx = await getValidMercadoLivreAccessToken(sellerId);
        ctxCache.set(sellerId, ctx);
      }
      if (!ctx) continue;

      verificadas++;
      const claim = await mlBuscarReclamacaoDetalheBruto(String(row.ml_claim_id), ctx);
      if (!claim || claim.status !== "closed") continue;
      const resolution = (claim.resolution ?? null) as { reason?: string | null } | null;
      const motivo = resolution?.reason ?? null;

      if (motivo === "item_returned") {
        const { data: marcado } = await supabaseAdmin
          .rpc("fn_devolucao_marcar_entrega_confirmada_ml", { p_ledger_id: row.ledger_id })
          .single();
        const resultado = marcado as { ok: boolean; ja_confirmada: boolean } | null;
        if (!resultado?.ok || resultado.ja_confirmada) continue;
        entregasCarimbadas++;
        if (row.fornecedor_id) {
          await notifyFornecedorEntregaDevolucaoConfirmada({
            org_id: row.org_id as string,
            fornecedor_id: row.fornecedor_id as string,
            ledger_id: row.ledger_id as string,
            prazoHoras: PRAZO_CONFIRMACAO_HORAS,
          });
        }
      } else if (motivo === "return_expired" || motivo === "coverage_decision") {
        const { data: liberado } = await supabaseAdmin
          .rpc("fn_devolucao_venda_mantida_liberar", { p_ledger_id: row.ledger_id, p_motivo: motivo })
          .single();
        const resultado = liberado as { ok: boolean; motivo: string | null } | null;
        if (!resultado?.ok) continue;
        vendasMantidas++;
        if (row.pedido_id) {
          await supabaseAdmin.from("pedido_eventos").insert({
            org_id: row.org_id as string,
            pedido_id: row.pedido_id as string,
            tipo: "devolucao_encerrada_venda_mantida",
            origem: "sistema",
            descricao: `Claim ${row.ml_claim_id} fechado no ML sem retorno físico (${motivo}) — venda mantida, valor voltou pro fluxo normal do fornecedor.`,
          });
        }
      } else {
        desfechosDesconhecidos++;
        console.warn(
          `[claims-fechados-devolucao] claim ${row.ml_claim_id} fechado com motivo não mapeado "${motivo}" — linha segue travada pra análise humana.`
        );
      }
    } catch (e) {
      erros++;
      console.error(`[claims-fechados-devolucao] erro na claim ${row.ml_claim_id} (seller ${sellerId}):`, e);
    }
  }

  return { verificadas, entregasCarimbadas, vendasMantidas, desfechosDesconhecidos, erros };
}
