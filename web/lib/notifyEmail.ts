/**
 * Espelho por e-mail de notificações já geradas pelo sistema (tabela `notifications`).
 * Não decide regra de negócio — só formata e envia o que o chamador já calculou.
 * Falha de e-mail nunca deve derrubar o fluxo principal (webhook PIX, cron, etc.):
 * todo erro aqui é logado e engolido.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { resendConfigured, sendEmail } from "@/lib/resend";
import { LOGO_GREEN_HEX, PRIMARY_ACTION_BLUE_HEX } from "@/lib/dropcorePalette";

async function getUserEmail(userId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
  if (error || !data?.user?.email) return null;
  return data.user.email;
}

/** Neutraliza HTML — titulo/mensagem/ctaLabel podem carregar texto livre de fornecedor/seller. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderEmailHtml(params: { titulo: string; mensagem: string; ctaUrl?: string; ctaLabel?: string }): string {
  const titulo = escapeHtml(params.titulo);
  const mensagem = escapeHtml(params.mensagem).replace(/\n/g, "<br>");
  const ctaLabel = params.ctaLabel ? escapeHtml(params.ctaLabel) : undefined;
  const cta =
    params.ctaUrl && ctaLabel
      ? `<a href="${params.ctaUrl}" style="display:inline-block;margin-top:20px;padding:12px 24px;background:${PRIMARY_ACTION_BLUE_HEX};color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:14px;">${ctaLabel}</a>`
      : "";

  return `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#ffffff;color:#111827;">
  <div style="font-size:20px;font-weight:700;color:${LOGO_GREEN_HEX};margin-bottom:24px;">DropCore</div>
  <h1 style="font-size:17px;font-weight:600;margin:0 0 12px;">${titulo}</h1>
  <p style="font-size:14px;line-height:1.6;color:#374151;margin:0;">${mensagem}</p>
  ${cta}
  <p style="font-size:12px;color:#9ca3af;margin-top:32px;">Você recebeu este e-mail porque tem uma conta no DropCore.</p>
</div>`;
}

/** Registro em email_logs (via RPC, regra 9) — e-mail era o único canal sem rastro no
 * banco (decisão 2026-12-08); falha do log é engolida, nunca derruba o envio. */
async function registrarEmailLog(params: {
  userId: string;
  tipo: string;
  assunto: string;
  destinatario: string;
  status: "enviado" | "falhou";
  erro: string | null;
}): Promise<void> {
  const { error } = await supabaseAdmin.rpc("fn_email_log_registrar", {
    p_user_id: params.userId,
    p_tipo: params.tipo,
    p_assunto: params.assunto,
    p_destinatario: params.destinatario,
    p_status: params.status,
    p_erro: params.erro,
  });
  if (error) console.error("[notifyEmail] falha ao registrar email_log:", error.message);
}

/** Shell premium dos e-mails ricos (relatórios): faixa escura com a marca + corpo branco
 * em card, fundo cinza. Gmail não suporta flex/animação — todo layout interno do
 * `bodyHtml` deve usar `<table>`/inline style. O chamador é responsável por escapar
 * texto livre com `escapeHtml` antes de interpolar. */
function renderEmailShellRico(bodyHtml: string): string {
  // Header = símbolo (PNG — e-mail não renderiza SVG) + wordmark em TEXTO bold, mesmo DNA
  // do DropCoreLogo.tsx do app (Inter 700, Drop #ededed + Core #22C55E). Trocou a imagem
  // horizontal em 2026-12-14: o PNG tinha traço fino ("não está em negrito" — Sr Stark) e
  // imagem some quando o Gmail bloqueia imagens; texto segura a marca sempre. alt do
  // símbolo fica vazio DE PROPÓSITO — com imagem bloqueada, o wordmark ao lado já diz
  // "DropCore" (alt preenchido duplicaria).
  return `<div style="background:#f3f4f6;padding:24px 12px;">
  <div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:520px;margin:0 auto;">
    <div style="background:#000000;border-radius:14px 14px 0 0;padding:16px 24px;">
      <table role="presentation" style="border-collapse:collapse;"><tr>
        <td style="vertical-align:middle;padding-right:10px;"><img src="https://www.dropcore.com.br/brand/dropcore-symbol-dark.png?v=2" alt="" width="32" height="32" style="display:block;border:0;" /></td>
        <td style="vertical-align:middle;font-family:Inter,-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-weight:700;font-size:21px;letter-spacing:-0.02em;line-height:1;"><span style="color:#ededed;">Drop</span><span style="color:#22C55E;">Core</span></td>
      </tr></table>
    </div>
    <div style="background:#ffffff;border-radius:0 0 14px 14px;padding:24px;color:#111827;">
      ${bodyHtml}
      <p style="font-size:11px;color:#9ca3af;margin:28px 0 0;">Você recebeu este e-mail porque tem uma conta no DropCore.</p>
    </div>
  </div>
</div>`;
}

/** Igual ao notifyUserEmail, mas com corpo HTML rico montado pelo chamador (relatórios
 * com cards/valores em destaque) dentro do shell padrão da marca. */
export async function notifyUserEmailRico(params: {
  userId: string;
  subject: string;
  bodyHtml: string;
  tipo?: string;
}): Promise<void> {
  if (!resendConfigured) return;
  const tipo = params.tipo ?? "generico";
  let destinatario = "";
  try {
    const email = await getUserEmail(params.userId);
    if (!email) return;
    destinatario = email;
    await sendEmail({ to: email, subject: params.subject, html: renderEmailShellRico(params.bodyHtml) });
    await registrarEmailLog({ userId: params.userId, tipo, assunto: params.subject, destinatario, status: "enviado", erro: null });
  } catch (e: unknown) {
    console.error("[notifyEmail] falha ao enviar (rico):", params.subject, e);
    await registrarEmailLog({
      userId: params.userId,
      tipo,
      assunto: params.subject,
      destinatario,
      status: "falhou",
      erro: e instanceof Error ? e.message.slice(0, 500) : "erro desconhecido",
    });
  }
}

/** Envia por e-mail o espelho de uma notificação já decidida pelo chamador, pro dono do user_id. */
export async function notifyUserEmail(params: {
  userId: string;
  subject: string;
  titulo: string;
  mensagem: string;
  ctaUrl?: string;
  ctaLabel?: string;
  /** Slug do alerta (ex. "credito_expira_30d") — vai pro email_logs e pro placar diário. */
  tipo?: string;
}): Promise<void> {
  if (!resendConfigured) return;
  const tipo = params.tipo ?? "generico";
  let destinatario = "";
  try {
    const email = await getUserEmail(params.userId);
    if (!email) return;
    destinatario = email;
    await sendEmail({
      to: email,
      subject: params.subject,
      html: renderEmailHtml(params),
    });
    await registrarEmailLog({
      userId: params.userId,
      tipo,
      assunto: params.subject,
      destinatario,
      status: "enviado",
      erro: null,
    });
  } catch (e: unknown) {
    console.error("[notifyEmail] falha ao enviar:", params.subject, e);
    await registrarEmailLog({
      userId: params.userId,
      tipo,
      assunto: params.subject,
      destinatario,
      status: "falhou",
      erro: e instanceof Error ? e.message.slice(0, 500) : "erro desconhecido",
    });
  }
}
