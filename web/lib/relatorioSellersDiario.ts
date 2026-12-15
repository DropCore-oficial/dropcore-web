/**
 * Relatório diário do seller (07:40 BRT, cron dropcore-relatorio-diario-sellers):
 * resumo de ONTEM por e-mail rico + sino + WhatsApp de 1 linha. Decisões do Sr Stark
 * (2026-12-14, prévia aprovada): dia sem movimento = silêncio total (nenhum canal);
 * WhatsApp é só o toque no bolso, o detalhe vai no e-mail.
 * WhatsApp ligado em 2026-12-15 — template `dropcore_resumo_diario` APROVADO pela Meta
 * (UTILITY). A flag existe pro caso de a Meta pausar o template no futuro: desligar aqui
 * evita falha de envio diária disparando o alerta horário à toa.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserEmailRico, escapeHtml } from "@/lib/notifyEmail";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";
import {
  BRL,
  janelaOntemBrt,
  diaCurtoBr,
  kpisHtml,
  secTituloHtml,
  tabelaHtml,
  ctaHtml,
} from "@/lib/relatorioSellersShared";

const TIPO = "relatorio_diario_seller";
const WHATSAPP_RELATORIO_DIARIO_HABILITADO = true;

type RelatorioDiario = {
  vendas: { qtd: number; total: number };
  top_produtos: { produto: string; un: number; total: number }[];
  devolucoes_novas: { numero: string; valor: number }[];
  devolucoes_concluidas: { numero: string; valor: number }[];
  nf_pendentes: number;
  saldo: { disponivel: number; bloqueado_devolucao: number; nome: string } | null;
};

function primeiroNome(nome: string): string {
  const p = nome.trim().split(/\s+/)[0] || "";
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
}

function pill(texto: string, tom: "ok" | "warn" | "dev"): string {
  const cores = {
    ok: "background:#e3f3ec;color:#0b7c58;",
    warn: "background:#fdf0e3;color:#8c5a16;",
    dev: "background:#fbe9e7;color:#a33c2a;",
  } as const;
  return `<span style="${cores[tom]}border-radius:999px;padding:1px 9px;font-size:11.5px;font-weight:600;white-space:nowrap;">${escapeHtml(texto)}</span>`;
}

export function montarEmailDiario(r: RelatorioDiario, rotuloDia: string): { subject: string; bodyHtml: string } {
  const nome = primeiroNome(r.saldo?.nome ?? "Seller");
  const ticket = r.vendas.qtd > 0 ? r.vendas.total / r.vendas.qtd : 0;
  // Dia só de devolução (achado no 1º disparo real, Coimbra 14/12): assunto "0 vendas,
  // R$ 0,00" fica feio — quando não vendeu, o assunto destaca o que de fato aconteceu.
  const totalDev = (r.devolucoes_novas?.length ?? 0) + (r.devolucoes_concluidas?.length ?? 0);
  const subject =
    r.vendas.qtd > 0
      ? `Seu dia na DropCore — ${rotuloDia}: ${r.vendas.qtd} venda${r.vendas.qtd === 1 ? "" : "s"}, ${BRL.format(r.vendas.total)}`
      : `Seu dia na DropCore — ${rotuloDia}: ${totalDev === 1 ? "1 devolução movimentada" : `${totalDev} devoluções movimentadas`}`;

  let html = `<h1 style="font-size:17px;font-weight:600;margin:0 0 2px;color:#111827;">Oi, ${escapeHtml(nome)}! Seu resumo de ontem 👇</h1>`;
  html += `<p style="font-size:12.5px;color:#6b7280;margin:0 0 18px;">${escapeHtml(rotuloDia)}</p>`;
  html += kpisHtml([
    { rotulo: "Vendas", valor: String(r.vendas.qtd) },
    { rotulo: "Faturamento", valor: BRL.format(r.vendas.total) },
    { rotulo: "Ticket médio", valor: BRL.format(ticket) },
  ]);

  if (r.top_produtos.length) {
    html += secTituloHtml("Mais vendidos ontem");
    html += tabelaHtml(
      ["Produto", "Un", "Total"],
      r.top_produtos.map((t) => [escapeHtml(t.produto), String(t.un), BRL.format(Number(t.total))]),
      ["l", "r", "r"]
    );
  }

  if (r.devolucoes_novas.length || r.devolucoes_concluidas.length) {
    html += secTituloHtml("Devoluções");
    html += tabelaHtml(
      ["Pedido", "Situação", "Valor"],
      [
        ...r.devolucoes_novas.map((d) => [`#${escapeHtml(d.numero)}`, pill("Nova — em análise", "dev"), BRL.format(Number(d.valor))]),
        ...r.devolucoes_concluidas.map((d) => [`#${escapeHtml(d.numero)}`, pill("Concluída — voltou pro saldo", "ok"), BRL.format(Number(d.valor))]),
      ],
      ["l", "l", "r"]
    );
  }

  if (r.saldo) {
    html += secTituloHtml("Seu financeiro agora");
    const linhas = [["Saldo disponível", `<strong>${BRL.format(Number(r.saldo.disponivel))}</strong>`]];
    if (Number(r.saldo.bloqueado_devolucao) > 0) {
      linhas.push(["Bloqueado em devolução", BRL.format(Number(r.saldo.bloqueado_devolucao))]);
    }
    html += tabelaHtml([], linhas, ["l", "r"]);
  }

  if (r.nf_pendentes > 0) {
    html += secTituloHtml("Pendências");
    html += tabelaHtml(
      [],
      [[`${r.nf_pendentes} pedido${r.nf_pendentes === 1 ? "" : "s"} aguardando nota fiscal`, pill("Resolver", "warn")]],
      ["l", "r"]
    );
  }

  html += ctaHtml("https://www.dropcore.com.br/seller/pedidos", "Ver meus pedidos");
  html += `<p style="font-size:11px;color:#9ca3af;margin-top:26px;">Em dias sem movimento, este resumo não é enviado.</p>`;
  return { subject, bodyHtml: html };
}

export async function relatorioDiarioSellersOrg(orgId: string): Promise<{ enviados: number; semMovimento: number }> {
  const { inicio, fim } = janelaOntemBrt();
  const rotuloDia = diaCurtoBr(new Date(new Date(inicio).getTime() + 12 * 60 * 60 * 1000));

  const { data: sellers } = await supabaseAdmin
    .from("sellers")
    .select("id, user_id, nome")
    .eq("org_id", orgId)
    .ilike("status", "ativo")
    .not("user_id", "is", null);

  let enviados = 0;
  let semMovimento = 0;

  const inicioHoje = new Date();
  inicioHoje.setHours(0, 0, 0, 0);

  for (const s of sellers ?? []) {
    try {
      const { data, error } = await supabaseAdmin.rpc("fn_seller_relatorio_diario", {
        p_org_id: orgId,
        p_seller_id: s.id,
        p_inicio: inicio,
        p_fim: fim,
      });
      if (error) {
        console.error(`[relatorio-diario] RPC falhou pro seller ${s.id}:`, error.message);
        continue;
      }
      const r = data as RelatorioDiario;
      const temMovimento =
        Number(r.vendas?.qtd ?? 0) > 0 || (r.devolucoes_novas?.length ?? 0) > 0 || (r.devolucoes_concluidas?.length ?? 0) > 0;
      if (!temMovimento) {
        semMovimento += 1;
        continue;
      }

      const userId = s.user_id as string;
      // Trava 1x/dia pros 3 canais: retry manual do cron no mesmo dia não duplica.
      const { data: jaEnviado } = await supabaseAdmin
        .from("notifications")
        .select("id")
        .eq("user_id", userId)
        .eq("tipo", TIPO)
        .gte("criado_em", inicioHoje.toISOString())
        .limit(1)
        .maybeSingle();
      if (jaEnviado) continue;

      const { subject, bodyHtml } = montarEmailDiario(r, rotuloDia);
      await notifyUserEmailRico({ userId, subject, bodyHtml, tipo: TIPO });

      const resumoCurto = montarResumoCurto(r);
      await supabaseAdmin.from("notifications").insert({
        user_id: userId,
        tipo: TIPO,
        titulo: `Seu resumo de ontem — ${rotuloDia}`,
        mensagem: `${resumoCurto}. Relatório completo no seu e-mail.`,
        metadata: { seller_id: s.id },
      });

      if (WHATSAPP_RELATORIO_DIARIO_HABILITADO) {
        await notifyUserWhatsApp({
          userId,
          tipo: TIPO,
          templateName: "dropcore_resumo_diario",
          languageCode: "pt_BR",
          bodyParams: [rotuloDia, resumoCurto],
        });
      }

      enviados += 1;
    } catch (e) {
      console.error(`[relatorio-diario] erro no seller ${s.id}:`, e);
    }
  }

  return { enviados, semMovimento };
}

/** "7 vendas · R$ 412,30 · 1 devolução nova · saldo disponível R$ 987,00" — vai no sino
 * e na variável do template de WhatsApp (sem quebra de linha, limitação da Meta). */
export function montarResumoCurto(r: RelatorioDiario): string {
  const partes = [`${r.vendas.qtd} venda${r.vendas.qtd === 1 ? "" : "s"} · ${BRL.format(Number(r.vendas.total))}`];
  const novas = r.devolucoes_novas?.length ?? 0;
  if (novas > 0) partes.push(novas === 1 ? "1 devolução nova" : `${novas} devoluções novas`);
  const concluidas = r.devolucoes_concluidas?.length ?? 0;
  if (concluidas > 0) partes.push(concluidas === 1 ? "1 devolução concluída" : `${concluidas} devoluções concluídas`);
  if (r.saldo) partes.push(`saldo disponível ${BRL.format(Number(r.saldo.disponivel))}`);
  return partes.join(" · ");
}
