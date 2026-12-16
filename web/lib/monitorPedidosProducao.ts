/**
 * Vigia de produção do fluxo de pedidos (2026-12-16) — fecha os 2 últimos furos da pauta
 * "alerta de erro de produção no celular" (3 incidentes reais: 21/11 pedidos cancelados
 * silenciosamente por 18h; 23/11 ingestão do ML morta por 23h; 24/11 oversell). Roda no
 * cron HORÁRIO de alertas (alertas-envio-falhas), avisa admins por sino + WhatsApp
 * (dropcore_alerta) + e-mail, agrupado, com trava anti-rajada de 6h por tipo.
 *
 * 1. CANCELAMENTOS EM RAJADA: 3+ pedidos cancelados/erro_saldo na última hora = anomalia
 *    (volume normal: ~0,65 cancelamento/DIA). É o detector do incidente de 21/11 — lá os
 *    pedidos ERAM criados e cancelados em seguida, então "zero pedido novo" nunca pegaria.
 * 2. ZERO PEDIDO NOVO HÁ 20h+: detector genérico de ingestão morta (incidente de 23/11).
 *    Calibrado pro volume atual (~6 pedidos/dia concentrados 9h-23h BRT): seca de 20h tem
 *    ~1,8% de chance natural (~1 falso alarme a cada 2 meses). Volume cresceu → apertar
 *    JANELA_ZERO_PEDIDOS_HORAS.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";
import { notifyUserEmail } from "@/lib/notifyEmail";

const JANELA_ZERO_PEDIDOS_HORAS = 20;
const LIMIAR_CANCELAMENTOS_HORA = 3;
const TRAVA_HORAS = 6;
const ADMIN_URL = "https://www.dropcore.com.br/admin/pedidos";

export const TIPO_CANCELAMENTOS = "producao_cancelamentos_alerta";
export const TIPO_ZERO_PEDIDOS = "producao_zero_pedidos_alerta";

/** null = tudo normal (abaixo do limiar). */
export function montarAlertaCancelamentos(porMotivo: { motivo: string; qtd: number }[]): string | null {
  const total = porMotivo.reduce((acc, m) => acc + m.qtd, 0);
  if (total < LIMIAR_CANCELAMENTOS_HORA) return null;
  const grupos = porMotivo
    .slice(0, 4)
    .map((m) => `${m.motivo} ×${m.qtd}`)
    .join("; ");
  return (
    `🚨 ${total} pedidos cancelados/com erro na última hora (${grupos}) — volume muito acima do normal, ` +
    `pode ser falha de produção (tipo o incidente de 21/11). Conferir: ${ADMIN_URL}`
  );
}

/** null = tudo normal (teve pedido dentro da janela). */
export function montarAlertaZeroPedidos(
  ultimoPedidoIso: string | null | undefined,
  agoraMs: number = Date.now(),
  janelaHoras: number = JANELA_ZERO_PEDIDOS_HORAS
): string | null {
  if (!ultimoPedidoIso) return null; // sem nenhum pedido na base = ambiente novo, não alarma
  const ultimoMs = new Date(ultimoPedidoIso).getTime();
  if (Number.isNaN(ultimoMs)) return null;
  const gapHoras = Math.floor((agoraMs - ultimoMs) / 3_600_000);
  if (gapHoras < janelaHoras) return null;
  const ultimoBrt = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  }).format(new Date(ultimoMs));
  return (
    `🚨 NENHUM pedido novo há ${gapHoras}h (último: ${ultimoBrt}) — pode ser ingestão do ML parada ` +
    `(tipo o incidente de 23/11, 23h sem pedido). Conferir: ${ADMIN_URL}`
  );
}

async function adminsDaPlataforma(): Promise<{ todos: string[]; comTelefone: string[] }> {
  const { data } = await supabaseAdmin
    .from("org_members")
    .select("user_id, telefone")
    .in("role_base", ["owner", "admin"])
    .is("fornecedor_id", null)
    .is("seller_id", null);
  const rows = data ?? [];
  return {
    todos: [...new Set(rows.map((a) => a.user_id as string).filter(Boolean))],
    comTelefone: [...new Set(rows.filter((a) => a.telefone).map((a) => a.user_id as string).filter(Boolean))],
  };
}

/** Sino + WhatsApp + e-mail pros admins, com trava de 6h por tipo (incidente em curso
 * re-alerta a cada 6h, não a cada hora). */
async function alertarAdmins(tipo: string, titulo: string, texto: string): Promise<void> {
  const { todos, comTelefone } = await adminsDaPlataforma();
  const limiteTrava = Date.now() - TRAVA_HORAS * 3_600_000;

  for (const userId of todos) {
    const { data: ultimo } = await supabaseAdmin.rpc("fn_whatsapp_ultimo_envio", {
      p_user_id: userId,
      p_tipo: tipo,
    });
    if (ultimo && new Date(ultimo as string).getTime() >= limiteTrava) continue;

    await supabaseAdmin.from("notifications").insert({
      user_id: userId,
      tipo,
      titulo,
      mensagem: texto,
      metadata: {},
    });
    await notifyUserEmail({
      userId,
      subject: `🚨 DropCore: ${titulo}`,
      titulo,
      mensagem: texto,
      ctaUrl: ADMIN_URL,
      ctaLabel: "Abrir pedidos",
      tipo,
    });
    if (comTelefone.includes(userId)) {
      await notifyUserWhatsApp({
        userId,
        tipo,
        templateName: "dropcore_alerta",
        languageCode: "pt_BR",
        bodyParams: [texto],
      });
    }
  }
}

export async function monitorarPedidosProducao(): Promise<{ cancelamentos: boolean; zeroPedidos: boolean }> {
  let alertouCancelamentos = false;
  let alertouZero = false;

  try {
    const desde = new Date(Date.now() - 3_600_000).toISOString();
    const { data: cancelados } = await supabaseAdmin
      .from("pedidos")
      .select("cancelado_motivo, status")
      .in("status", ["cancelado", "erro_saldo"])
      .eq("e_teste", false)
      .gte("atualizado_em", desde);

    const porMotivo = new Map<string, number>();
    for (const p of cancelados ?? []) {
      const motivo = p.status === "erro_saldo" ? "erro_saldo" : ((p.cancelado_motivo as string | null) ?? "sem motivo");
      porMotivo.set(motivo, (porMotivo.get(motivo) ?? 0) + 1);
    }
    const texto = montarAlertaCancelamentos([...porMotivo.entries()].map(([motivo, qtd]) => ({ motivo, qtd })));
    if (texto) {
      await alertarAdmins(TIPO_CANCELAMENTOS, "Cancelamentos em rajada", texto);
      alertouCancelamentos = true;
    }
  } catch (e) {
    console.error("[monitorPedidosProducao] cancelamentos:", e);
  }

  try {
    const { data: ultimo } = await supabaseAdmin
      .from("pedidos")
      .select("criado_em")
      .eq("e_teste", false)
      .order("criado_em", { ascending: false })
      .limit(1)
      .maybeSingle();
    const texto = montarAlertaZeroPedidos((ultimo as { criado_em?: string } | null)?.criado_em);
    if (texto) {
      await alertarAdmins(TIPO_ZERO_PEDIDOS, "Nenhum pedido novo há muitas horas", texto);
      alertouZero = true;
    }
  } catch (e) {
    console.error("[monitorPedidosProducao] zero pedidos:", e);
  }

  return { cancelamentos: alertouCancelamentos, zeroPedidos: alertouZero };
}
