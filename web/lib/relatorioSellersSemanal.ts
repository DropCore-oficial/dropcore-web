/**
 * Relatório semanal completo (segunda 07:40 BRT, cron dropcore-relatorio-semanal-sellers):
 * e-mail rico pro seller (semana seg→dom com comparativo vs anterior) + consolidado da
 * operação inteira pros admins (visão de dono — decisão Sr Stark 2026-12-14).
 * Seller sem NENHUM movimento na semana não recebe (mesma regra do diário); o consolidado
 * do admin SEMPRE sai — semana zerada também é informação pro dono.
 * Insight (💡) é regra fixa, sem IA: devoluções repetidas do mesmo produto → sugerir
 * conferir a tabela de medidas; senão, alta de taxa de devolução > 2pt vira aviso.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserEmailRico, escapeHtml } from "@/lib/notifyEmail";
import {
  BRL,
  janelasSemanaPassadaBrt,
  dataCurtaBr,
  deltaPct,
  kpisHtml,
  secTituloHtml,
  tabelaHtml,
  ctaHtml,
  insightHtml,
} from "@/lib/relatorioSellersShared";

const TIPO_SELLER = "relatorio_semanal_seller";
const TIPO_ADMIN = "relatorio_semanal_admin";

type Dev = {
  novas_qtd: number;
  novas_valor: number;
  novas_prev_qtd: number | null;
  concluidas_qtd: number;
  concluidas_valor: number;
  mantidas_qtd: number;
  mantidas_valor: number;
};

type RelatorioSemanalSeller = {
  atual: { qtd: number; total: number };
  anterior: { qtd: number; total: number };
  por_dia: { dia: string; qtd: number; total: number }[];
  top_produtos: { produto: string; un: number; total: number }[];
  dev: Dev;
  dev_produto_repetido: { produto: string; qtd: number } | null;
  creditos_expirando: { valor: number; primeira_data: string | null } | null;
  saldo: { disponivel: number; bloqueado_devolucao: number; nome: string } | null;
};

type RelatorioSemanalAdmin = {
  atual: { qtd: number; volume: number; dropcore: number };
  anterior: { qtd: number; volume: number; dropcore: number };
  ranking: { seller: string; qtd: number; volume: number; volume_anterior: number }[];
  dev: Dev & { debitos_qtd: number; debitos_valor: number };
  inadimplentes: { qtd: number; valor: number } | null;
  repasse_semana: { valor: number; ultimo_pago_em: string | null } | null;
  auditor_dias_com_alerta_7d: number;
};

const DIAS_CURTOS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

function primeiroNome(nome: string): string {
  const p = nome.trim().split(/\s+/)[0] || "";
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
}

function taxaDevolucao(novas: number, vendas: number): number | null {
  if (!vendas) return null;
  return Math.round((novas / vendas) * 1000) / 10;
}

function pct1(n: number | null): string {
  return n == null ? "—" : `${n.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
}

function linhaPorDiaHtml(porDia: { dia: string; qtd: number; total: number }[]): string {
  const mapa = new Map(porDia.map((d) => [new Date(`${d.dia}T12:00:00Z`).getUTCDay(), d]));
  const ordem = [1, 2, 3, 4, 5, 6, 0];
  const headers = ordem.map((i) => DIAS_CURTOS[i]);
  const qtds = ordem.map((i) => String(mapa.get(i)?.qtd ?? 0));
  const totais = ordem.map((i) => BRL.format(Number(mapa.get(i)?.total ?? 0)).replace(/,\d{2}$/, ""));
  return tabelaHtml(headers, [qtds, totais], ordem.map(() => "l" as const));
}

export function montarEmailSemanalSeller(
  r: RelatorioSemanalSeller,
  periodo: string
): { subject: string; bodyHtml: string; insight: string | null } {
  const nome = primeiroNome(r.saldo?.nome ?? "Seller");
  const delta = deltaPct(Number(r.atual.total), Number(r.anterior.total));
  const subject = `Sua semana na DropCore — ${periodo}: ${BRL.format(Number(r.atual.total))}${delta !== "—" && delta !== "=" ? ` (${delta})` : ""}`;

  const ticketAtual = r.atual.qtd ? Number(r.atual.total) / r.atual.qtd : 0;
  const ticketAnterior = r.anterior.qtd ? Number(r.anterior.total) / r.anterior.qtd : 0;
  const taxa = taxaDevolucao(r.dev.novas_qtd, r.atual.qtd);
  const taxaPrev = taxaDevolucao(Number(r.dev.novas_prev_qtd ?? 0), r.anterior.qtd);

  let html = `<h1 style="font-size:17px;font-weight:600;margin:0 0 2px;color:#111827;">Sua semana, ${escapeHtml(nome)} 📈</h1>`;
  html += `<p style="font-size:12.5px;color:#6b7280;margin:0 0 18px;">${escapeHtml(periodo)} · comparado com a semana anterior</p>`;
  html += kpisHtml([
    { rotulo: "Vendas", valor: String(r.atual.qtd), delta: deltaPct(r.atual.qtd, r.anterior.qtd) },
    { rotulo: "Faturamento", valor: BRL.format(Number(r.atual.total)), delta },
    { rotulo: "Ticket médio", valor: BRL.format(ticketAtual), delta: deltaPct(ticketAtual, ticketAnterior) },
    { rotulo: "Taxa de devolução", valor: pct1(taxa) },
  ]);

  if (r.por_dia.length) {
    html += secTituloHtml("Vendas por dia");
    html += linhaPorDiaHtml(r.por_dia);
  }

  if (r.top_produtos.length) {
    html += secTituloHtml("Top produtos da semana");
    html += tabelaHtml(
      ["#", "Produto", "Un", "Total"],
      r.top_produtos.map((t, i) => [String(i + 1), escapeHtml(t.produto), String(t.un), BRL.format(Number(t.total))]),
      ["l", "l", "r", "r"]
    );
  }

  html += secTituloHtml("Devoluções da semana");
  html += tabelaHtml(
    [],
    [
      ["Novas em análise", `${r.dev.novas_qtd} · ${BRL.format(Number(r.dev.novas_valor))}`],
      ["Concluídas (estornadas pro seu saldo)", `${r.dev.concluidas_qtd} · ${BRL.format(Number(r.dev.concluidas_valor))}`],
      ["Mantidas (devolução não procedeu)", `${r.dev.mantidas_qtd} · ${BRL.format(Number(r.dev.mantidas_valor))}`],
    ],
    ["l", "r"]
  );

  if (r.saldo) {
    html += secTituloHtml("Seu financeiro");
    const linhas = [["Saldo disponível", `<strong>${BRL.format(Number(r.saldo.disponivel))}</strong>`]];
    if (Number(r.saldo.bloqueado_devolucao) > 0) {
      linhas.push(["Bloqueado em devolução", BRL.format(Number(r.saldo.bloqueado_devolucao))]);
    }
    if (r.creditos_expirando && Number(r.creditos_expirando.valor) > 0) {
      const dt = r.creditos_expirando.primeira_data ? ` (${dataCurtaBr(new Date(r.creditos_expirando.primeira_data))})` : "";
      linhas.push(["Créditos a expirar nos próximos 30 dias", `${BRL.format(Number(r.creditos_expirando.valor))}${dt}`]);
    }
    html += tabelaHtml([], linhas, ["l", "r"]);
  }

  let insight: string | null = null;
  if (r.dev_produto_repetido && r.dev_produto_repetido.qtd >= 2) {
    insight = `${r.dev_produto_repetido.qtd} das devoluções da semana foram do mesmo produto (${r.dev_produto_repetido.produto}). Vale conferir a tabela de medidas do anúncio.`;
  } else if (taxa != null && taxaPrev != null && taxa - taxaPrev > 2) {
    insight = `Sua taxa de devolução subiu ${(taxa - taxaPrev).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} pontos em relação à semana anterior — vale olhar os motivos nas devoluções novas.`;
  }
  if (insight) html += insightHtml(insight);

  html += ctaHtml("https://www.dropcore.com.br/seller/dashboard", "Abrir meu painel");
  return { subject, bodyHtml: html, insight };
}

export function montarEmailSemanalAdmin(r: RelatorioSemanalAdmin, periodo: string): { subject: string; bodyHtml: string } {
  const delta = deltaPct(Number(r.atual.volume), Number(r.anterior.volume));
  const subject = `DropCore — semana ${periodo}: ${BRL.format(Number(r.atual.volume))} em ${r.atual.qtd} vendas${delta !== "—" && delta !== "=" ? ` (${delta})` : ""}`;
  const taxa = taxaDevolucao(r.dev.novas_qtd, r.atual.qtd);

  let html = `<h1 style="font-size:17px;font-weight:600;margin:0 0 2px;color:#111827;">A semana da operação</h1>`;
  html += `<p style="font-size:12.5px;color:#6b7280;margin:0 0 18px;">${escapeHtml(periodo)} · comparado com a semana anterior</p>`;
  html += kpisHtml([
    { rotulo: "Vendas", valor: String(r.atual.qtd), delta: deltaPct(r.atual.qtd, r.anterior.qtd) },
    { rotulo: "Volume total", valor: BRL.format(Number(r.atual.volume)), delta },
    { rotulo: "Receita DropCore", valor: BRL.format(Number(r.atual.dropcore)), delta: deltaPct(Number(r.atual.dropcore), Number(r.anterior.dropcore)) },
    { rotulo: "Taxa de devolução", valor: pct1(taxa) },
  ]);

  if (r.ranking.length) {
    html += secTituloHtml("Ranking de sellers");
    html += tabelaHtml(
      ["#", "Seller", "Vendas", "Volume", "vs sem. ant."],
      r.ranking.map((s, i) => [
        String(i + 1),
        escapeHtml(s.seller ?? "—"),
        String(s.qtd),
        BRL.format(Number(s.volume)),
        deltaPct(Number(s.volume), Number(s.volume_anterior)),
      ]),
      ["l", "l", "r", "r", "r"]
    );
  }

  html += secTituloHtml("Devoluções da semana (todas)");
  html += tabelaHtml(
    [],
    [
      ["Novas em análise", `${r.dev.novas_qtd} · ${BRL.format(Number(r.dev.novas_valor))}`],
      ["Concluídas com estorno", `${r.dev.concluidas_qtd} · ${BRL.format(Number(r.dev.concluidas_valor))}`],
      ["Mantidas / não procederam", `${r.dev.mantidas_qtd} · ${BRL.format(Number(r.dev.mantidas_valor))}`],
      ["Débitos de fornecedor gerados", `${r.dev.debitos_qtd} · ${BRL.format(Number(r.dev.debitos_valor))}`],
    ],
    ["l", "r"]
  );

  html += secTituloHtml("Saúde do financeiro");
  const auditor =
    r.auditor_dias_com_alerta_7d > 0
      ? `${r.auditor_dias_com_alerta_7d} dia(s) com alerta na semana`
      : "7/7 dias sem problema";
  const linhasSaude = [["Robô auditor (6 verificações diárias)", auditor]];
  if (r.inadimplentes) {
    linhasSaude.push(["Inadimplentes em aberto", `${r.inadimplentes.qtd} · ${BRL.format(Number(r.inadimplentes.valor))}`]);
  }
  if (r.repasse_semana && Number(r.repasse_semana.valor) > 0) {
    const dt = r.repasse_semana.ultimo_pago_em ? ` pago em ${dataCurtaBr(new Date(r.repasse_semana.ultimo_pago_em))}` : "";
    linhasSaude.push(["Repasse a fornecedores na semana", `${BRL.format(Number(r.repasse_semana.valor))}${dt}`]);
  }
  html += tabelaHtml([], linhasSaude, ["l", "r"]);

  html += ctaHtml("https://www.dropcore.com.br/admin", "Abrir painel admin");
  html += `<p style="font-size:11px;color:#9ca3af;margin-top:26px;">Consolidado interno — só admins recebem.</p>`;
  return { subject, bodyHtml: html };
}

export async function relatorioSemanalSellersOrg(orgId: string): Promise<{ sellers: number; adminEnviado: boolean }> {
  const j = janelasSemanaPassadaBrt();
  const periodo = `${dataCurtaBr(j.rotulo.inicio)} a ${dataCurtaBr(j.rotulo.fim)}`;

  const { data: sellers } = await supabaseAdmin
    .from("sellers")
    .select("id, user_id, nome")
    .eq("org_id", orgId)
    .ilike("status", "ativo")
    .not("user_id", "is", null);

  let enviados = 0;
  for (const s of sellers ?? []) {
    try {
      const { data, error } = await supabaseAdmin.rpc("fn_seller_relatorio_semanal", {
        p_org_id: orgId,
        p_seller_id: s.id,
        p_inicio: j.inicio,
        p_fim: j.fim,
        p_prev_inicio: j.prevInicio,
        p_prev_fim: j.prevFim,
      });
      if (error) {
        console.error(`[relatorio-semanal] RPC seller ${s.id}:`, error.message);
        continue;
      }
      const r = data as RelatorioSemanalSeller;
      const temMovimento = Number(r.atual?.qtd ?? 0) > 0 || Number(r.dev?.novas_qtd ?? 0) > 0 || Number(r.dev?.concluidas_qtd ?? 0) > 0;
      if (!temMovimento) continue;

      const { subject, bodyHtml } = montarEmailSemanalSeller(r, periodo);
      await notifyUserEmailRico({ userId: s.user_id as string, subject, bodyHtml, tipo: TIPO_SELLER });
      enviados += 1;
    } catch (e) {
      console.error(`[relatorio-semanal] erro no seller ${s.id}:`, e);
    }
  }

  // Consolidado do admin — sempre sai, mesmo zerado (semana parada também é informação).
  let adminEnviado = false;
  try {
    const { data, error } = await supabaseAdmin.rpc("fn_org_relatorio_semanal_admin", {
      p_org_id: orgId,
      p_inicio: j.inicio,
      p_fim: j.fim,
      p_prev_inicio: j.prevInicio,
      p_prev_fim: j.prevFim,
    });
    if (error) throw new Error(error.message);
    const { subject, bodyHtml } = montarEmailSemanalAdmin(data as RelatorioSemanalAdmin, periodo);

    const { data: admins } = await supabaseAdmin
      .from("org_members")
      .select("user_id")
      .eq("org_id", orgId)
      .in("role_base", ["owner", "admin"])
      .is("fornecedor_id", null)
      .is("seller_id", null);
    for (const a of admins ?? []) {
      if (!a.user_id) continue;
      await notifyUserEmailRico({ userId: a.user_id as string, subject, bodyHtml, tipo: TIPO_ADMIN });
      adminEnviado = true;
    }
  } catch (e) {
    console.error(`[relatorio-semanal] consolidado admin falhou (org ${orgId}):`, e);
  }

  return { sellers: enviados, adminEnviado };
}
