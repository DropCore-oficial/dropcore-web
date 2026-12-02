/**
 * GET /api/org/cd/devolucoes?orgId=...&fornecedorId=...
 * Devoluções (financial_ledger EM_DEVOLUCAO) aguardando confirmação de um fornecedor do CD —
 * a peça devolvida chega fisicamente no CD da DropCore, não na casa do fornecedor, então quem
 * confirma/contesta é a equipe do CD. Mesma leitura de /api/fornecedor/devolucoes, só muda a
 * origem da autenticação (ver requireCdFornecedorContext).
 */
import { NextResponse } from "next/server";
import { OrgAuthError, orgErrorHttpStatus, requireCdFornecedorContext } from "@/lib/apiOrgAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PRAZO_HORAS = 72;

type LedgerRow = {
  id: string;
  valor_fornecedor: number;
  data_evento: string;
  em_devolucao_desde: string | null;
  em_devolucao_entrega_confirmada_ml_em: string | null;
  fornecedor_contestou_em: string | null;
  fornecedor_contestacao_texto: string | null;
};

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const orgId = (searchParams.get("orgId") || "").trim();
    const fornecedorId = (searchParams.get("fornecedorId") || "").trim();
    if (!orgId || !fornecedorId) {
      return NextResponse.json({ error: "orgId e fornecedorId são obrigatórios." }, { status: 400 });
    }
    const ctx = await requireCdFornecedorContext(req, orgId, fornecedorId, "cd.devolucao.ver");

    const [ledgerDireto, deteccoes] = await Promise.all([
      supabaseAdmin
        .from("financial_ledger")
        .select("id, valor_fornecedor, data_evento, em_devolucao_desde, em_devolucao_entrega_confirmada_ml_em, fornecedor_contestou_em, fornecedor_contestacao_texto")
        .eq("fornecedor_id", ctx.fornecedor_id)
        .eq("status", "EM_DEVOLUCAO")
        .limit(100),
      supabaseAdmin
        .from("seller_ml_devolucoes_detectadas")
        .select("ledger_id")
        .eq("fornecedor_id", ctx.fornecedor_id)
        .not("ledger_id", "is", null),
    ]);

    if (ledgerDireto.error) {
      return NextResponse.json({ error: ledgerDireto.error.message }, { status: 500 });
    }

    const ledgerIdsViaDeteccao = [...new Set((deteccoes.data ?? []).map((d) => d.ledger_id as string))];
    const idsJaTemos = new Set((ledgerDireto.data ?? []).map((r) => r.id));
    const idsFaltando = ledgerIdsViaDeteccao.filter((id) => !idsJaTemos.has(id));

    const { data: ledgerViaDeteccao } = idsFaltando.length
      ? await supabaseAdmin
          .from("financial_ledger")
          .select("id, valor_fornecedor, data_evento, em_devolucao_desde, em_devolucao_entrega_confirmada_ml_em, fornecedor_contestou_em, fornecedor_contestacao_texto")
          .in("id", idsFaltando)
          .eq("status", "EM_DEVOLUCAO")
      : { data: [] as LedgerRow[] };

    const rows = [...(ledgerDireto.data ?? []), ...(ledgerViaDeteccao ?? [])].sort((a, b) =>
      (a.em_devolucao_desde ?? "").localeCompare(b.em_devolucao_desde ?? "")
    );

    const devolucoes = (rows as LedgerRow[]).map((r) => {
      const entregaConfirmadaEm = r.em_devolucao_entrega_confirmada_ml_em;
      const prazoFinal = entregaConfirmadaEm
        ? new Date(new Date(entregaConfirmadaEm).getTime() + PRAZO_HORAS * 60 * 60 * 1000).toISOString()
        : null;
      return {
        id: r.id,
        valor_fornecedor: Number(r.valor_fornecedor),
        data_evento: r.data_evento,
        entrega_confirmada_em: entregaConfirmadaEm,
        prazo_final: prazoFinal,
        contestado: Boolean(r.fornecedor_contestou_em),
        fornecedor_contestacao_texto: r.fornecedor_contestacao_texto,
      };
    });

    return NextResponse.json({ ok: true, devolucoes });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
