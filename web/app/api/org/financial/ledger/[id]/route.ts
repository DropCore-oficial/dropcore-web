/**
 * PATCH /api/org/financial/ledger/[id]
 * Atualiza status do registro no ledger (devolução em duas etapas).
 * Body: { status: "ENTREGUE" | "AGUARDANDO_REPASSE" | "EM_DEVOLUCAO" | "DEVOLVIDO" }.
 * - ENTREGUE / AGUARDANDO_REPASSE: só quando está BLOQUEADO.
 * - EM_DEVOLUCAO: quando está BLOQUEADO, ENTREGUE ou AGUARDANDO_REPASSE.
 * - DEVOLVIDO: só quando está EM_DEVOLUCAO — cria registro tipo DEVOLUCAO para devolver saldo ao seller.
 * Apenas admin/owner.
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireMePermission, OrgAuthError, orgErrorHttpStatus } from "@/lib/apiOrgAuth";
import { logAdminAction } from "@/lib/adminAuditLog";
import { notifyFornecedorDevolucao } from "@/lib/notifyFornecedorDevolucao";
import { notifySellerPedidoAtencao } from "@/lib/notifySellerPedidoAtencao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_NEXT = new Set(["ENTREGUE", "AGUARDANDO_REPASSE", "EM_DEVOLUCAO", "DEVOLVIDO"]);
const PODE_IR_PARA_EM_DEVOLUCAO = new Set(["BLOQUEADO", "ENTREGUE", "AGUARDANDO_REPASSE"]);

function formatMoney(n: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(n);
}

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = await req.json();
    const status = body?.status != null ? String(body.status).trim().toUpperCase() : null;

    if (!status || !ALLOWED_NEXT.has(status)) {
      return NextResponse.json(
        { error: "status deve ser ENTREGUE, AGUARDANDO_REPASSE, EM_DEVOLUCAO ou DEVOLVIDO." },
        { status: 400 }
      );
    }
    // Permissão varia por transição — DEVOLVIDO libera saldo pro seller (mais sensível) e
    // EM_DEVOLUCAO trava o ledger, enquanto ENTREGUE/AGUARDANDO_REPASSE é só confirmação de
    // entrega — não dá pra gatear o endpoint inteiro com uma permissão só.
    const permission =
      status === "EM_DEVOLUCAO" ? "disputas.registrar_devolucao" : status === "DEVOLVIDO" ? "disputas.confirmar_devolucao" : "pedidos.confirmar_entrega";
    const { user_id, org_id } = await requireMePermission(req, permission);

    const { data: row, error: fetchErr } = await supabaseAdmin
      .from("financial_ledger")
      .select("id, org_id, status, tipo, seller_id, fornecedor_id, pedido_id, valor_fornecedor, valor_dropcore, valor_total, ciclo_repasse")
      .eq("id", id)
      .eq("org_id", org_id)
      .single();

    if (fetchErr || !row) {
      return NextResponse.json({ error: "Registro não encontrado." }, { status: 404 });
    }

    const current = String(row.status);
    if (row.tipo !== "BLOQUEIO" && row.tipo !== "VENDA") {
      return NextResponse.json({ error: "Tipo de registro não permite esta transição." }, { status: 400 });
    }

    if (status === "EM_DEVOLUCAO") {
      if (!PODE_IR_PARA_EM_DEVOLUCAO.has(current)) {
        return NextResponse.json(
          { error: "Só é possível marcar como EM_DEVOLUCAO quando o registro está BLOQUEADO, ENTREGUE ou AGUARDANDO_REPASSE." },
          { status: 400 }
        );
      }
    } else if (status === "DEVOLVIDO") {
      if (current !== "EM_DEVOLUCAO") {
        return NextResponse.json(
          { error: "Só é possível marcar como DEVOLVIDO após o fornecedor conferir o recebimento (registro deve estar EM_DEVOLUCAO)." },
          { status: 400 }
        );
      }
    } else {
      if (current !== "BLOQUEADO") {
        return NextResponse.json(
          { error: "Só é possível definir ENTREGUE/AGUARDANDO_REPASSE quando o registro está BLOQUEADO." },
          { status: 400 }
        );
      }
    }

    // Atualiza o status do ledger original — claim atômico (.eq("status", current)) pra duas
    // chamadas concorrentes (duplo clique) não passarem as duas e, no caso de DEVOLVIDO,
    // criarem dois lançamentos de devolução duplicando o crédito ao seller.
    const { data: claimedRows, error: updateErr } = await supabaseAdmin
      .from("financial_ledger")
      .update(status === "EM_DEVOLUCAO" ? { status, em_devolucao_desde: new Date().toISOString() } : { status })
      .eq("id", id)
      .eq("org_id", org_id)
      .eq("status", current)
      .select("id");

    if (updateErr) {
      return NextResponse.json({ error: updateErr.message }, { status: 500 });
    }
    if (!claimedRows?.length) {
      return NextResponse.json(
        { error: "O status já foi alterado por outra operação. Recarregue e confira o estado atual." },
        { status: 409 }
      );
    }

    if (status === "EM_DEVOLUCAO" && row.fornecedor_id) {
      // Best-effort — não bloqueia a resposta se a notificação falhar.
      notifyFornecedorDevolucao({ org_id, fornecedor_id: row.fornecedor_id, ledger_id: id }).catch((e) =>
        console.error("[ledger PATCH] erro ao notificar fornecedor da devolução:", e)
      );
    }

    // Admin confirmando "Fornecedor conferiu" no lugar do fluxo de autoatendimento do
    // fornecedor — mesmo desfecho financeiro, então precisa do mesmo aviso pro seller.
    // Achado real 2026-11-14: só o caminho onde o PRÓPRIO fornecedor confirma notificava
    // o seller; esse (admin decidindo pelo ledger) não notificava ninguém.
    if (status === "DEVOLVIDO" && row.seller_id) {
      notifySellerPedidoAtencao({
        org_id,
        seller_id: row.seller_id,
        pedido_id: row.pedido_id,
        tipo: "devolucao_confirmada_fornecedor_seller",
        motivo: `O fornecedor confirmou o recebimento da devolução — ${formatMoney(Number(row.valor_total))} voltaram pro seu saldo disponível.`,
      }).catch((e) => console.error("[ledger PATCH] erro ao notificar seller da devolução confirmada:", e));
    }

    // Ao confirmar DEVOLVIDO: cria lançamento DEVOLUCAO para devolver o valor ao saldo do seller
    let devolucao_ledger_id: string | null = null;
    if (status === "DEVOLVIDO") {
      const { data: devRow, error: devErr } = await supabaseAdmin
        .from("financial_ledger")
        .insert({
          org_id,
          seller_id: row.seller_id,
          fornecedor_id: row.fornecedor_id ?? null,
          pedido_id: row.pedido_id ?? null,
          tipo: "DEVOLUCAO",
          valor_fornecedor: Number(row.valor_fornecedor),
          valor_dropcore: Number(row.valor_dropcore),
          valor_total: Number(row.valor_total),
          status: "DEVOLVIDO",
          ciclo_repasse: row.ciclo_repasse ?? null,
          referencia: `devolucao do ledger ${id}`,
        })
        .select("id")
        .single();

      if (devErr) {
        // Desfaz o status já gravado acima — achado real 2026-10-12 (mesmo padrão corrigido
        // ontem em devolucao-pos-repasse/route.ts): sem isso, o ledger ficava DEVOLVIDO mesmo
        // o crédito ao seller nunca tendo sido criado, exigindo correção manual no banco.
        await supabaseAdmin
          .from("financial_ledger")
          .update({ status: current })
          .eq("id", id)
          .eq("org_id", org_id)
          .eq("status", status);
        return NextResponse.json(
          { error: "Erro ao criar o lançamento de devolução — nada foi alterado. Tente de novo." },
          { status: 500 }
        );
      }
      devolucao_ledger_id = devRow?.id ?? null;
    }

    await logAdminAction({
      req,
      orgId: org_id,
      actorUserId: user_id,
      action: "ledger.mudar_status",
      targetTable: "financial_ledger",
      targetId: id,
      detalhes: { status_anterior: current, status_novo: status, devolucao_ledger_id },
    });

    const mensagem =
      status === "EM_DEVOLUCAO"
        ? "Devolução registrada. Valor permanece bloqueado até o fornecedor conferir o recebimento."
        : status === "DEVOLVIDO"
          ? "Fornecedor confirmou recebimento. Valor devolvido ao saldo disponível do seller."
          : undefined;

    return NextResponse.json({
      ok: true,
      status,
      ...(devolucao_ledger_id && { devolucao_ledger_id }),
      ...(mensagem && { mensagem }),
    });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
