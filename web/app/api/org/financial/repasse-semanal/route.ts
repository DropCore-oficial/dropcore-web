/**
 * POST /api/org/financial/repasse-semanal
 * Fechamento semanal: ledger ENTREGUE/AGUARDANDO_REPASSE do ciclo → PAGO;
 * gera financial_repasse_fornecedor e financial_ciclos_repasse.
 * Desconta automaticamente valores de financial_debito_descontar (devolução pós-repasse).
 * Body: { ciclo_repasse: "YYYY-MM-DD" } (terça-feira do ciclo).
 * Apenas admin/owner.
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireMePermission, OrgAuthError, orgErrorHttpStatus } from "@/lib/apiOrgAuth";
import { cadastroMinimoCompleto } from "@/lib/fornecedorCadastro";
import { semPedidosDeTeste } from "@/lib/pedidoTesteFilter";
import { proximoCicloRepasse } from "@/lib/cicloRepasse";
import { notifyFornecedorDebitoDevolucaoDescontado } from "@/lib/notifyFornecedorDebitoDevolucao";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READY_STATUSES = ["ENTREGUE", "AGUARDANDO_REPASSE"] as const;

function toFornecedorIds(rows: Array<{ fornecedor_id: string | null }>): string[] {
  return Array.from(
    new Set(
      rows
        .map((r) => r.fornecedor_id)
        .filter((id): id is string => Boolean(id && uuidRegex.test(id)))
    )
  );
}

/** GET: preview do repasse para um ciclo (sem alterar nada). Query: ciclo_repasse=YYYY-MM-DD */
export async function GET(req: Request) {
  try {
    const { org_id } = await requireMePermission(req, "financeiro.ver_repasses");
    const { searchParams } = new URL(req.url);
    const cicloStr = searchParams.get("ciclo_repasse");
    if (!cicloStr || typeof cicloStr !== "string") {
      return NextResponse.json({ error: "ciclo_repasse (YYYY-MM-DD) é obrigatório na query." }, { status: 400 });
    }
    const ciclo_repasse = cicloStr.trim().slice(0, 10);
    const d = new Date(ciclo_repasse);
    if (Number.isNaN(d.getTime())) {
      return NextResponse.json({ error: "ciclo_repasse deve ser uma data válida." }, { status: 400 });
    }

    const [ledgerRes, ledgerAllRes] = await Promise.all([
      supabaseAdmin
        .from("financial_ledger")
        .select("id, fornecedor_id, pedido_id, valor_fornecedor, valor_dropcore, valor_total, valor_fulfillment_dropcore")
        .eq("org_id", org_id)
        .eq("ciclo_repasse", ciclo_repasse)
        .in("tipo", ["BLOQUEIO", "VENDA"])
        .in("status", [...READY_STATUSES]),
      supabaseAdmin
        .from("financial_ledger")
        .select("status, pedido_id")
        .eq("org_id", org_id)
        .eq("ciclo_repasse", ciclo_repasse)
        .in("tipo", ["BLOQUEIO", "VENDA"])
        .limit(5000),
    ]);

    const { data: ledgerRows, error: ledgerErr } = ledgerRes;
    const { data: ledgerAllRows, error: ledgerAllErr } = ledgerAllRes;

    if (ledgerErr) {
      return NextResponse.json({ error: ledgerErr.message }, { status: 500 });
    }
    if (ledgerAllErr) {
      return NextResponse.json({ error: ledgerAllErr.message }, { status: 500 });
    }

    const entries = await semPedidosDeTeste(ledgerRows ?? []);
    const ledgerAllSemTeste = await semPedidosDeTeste(ledgerAllRows ?? []);
    const status_counts: Record<string, number> = {};
    for (const r of ledgerAllSemTeste) {
      const s = (r as any)?.status ?? "DESCONHECIDO";
      status_counts[s] = (status_counts[s] ?? 0) + 1;
    }

    const { data: debitos, error: debErr } = await supabaseAdmin
      .from("financial_debito_descontar")
      .select("id, fornecedor_id, pedido_id, valor_fornecedor, valor_dropcore, valor_total")
      .eq("org_id", org_id)
      .eq("ciclo_a_descontar", ciclo_repasse)
      .eq("descontado", false);

    if (debErr) {
      return NextResponse.json({ error: debErr.message }, { status: 500 });
    }

    const debitosList = await semPedidosDeTeste(debitos ?? []);
    const porFornecedor: Record<string, { valor_fornecedor: number; valor_dropcore: number; valor_fulfillment_dropcore: number }> = {};

    for (const e of entries) {
      const fid = e.fornecedor_id ?? "sem_fornecedor";
      if (!porFornecedor[fid]) {
        porFornecedor[fid] = { valor_fornecedor: 0, valor_dropcore: 0, valor_fulfillment_dropcore: 0 };
      }
      porFornecedor[fid].valor_fornecedor += Number(e.valor_fornecedor);
      porFornecedor[fid].valor_dropcore += Number(e.valor_dropcore);
      porFornecedor[fid].valor_fulfillment_dropcore += Number((e as { valor_fulfillment_dropcore?: number }).valor_fulfillment_dropcore ?? 0);
    }
    for (const deb of debitosList) {
      const fid = deb.fornecedor_id;
      if (!porFornecedor[fid]) {
        porFornecedor[fid] = { valor_fornecedor: 0, valor_dropcore: 0, valor_fulfillment_dropcore: 0 };
      }
      porFornecedor[fid].valor_fornecedor -= Number(deb.valor_fornecedor);
      porFornecedor[fid].valor_dropcore -= Number(deb.valor_dropcore);
    }

    let total_fornecedores = 0;
    let total_dropcore = 0;
    let total_fulfillment_dropcore = 0;
    const fornecedorIds: string[] = [];
    for (const fid of Object.keys(porFornecedor)) {
      if (!uuidRegex.test(fid)) continue;
      const v = porFornecedor[fid];
      const vF = Math.max(0, v.valor_fornecedor);
      const vD = Math.max(0, v.valor_dropcore);
      const vFull = Math.min(vF, Math.max(0, v.valor_fulfillment_dropcore));
      if (vF > 0 || vD > 0) {
        total_fornecedores += vF - vFull;
        total_dropcore += vD;
        total_fulfillment_dropcore += vFull;
        fornecedorIds.push(fid);
      }
    }

    const { data: cicloRow } = await supabaseAdmin
      .from("financial_ciclos_repasse")
      .select("status, fechado_em")
      .eq("org_id", org_id)
      .eq("ciclo_repasse", ciclo_repasse)
      .maybeSingle();

    const ja_fechado = cicloRow?.status === "fechado";

    let fornecedorNomes: Record<string, string> = {};
    let fornecedoresCadastroPendente: string[] = [];
    if (fornecedorIds.length > 0) {
      const { data: fornRows } = await supabaseAdmin
        .from("fornecedores")
        .select(
          "id, nome, cnpj, telefone, email_comercial, chave_pix, nome_banco, nome_no_banco, agencia, conta, tipo_conta"
        )
        .in("id", fornecedorIds);
      for (const f of fornRows ?? []) {
        fornecedorNomes[f.id] = f.nome ?? "—";
        const completo = cadastroMinimoCompleto({
          cnpj: f.cnpj ?? null,
          telefone: f.telefone ?? null,
          email_comercial: f.email_comercial ?? null,
          chave_pix: f.chave_pix ?? null,
          nome_banco: f.nome_banco ?? null,
          nome_no_banco: f.nome_no_banco ?? null,
          agencia: f.agencia ?? null,
          conta: f.conta ?? null,
          tipo_conta: f.tipo_conta ?? null,
        });
        if (!completo) fornecedoresCadastroPendente.push(f.nome ?? "Fornecedor sem nome");
      }
    }

    const por_fornecedor = fornecedorIds.map((fid) => {
      const v = porFornecedor[fid];
      const bruto = Math.max(0, v.valor_fornecedor);
      const fulfillment = Math.min(bruto, Math.max(0, v.valor_fulfillment_dropcore));
      return {
        fornecedor_id: fid,
        fornecedor_nome: fornecedorNomes[fid] ?? "—",
        valor_fornecedor: bruto - fulfillment,
        valor_bruto_fornecedor: bruto,
        valor_fulfillment_dropcore: fulfillment,
        valor_dropcore: Math.max(0, v.valor_dropcore),
      };
    });

    return NextResponse.json({
      ciclo_repasse,
      ready_statuses: READY_STATUSES,
      ja_fechado: !!ja_fechado,
      fechado_em: cicloRow?.fechado_em ?? null,
      entries_count: entries.length,
      total_count: (ledgerAllRows ?? []).length,
      status_counts,
      debitos_count: debitosList.length,
      fornecedores_cadastro_pendente: fornecedoresCadastroPendente,
      por_fornecedor,
      total_fornecedores,
      total_dropcore,
      total_fulfillment_dropcore,
    });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}

export async function POST(req: Request) {
  try {
    const { org_id } = await requireMePermission(req, "financeiro.fechar_repasse_semanal");
    const body = await req.json();
    const cicloStr = body?.ciclo_repasse;
    if (!cicloStr || typeof cicloStr !== "string") {
      return NextResponse.json({ error: "ciclo_repasse (YYYY-MM-DD) é obrigatório." }, { status: 400 });
    }
    const ciclo_repasse = cicloStr.trim().slice(0, 10);
    const d = new Date(ciclo_repasse);
    if (Number.isNaN(d.getTime())) {
      return NextResponse.json({ error: "ciclo_repasse deve ser uma data válida (terça-feira)." }, { status: 400 });
    }

    // 1) Ledger do ciclo com status ENTREGUE ou AGUARDANDO_REPASSE
    const { data: ledgerRows, error: ledgerErr } = await supabaseAdmin
      .from("financial_ledger")
      .select("id, fornecedor_id, pedido_id, valor_fornecedor, valor_dropcore, valor_total, valor_fulfillment_dropcore")
      .eq("org_id", org_id)
      .eq("ciclo_repasse", ciclo_repasse)
      .in("tipo", ["BLOQUEIO", "VENDA"])
      .in("status", ["ENTREGUE", "AGUARDANDO_REPASSE"]);

    if (ledgerErr) {
      return NextResponse.json({ error: ledgerErr.message }, { status: 500 });
    }

    // Ledger de pedido de teste nunca fecha ciclo — fica parado no status atual pra sempre
    // (não vira PAGO, não gera repasse real). Ver `semPedidosDeTeste`.
    const entries = await semPedidosDeTeste(ledgerRows ?? []);

    // 2) Débitos a descontar neste ciclo
    const { data: debitos, error: debErr } = await supabaseAdmin
      .from("financial_debito_descontar")
      .select("id, fornecedor_id, pedido_id, valor_fornecedor, valor_dropcore, valor_total, criado_em")
      .eq("org_id", org_id)
      .eq("ciclo_a_descontar", ciclo_repasse)
      .eq("descontado", false);

    if (debErr) {
      return NextResponse.json({ error: debErr.message }, { status: 500 });
    }

    const debitosList = await semPedidosDeTeste(debitos ?? []);

    // Capacidade de desconto por fornecedor = vendas novas (valor_fornecedor) deste ciclo.
    // Débito que não cabe inteiro na capacidade do fornecedor fica adiado pro próximo ciclo
    // (ciclo_a_descontar avança, descontado continua false) em vez de ser marcado descontado
    // mesmo sem ter sido aplicado de verdade — achado real 2026-10-11: o crédito que o seller
    // recebe na devolução pós-repasse "evaporava" quando o débito era maior que o repasse da
    // semana, e o fornecedor nunca era cobrado. Processa em ordem de criação (mais antigo
    // primeiro) pra ser justo entre vários débitos do mesmo fornecedor no mesmo ciclo.
    const capacidadePorFornecedor: Record<string, number> = {};
    for (const e of entries) {
      if (!e.fornecedor_id) continue;
      capacidadePorFornecedor[e.fornecedor_id] = (capacidadePorFornecedor[e.fornecedor_id] ?? 0) + Number(e.valor_fornecedor);
    }

    const debitosOrdenados = [...debitosList].sort(
      (a, b) => new Date(a.criado_em).getTime() - new Date(b.criado_em).getTime()
    );
    const debitosAplicadosIds: string[] = [];
    const debitosAdiadosIds: string[] = [];
    for (const d of debitosOrdenados) {
      const capacidade = capacidadePorFornecedor[d.fornecedor_id] ?? 0;
      const valor = Number(d.valor_fornecedor);
      if (valor <= capacidade) {
        capacidadePorFornecedor[d.fornecedor_id] = capacidade - valor;
        debitosAplicadosIds.push(d.id);
      } else {
        debitosAdiadosIds.push(d.id);
      }
    }

    // 3) Bloqueio leve: só permite fechar se os fornecedores do ciclo tiverem cadastro mínimo completo
    const fornecedorIdsNoCiclo = toFornecedorIds(entries);
    if (fornecedorIdsNoCiclo.length > 0) {
      const { data: fornecedoresNoCiclo, error: fornecedoresErr } = await supabaseAdmin
        .from("fornecedores")
        .select(
          "id, nome, cnpj, telefone, email_comercial, chave_pix, nome_banco, nome_no_banco, agencia, conta, tipo_conta"
        )
        .in("id", fornecedorIdsNoCiclo)
        .eq("org_id", org_id);

      if (fornecedoresErr) {
        return NextResponse.json({ error: fornecedoresErr.message }, { status: 500 });
      }

      const pendentes = (fornecedoresNoCiclo ?? []).filter(
        (f) =>
          !cadastroMinimoCompleto({
            cnpj: f.cnpj ?? null,
            telefone: f.telefone ?? null,
            email_comercial: f.email_comercial ?? null,
            chave_pix: f.chave_pix ?? null,
            nome_banco: f.nome_banco ?? null,
            nome_no_banco: f.nome_no_banco ?? null,
            agencia: f.agencia ?? null,
            conta: f.conta ?? null,
            tipo_conta: f.tipo_conta ?? null,
          })
      );

      if (pendentes.length > 0) {
        const nomes = pendentes
          .slice(0, 5)
          .map((f) => f.nome ?? "Fornecedor sem nome")
          .join(", ");
        const extra = pendentes.length > 5 ? ` e mais ${pendentes.length - 5}` : "";
        return NextResponse.json(
          {
            error: `Não foi possível fechar o repasse: ${pendentes.length} fornecedor(es) com cadastro incompleto (${nomes}${extra}).`,
            code: "FORNECEDOR_CADASTRO_INCOMPLETO",
          },
          { status: 400 }
        );
      }
    }

    // 4) Atualizar ledger: status → PAGO
    const ledgerIds = entries.map((e) => e.id);
    if (ledgerIds.length > 0) {
      const { error: upLedger } = await supabaseAdmin
        .from("financial_ledger")
        .update({ status: "PAGO" })
        .in("id", ledgerIds)
        .eq("org_id", org_id);

      if (upLedger) {
        return NextResponse.json({ error: "Erro ao atualizar ledger: " + upLedger.message }, { status: 500 });
      }
    }

    // 5) Marcar débitos aplicados como descontados; adiar os que não couberam na capacidade
    // do fornecedor pro próximo ciclo (continuam descontado=false, só muda a data).
    if (debitosAplicadosIds.length > 0) {
      await supabaseAdmin
        .from("financial_debito_descontar")
        .update({ descontado: true, descontado_em: new Date().toISOString() })
        .in("id", debitosAplicadosIds);
    }
    if (debitosAdiadosIds.length > 0) {
      const proximoCiclo = proximoCicloRepasse(new Date(`${ciclo_repasse}T00:00:00`));
      await supabaseAdmin
        .from("financial_debito_descontar")
        .update({ ciclo_a_descontar: proximoCiclo })
        .in("id", debitosAdiadosIds);
    }

    // Avisa o fornecedor no momento exato em que o desconto sai do repasse dele — sem isso
    // ele só percebe o valor menor sozinho, sem saber de qual pedido veio.
    if (debitosAplicadosIds.length > 0) {
      const debitosAplicados = debitosOrdenados.filter((d) => debitosAplicadosIds.includes(d.id));
      const pedidoIdsAplicados = debitosAplicados.map((d) => d.pedido_id).filter((id): id is string => Boolean(id));
      const { data: pedidosAplicados } = pedidoIdsAplicados.length
        ? await supabaseAdmin.from("pedidos").select("id, marketplace_numero").in("id", pedidoIdsAplicados)
        : { data: [] as Array<{ id: string; marketplace_numero: string | null }> };
      const marketplaceNumeroPorPedido = new Map((pedidosAplicados ?? []).map((p) => [p.id, p.marketplace_numero]));

      const porFornecedorDebito: Record<string, Array<{ pedido_id: string | null; marketplace_numero: string | null; valor_fornecedor: number }>> = {};
      for (const d of debitosAplicados) {
        if (!d.fornecedor_id) continue;
        if (!porFornecedorDebito[d.fornecedor_id]) porFornecedorDebito[d.fornecedor_id] = [];
        porFornecedorDebito[d.fornecedor_id].push({
          pedido_id: d.pedido_id ?? null,
          marketplace_numero: d.pedido_id ? marketplaceNumeroPorPedido.get(d.pedido_id) ?? null : null,
          valor_fornecedor: Number(d.valor_fornecedor),
        });
      }
      await Promise.all(
        Object.entries(porFornecedorDebito).map(([fornecedorId, itens]) =>
          notifyFornecedorDebitoDevolucaoDescontado({ org_id, fornecedor_id: fornecedorId, ciclo_repasse, itens })
        )
      );
    }

    // 6) Recalcular totais
    const now = new Date().toISOString();

    // 7) Recalcular totais do ciclo a partir de TODOS os PAGO (não só os deste batch)
    const { data: allPago } = await supabaseAdmin
      .from("financial_ledger")
      .select("fornecedor_id, valor_fornecedor, valor_dropcore, valor_fulfillment_dropcore")
      .eq("org_id", org_id)
      .eq("ciclo_repasse", ciclo_repasse)
      .in("tipo", ["BLOQUEIO", "VENDA"])
      .eq("status", "PAGO");

    const { data: allDebitosRows } = await supabaseAdmin
      .from("financial_debito_descontar")
      .select("fornecedor_id, pedido_id, valor_fornecedor, valor_dropcore")
      .eq("org_id", org_id)
      .eq("ciclo_a_descontar", ciclo_repasse);
    const allDebitos = await semPedidosDeTeste(allDebitosRows ?? []);

    const cicloTotais: Record<string, { vf: number; vd: number; vfull: number }> = {};
    for (const row of allPago ?? []) {
      const fid = row.fornecedor_id ?? "sem";
      if (!cicloTotais[fid]) cicloTotais[fid] = { vf: 0, vd: 0, vfull: 0 };
      cicloTotais[fid].vf += Number(row.valor_fornecedor);
      cicloTotais[fid].vd += Number(row.valor_dropcore);
      cicloTotais[fid].vfull += Number(row.valor_fulfillment_dropcore ?? 0);
    }
    for (const row of allDebitos ?? []) {
      const fid = row.fornecedor_id ?? "sem";
      if (!cicloTotais[fid]) cicloTotais[fid] = { vf: 0, vd: 0, vfull: 0 };
      cicloTotais[fid].vf -= Number(row.valor_fornecedor);
      cicloTotais[fid].vd -= Number(row.valor_dropcore);
    }

    let ciclo_total_fornecedores = 0;
    let ciclo_total_dropcore = 0;
    let ciclo_total_fulfillment = 0;
    for (const v of Object.values(cicloTotais)) {
      ciclo_total_fornecedores += Math.max(0, v.vf);
      ciclo_total_dropcore += Math.max(0, v.vd);
      ciclo_total_fulfillment += Math.max(0, v.vfull);
    }

    await supabaseAdmin.from("financial_ciclos_repasse").upsert(
      {
        org_id,
        ciclo_repasse,
        status: "fechado",
        total_fornecedores: ciclo_total_fornecedores,
        total_dropcore: ciclo_total_dropcore,
        total_fulfillment_dropcore: ciclo_total_fulfillment,
        fechado_em: now,
      },
      { onConflict: "org_id,ciclo_repasse" }
    );

    // Recalcular repasse por fornecedor com totais completos. valor_total é o LÍQUIDO
    // efetivamente pago (bruto - taxa de fulfillment CD) — comissão DropCore nunca entra
    // aqui, é receita separada já excluída do lado do fornecedor desde o ledger.
    // Refechamento de ciclo antigo (pra varrer pedido atrasado) NUNCA volta repasse já
    // pago pra "pendente" — incidente real 2026-12-08: refechar 10/11 devolveu DJULIOS e
    // CONSENSO (pagos em 12/11) pra fila "A pagar". Os valores são recalculados normal
    // (se um fornecedor já pago ganhar valor novo, a diferença aparece no valor_total);
    // só o status/pago_em de quem já está "pago" é preservado.
    const { data: repassesExistentes } = await supabaseAdmin
      .from("financial_repasse_fornecedor")
      .select("fornecedor_id, status")
      .eq("org_id", org_id)
      .eq("ciclo_repasse", ciclo_repasse);
    const statusJaPago = new Set(
      (repassesExistentes ?? []).filter((r) => r.status === "pago").map((r) => r.fornecedor_id)
    );
    for (const fid of Object.keys(cicloTotais)) {
      if (!uuidRegex.test(fid)) continue;
      const v = cicloTotais[fid];
      const vf = Math.max(0, v.vf);
      if (vf <= 0) continue;
      const vfull = Math.min(vf, Math.max(0, v.vfull));
      await supabaseAdmin.from("financial_repasse_fornecedor").upsert(
        {
          org_id,
          fornecedor_id: fid,
          ciclo_repasse,
          valor_total: vf - vfull,
          valor_bruto_fornecedor: vf,
          valor_fulfillment_dropcore: vfull,
          status: statusJaPago.has(fid) ? "pago" : "pendente",
          atualizado_em: now,
        },
        { onConflict: "fornecedor_id,ciclo_repasse" }
      );
    }

    return NextResponse.json({
      ok: true,
      ciclo_repasse,
      ledger_atualizados: ledgerIds.length,
      debitos_descontados: debitosAplicadosIds.length,
      debitos_adiados: debitosAdiadosIds.length,
      total_fornecedores: ciclo_total_fornecedores,
      total_dropcore: ciclo_total_dropcore,
      total_fulfillment_dropcore: ciclo_total_fulfillment,
    });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
