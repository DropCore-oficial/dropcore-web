/**
 * Badge de prazo de despacho ("Despachar até SEX 18/12 · 23:59") — fonte única pras
 * telas de pedidos do fornecedor e fila de despacho do CD (pedido do Sr Stark
 * 2026-12-17, junto com o carimbo na etiqueta impressa — ver etiquetaInfoPagePdf.ts).
 * Âmbar dentro do prazo (mesma combinação do status "enviado"), vermelho vencido.
 * Client-safe: sem pdf-lib/supabase — só formatação e classes.
 */
import { AMBER_PREMIUM_TEXT_PRIMARY } from "@/lib/amberPremium";
import { cn } from "@/lib/utils";

export const PRAZO_DESPACHO_BADGE_CLASS = cn(AMBER_PREMIUM_TEXT_PRIMARY, "bg-[#fffbeb] dark:bg-amber-950/50");
export const PRAZO_DESPACHO_VENCIDO_BADGE_CLASS = "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300";

const DIAS_SEMANA_PRAZO = ["DOM", "SEG", "TER", "QUA", "QUI", "SEX", "SÁB"] as const;

/** "SEX 18/12 · 23:59" em BRT — null se a data for inválida/ausente. */
export function formatPrazoDespacho(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const partes = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? "";
  const diaSemana = DIAS_SEMANA_PRAZO[new Date(d.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" })).getDay()];
  const hora = get("hour") === "24" ? "00" : get("hour");
  return `${diaSemana} ${get("day")}/${get("month")} · ${hora}:${get("minute")}`;
}

/** Prazo já passou? (comparação direta em UTC — o instante não depende de fuso) */
export function prazoDespachoVencido(iso: string): boolean {
  return new Date(iso).getTime() < Date.now();
}
