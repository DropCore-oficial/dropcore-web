/**
 * Helpers compartilhados dos relatórios de venda/devolução pros sellers (2026-12-14,
 * formato aprovado pelo Sr Stark na prévia visual). Janelas em BRT (UTC-3 fixo, sem
 * horário de verão desde 2019 — mesmo racional de janelaOntemBrt em
 * notifyAdminsSaudeEnvios.ts); HTML de e-mail só com <table>/inline style (Gmail não
 * suporta flex — regra do shell rico em notifyEmail.ts).
 */
import { escapeHtml } from "@/lib/notifyEmail";

export const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Meia-noite BRT do dia que contém `ms`, como timestamp UTC. */
function meiaNoiteBrtMs(ms: number): number {
  const brt = new Date(ms - BRT_OFFSET_MS);
  return Date.UTC(brt.getUTCFullYear(), brt.getUTCMonth(), brt.getUTCDate(), 3, 0, 0);
}

/** Ontem completo em BRT: [ontem 00:00 BRT, hoje 00:00 BRT). */
export function janelaOntemBrt(): { inicio: string; fim: string } {
  const fim = meiaNoiteBrtMs(Date.now());
  return { inicio: new Date(fim - 24 * 60 * 60 * 1000).toISOString(), fim: new Date(fim).toISOString() };
}

/** Semana passada seg→dom em BRT + a anterior a ela (pro comparativo). O cron roda na
 * segunda; "semana passada" = da segunda retrasada 00:00 até esta segunda 00:00. */
export function janelasSemanaPassadaBrt(): {
  inicio: string; fim: string; prevInicio: string; prevFim: string;
  rotulo: { inicio: Date; fim: Date };
} {
  const hoje0 = meiaNoiteBrtMs(Date.now());
  const diaSemana = new Date(hoje0 - BRT_OFFSET_MS).getUTCDay(); // 0=dom ... 1=seg
  const diasDesdeSegunda = (diaSemana + 6) % 7;
  const estaSegunda = hoje0 - diasDesdeSegunda * 24 * 60 * 60 * 1000;
  const semanaMs = 7 * 24 * 60 * 60 * 1000;
  const inicio = estaSegunda - semanaMs;
  return {
    inicio: new Date(inicio).toISOString(),
    fim: new Date(estaSegunda).toISOString(),
    prevInicio: new Date(inicio - semanaMs).toISOString(),
    prevFim: new Date(inicio).toISOString(),
    rotulo: { inicio: new Date(inicio), fim: new Date(estaSegunda - 24 * 60 * 60 * 1000) },
  };
}

/** "sáb 13/12" no fuso de São Paulo. */
export function diaCurtoBr(d: Date): string {
  const dia = new Intl.DateTimeFormat("pt-BR", { weekday: "short", timeZone: "America/Sao_Paulo" })
    .format(d)
    .replace(".", "");
  const data = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" }).format(d);
  return `${dia} ${data}`;
}

export function dataCurtaBr(d: Date): string {
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" }).format(d);
}

/** "▲ +12%" / "▼ −8%" / "—" (base zero sem anterior = sem comparativo, nunca ∞). */
export function deltaPct(atual: number, anterior: number): string {
  if (!anterior) return "—";
  const pct = Math.round(((atual - anterior) / anterior) * 100);
  if (pct === 0) return "=";
  return pct > 0 ? `▲ +${pct}%` : `▼ −${Math.abs(pct)}%`;
}

/** Linha de KPIs (tabela, Gmail-safe). */
export function kpisHtml(itens: { rotulo: string; valor: string; delta?: string }[]): string {
  const cels = itens
    .map(
      (k) => `<td style="background:#f7faf9;border:1px solid #e5eae7;border-radius:10px;padding:10px 12px;vertical-align:top;">
<span style="font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:.06em;">${escapeHtml(k.rotulo)}</span><br>
<span style="font-size:19px;font-weight:700;color:#111827;">${escapeHtml(k.valor)}</span>${
        k.delta ? `<br><span style="font-size:12px;font-weight:700;color:${k.delta.startsWith("▼") ? "#b4232a" : "#0b7c58"};">${escapeHtml(k.delta)}</span>` : ""
      }</td>`
    )
    .join('<td style="width:8px;"></td>');
  return `<table role="presentation" style="width:100%;border-collapse:separate;margin:0 0 18px;"><tr>${cels}</tr></table>`;
}

export function secTituloHtml(titulo: string): string {
  return `<p style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#0b7c58;margin:20px 0 8px;">${escapeHtml(titulo)}</p>`;
}

export function tabelaHtml(headers: string[], linhas: string[][], alinhamentos?: ("l" | "r")[]): string {
  const th = headers
    .map((h, i) => `<th style="text-align:${alinhamentos?.[i] === "r" ? "right" : "left"};font-size:11px;color:#6b7280;font-weight:600;padding:5px 8px;border-bottom:1px solid #e5e7eb;">${escapeHtml(h)}</th>`)
    .join("");
  const trs = linhas
    .map(
      (l) =>
        `<tr>${l
          .map((c, i) => `<td style="text-align:${alinhamentos?.[i] === "r" ? "right" : "left"};padding:6px 8px;border-bottom:1px solid #f1f3f2;font-size:13px;color:#111827;">${c}</td>`)
          .join("")}</tr>`
    )
    .join("");
  return `<table role="presentation" style="width:100%;border-collapse:collapse;">${headers.length ? `<tr>${th}</tr>` : ""}${trs}</table>`;
}

export function ctaHtml(url: string, rotulo: string): string {
  return `<a href="${url}" style="display:inline-block;margin-top:20px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:8px;padding:11px 22px;font-size:13.5px;font-weight:600;">${escapeHtml(rotulo)}</a>`;
}

export function insightHtml(texto: string): string {
  return `<div style="font-size:12px;color:#6b7280;background:#f7faf9;border-left:3px solid #10b981;padding:8px 12px;margin-top:16px;border-radius:0 8px 8px 0;">💡 ${escapeHtml(texto)}</div>`;
}
