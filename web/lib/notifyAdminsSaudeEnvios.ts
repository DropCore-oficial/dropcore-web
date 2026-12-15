/**
 * Observabilidade dos avisos (pacote 2026-12-08, textos aprovados pelo Sr Stark):
 * 1) `whatsappAlertaEnvioFalhasAdmins` — cron horário: se algum envio (WhatsApp ou
 *    e-mail) registrou falha na última hora, o admin recebe NA HORA, agrupado (nunca
 *    1 mensagem por falha). Pega "template reprovou de novo", Resend fora etc.
 * 2) `whatsappSaudeDiariaAdmins` — placar diário 8h, SEMPRE enviado: além de mostrar o
 *    sistema respirando, é o canário — se o placar não chegar, o próprio canal de aviso
 *    caiu. Ambos usam o template genérico `dropcore_alerta` (texto na variável, sem
 *    quebra de linha — limitação da Meta).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";
import { notifyUserEmail } from "@/lib/notifyEmail";

const ADMIN_URL = "https://www.dropcore.com.br/admin";

type FalhaJanela = { canal: string; tipo: string; erro: string; qtd: number };

/** Owners/admins sem vínculo a seller/fornecedor, com telefone — mesmo público dos
 * resumos de pedidos travados/inadimplentes. */
async function adminsComTelefone(): Promise<string[]> {
  const { data } = await supabaseAdmin
    .from("org_members")
    .select("user_id")
    .in("role_base", ["owner", "admin"])
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .not("telefone", "is", null);
  return Array.from(new Set((data ?? []).map((a) => a.user_id as string)));
}

function encurtaErro(erro: string): string {
  const limpo = erro.replace(/\s+/g, " ").trim();
  return limpo.length > 80 ? `${limpo.slice(0, 77)}...` : limpo;
}

/** Alerta horário de falha de envio — agrupado por canal/tipo/erro. */
export async function whatsappAlertaEnvioFalhasAdmins(): Promise<number> {
  const desde = new Date(Date.now() - 65 * 60 * 1000).toISOString();
  const { data, error } = await supabaseAdmin.rpc("fn_envios_falhas_janela", { p_desde: desde });
  if (error) {
    console.error("[notifyAdminsSaudeEnvios] fn_envios_falhas_janela:", error.message);
    return 0;
  }

  const falhas = (data ?? []) as FalhaJanela[];
  if (!falhas.length) return 0;

  const total = falhas.reduce((acc, f) => acc + Number(f.qtd), 0);
  const MAX_GRUPOS = 3;
  const grupos = falhas
    .slice(0, MAX_GRUPOS)
    .map((f) => `${f.canal === "whatsapp" ? "WhatsApp" : "E-mail"} ${f.tipo} ×${f.qtd} (${encurtaErro(f.erro)})`)
    .join("; ");
  const sufixo = falhas.length > MAX_GRUPOS ? `; e mais ${falhas.length - MAX_GRUPOS} grupos` : "";

  const texto =
    `⚠️ ${total} envio${total > 1 ? "s" : ""} de aviso falhou${total > 1 ? "ram" : ""} na última hora — ` +
    `${grupos}${sufixo}. Conferir: ${ADMIN_URL}`;

  const admins = await adminsComTelefone();
  let enviados = 0;
  for (const userId of admins) {
    // Trava anti-rajada: no máximo 1 alerta de falhas a cada 55 min por admin (o cron é
    // horário; isso só protege contra re-execução manual na mesma janela).
    const { data: ultimo } = await supabaseAdmin.rpc("fn_whatsapp_ultimo_envio", {
      p_user_id: userId,
      p_tipo: "envio_falhas_alerta",
    });
    if (ultimo && Date.now() - new Date(ultimo as string).getTime() < 55 * 60 * 1000) continue;

    const { enviado } = await notifyUserWhatsApp({
      userId,
      tipo: "envio_falhas_alerta",
      templateName: "dropcore_alerta",
      languageCode: "pt_BR",
      bodyParams: [texto],
    });
    if (enviado) enviados += 1;

    // E-mail de reserva SEMPRE junto — incidente 14-15/12: o canal WhatsApp inteiro caiu
    // (cartão recusado na Meta) e este alerta, que avisaria da queda, ia SÓ pelo próprio
    // canal caído. O aviso de canal quebrado não pode depender do canal quebrado.
    await notifyUserEmail({
      userId,
      subject: "⚠️ DropCore: envios de aviso falhando",
      titulo: "Envios de aviso falhando na última hora",
      mensagem: texto,
      ctaUrl: ADMIN_URL,
      ctaLabel: "Abrir painel admin",
      tipo: "envio_falhas_alerta",
    });
  }
  return enviados;
}

/** Janela "ontem" em BRT (UTC-3 fixo, sem horário de verão desde 2019). */
function janelaOntemBrt(): { desde: string; ate: string } {
  const agoraBrtMs = Date.now() - 3 * 60 * 60 * 1000;
  const hojeBrt = new Date(agoraBrtMs);
  const ate = Date.UTC(hojeBrt.getUTCFullYear(), hojeBrt.getUTCMonth(), hojeBrt.getUTCDate(), 3, 0, 0);
  const desde = ate - 24 * 60 * 60 * 1000;
  return { desde: new Date(desde).toISOString(), ate: new Date(ate).toISOString() };
}

/** Placar diário de saúde dos envios — sempre sai, mesmo com tudo zerado/OK. */
export async function whatsappSaudeDiariaAdmins(): Promise<void> {
  const { desde, ate } = janelaOntemBrt();
  const { data, error } = await supabaseAdmin.rpc("fn_envios_saude_resumo", {
    p_desde: desde,
    p_ate: ate,
  });
  if (error) {
    console.error("[notifyAdminsSaudeEnvios] fn_envios_saude_resumo:", error.message);
    return;
  }

  const r = (Array.isArray(data) ? data[0] : data) as
    | {
        wa_total: number;
        wa_entregues: number;
        wa_pendentes: number;
        wa_falhas: number;
        emails_total: number;
        emails_falhas: number;
        sinos: number;
      }
    | undefined;
  if (!r) return;

  const falhas = Number(r.wa_falhas) + Number(r.emails_falhas);
  const cauda =
    falhas > 0
      ? `⚠️ atenção: ${falhas} falha${falhas > 1 ? "s" : ""} ontem — veja os alertas.`
      : "Sistema de avisos operando ✅";
  const texto =
    `📬 DropCore ontem: ${r.wa_total} WhatsApp (${r.wa_entregues} entregues, ${r.wa_pendentes} pendentes, ` +
    `${r.wa_falhas} falhas) · ${r.emails_total} e-mails (${r.emails_falhas} falhas) · ${r.sinos} sinos. ${cauda}`;

  const inicioHoje = new Date();
  inicioHoje.setHours(0, 0, 0, 0);

  const admins = await adminsComTelefone();
  for (const userId of admins) {
    const { data: ultimo } = await supabaseAdmin.rpc("fn_whatsapp_ultimo_envio", {
      p_user_id: userId,
      p_tipo: "saude_diaria",
    });
    if (ultimo && new Date(ultimo as string) >= inicioHoje) continue;

    await notifyUserWhatsApp({
      userId,
      tipo: "saude_diaria",
      templateName: "dropcore_alerta",
      languageCode: "pt_BR",
      bodyParams: [texto],
    });
  }
}
