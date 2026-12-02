/**
 * POST /api/webhooks/mercadolivre-fornecedor — notificação em tempo real de venda do
 * FORNECEDOR na própria conta Mercado Livre, pra não depender só do cron de 5 em 5 min
 * (dropcore-fornecedor-mercadolivre-sync-estoque). Registrar no DevCenter do app
 * "DropCore Fornecedor": aba Tópicos → marcar "Orders" → colar a URL desse endpoint no
 * campo "Callback URL de notificações".
 *
 * Diferente do webhook do seller (app/api/webhooks/mercadolivre/route.ts), a sincronização
 * de ESTOQUE não precisa interpretar o `resource` da notificação — `available_quantity` do
 * anúncio já reflete a venda automaticamente no lado do ML, então qualquer notificação de
 * orders_v2 só dispara de novo o MESMO pull que o cron já faz
 * (pullFornecedorEstoqueFromMercadoLivre), só que na hora em vez de esperar até 5 min.
 *
 * Achado 2026-12-02: a MESMA notificação (mesmo tópico já registrado, mesmo app, sem mexer
 * em nada do lado do ML) agora também alimenta "Meus Pedidos" do fornecedor — tela de ajuda
 * pra ele imprimir a própria etiqueta sem sair do DropCore (ver
 * `lib/fornecedorMercadoLivrePedidoIngest.ts`). Essa parte PRECISA do `resource` pra saber
 * qual pedido buscar (sem ele, só o sync de estoque roda — o botão "Atualizar" manual da
 * tela cobre o que passar batido). Sem debounce de propósito: é código determinístico (sem
 * custo de IA como o webhook do seller), e tanto o pull de estoque quanto o upsert de
 * pedido são idempotentes — rajada de vendas gera reprocessamento redundante barato, não um
 * problema de orçamento.
 *
 * Regra do ML: responder 200 em até 500ms, senão o tópico é desativado sozinho depois de
 * falhas repetidas — por isso o pull de verdade roda em `after()` (Next 15, nativo),
 * depois da resposta já ter sido enviada.
 */
import { NextResponse, after } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { pullFornecedorEstoqueFromMercadoLivre } from "@/lib/fornecedorMercadoLivreSyncEstoque";
import { ingerirPedidoMlDoFornecedor } from "@/lib/fornecedorMercadoLivrePedidoIngest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const TOPICS_RELEVANTES = new Set(["orders_v2"]);

function extrairOrderIdDoResource(resource: string | undefined): string | null {
  const m = /\/orders\/(\d+)/.exec(resource ?? "");
  return m ? m[1] : null;
}

async function processarNotificacao(mlUserId: string, orderId: string | null): Promise<void> {
  try {
    const { data: row, error } = await supabaseAdmin.rpc(
      "fn_fornecedor_mercadolivre_integracao_por_ml_user_id",
      { p_ml_user_id: mlUserId },
    );
    if (error) return;
    const integ = (Array.isArray(row) ? row[0] : row) as { fornecedor_id: string; org_id: string } | null;
    if (!integ?.fornecedor_id || !integ.org_id) return;

    await pullFornecedorEstoqueFromMercadoLivre({ fornecedorId: integ.fornecedor_id, orgId: integ.org_id });

    if (orderId) {
      const r = await ingerirPedidoMlDoFornecedor({ fornecedorId: integ.fornecedor_id, orgId: integ.org_id, orderId });
      if (!r.ok) console.error("[webhook mercadolivre-fornecedor] falha ao ingerir pedido:", orderId, r.motivo);
    }
  } catch (e) {
    console.error("[webhook mercadolivre-fornecedor] erro ao processar notificação:", e);
  }
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as {
    topic?: string;
    resource?: string;
    user_id?: number | string;
    application_id?: number | string;
  };

  const topic = String(body.topic ?? "");
  const mlUserId = String(body.user_id ?? "").trim();
  const applicationId = String(body.application_id ?? "").trim();
  const nossoClientId = process.env.MERCADOLIVRE_FORNECEDOR_CLIENT_ID?.trim() ?? "";
  const orderId = extrairOrderIdDoResource(body.resource);

  // Sanity check barato (não é autenticação forte — o ML não assina esse payload) — só
  // evita gastar reprocessamento com notificação de app que não é o nosso, caso a URL
  // vaze/seja chamada por engano.
  const appConfere = !nossoClientId || !applicationId || applicationId === nossoClientId;

  if (appConfere && TOPICS_RELEVANTES.has(topic) && mlUserId) {
    after(() => processarNotificacao(mlUserId, orderId));
  }

  return NextResponse.json({ received: true });
}
