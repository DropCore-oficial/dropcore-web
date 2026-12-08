/**
 * Espelho por WhatsApp de notificações já geradas pelo sistema (tabela `notifications`) —
 * mesma filosofia de lib/notifyEmail.ts: não decide regra de negócio, só envia o que o
 * chamador já calculou, e falha aqui nunca derruba o fluxo principal (cron, webhook etc.).
 * Mesmo critério do e-mail: existe telefone cadastrado (seller/fornecedor no cadastro,
 * admin/colaborador em "Meus dados") = manda, sem opt-in separado (pedido explícito do Sr
 * Stark, 2026-12-04: "igual funciona hoje o e-mail, porém via WhatsApp" — telefone já
 * coletado é a autorização, não precisa de 2º passo de consentimento).
 *
 * Diferente do e-mail: mensagem proativa da empresa exige TEMPLATE pré-aprovado pela Meta
 * (sem texto livre), por isso a assinatura recebe `templateName`/`bodyParams` em vez de
 * `titulo`/`mensagem`.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { normalizeWhatsAppPhoneBR } from "@/lib/whatsappPhoneNormalize";
import { sendWhatsAppTemplateMessage, whatsappCloudApiConfigured } from "@/lib/whatsappCloudApiClient";

/** Resultado honesto do envio: quem marca "já avisei" (ex. cadência de mensalidade) só
 * pode marcar quando `enviado` é true — pulado em silêncio (sem telefone) ou falha na Meta
 * NÃO contam como aviso (bug 2026-12-08: seller marcado como cobrado sem receber nada). */
export async function notifyUserWhatsApp(params: {
  userId: string;
  tipo: string;
  templateName: string;
  languageCode: string;
  bodyParams: string[];
  notificationId?: string;
}): Promise<{ enviado: boolean }> {
  if (!whatsappCloudApiConfigured) return { enviado: false };

  try {
    const { data: destinatario, error } = await supabaseAdmin.rpc("fn_whatsapp_destinatario_por_user_id", {
      p_user_id: params.userId,
    });
    if (error) {
      console.error("[notifyUserWhatsApp] falha ao resolver destinatário:", error.message);
      return { enviado: false };
    }

    const row = Array.isArray(destinatario) ? destinatario[0] : null;
    const telefoneE164 = normalizeWhatsAppPhoneBR(row?.telefone);
    if (!telefoneE164) {
      console.error("[notifyUserWhatsApp] destinatário sem telefone, envio pulado:", params.tipo, params.userId);
      return { enviado: false };
    }

    const resultado = await sendWhatsAppTemplateMessage({
      toE164: telefoneE164,
      templateName: params.templateName,
      languageCode: params.languageCode,
      bodyParams: params.bodyParams,
    });

    await supabaseAdmin.rpc("fn_whatsapp_mensagem_registrar", {
      p_user_id: params.userId,
      p_tipo: params.tipo,
      p_template_name: params.templateName,
      p_telefone_e164: telefoneE164,
      p_notification_id: params.notificationId ?? null,
      p_wa_message_id: resultado.ok ? resultado.waMessageId : null,
      p_status: resultado.ok ? "enviado" : "falhou",
      p_erro: resultado.ok ? null : resultado.error,
    });

    if (!resultado.ok) {
      console.error("[notifyUserWhatsApp] falha ao enviar:", params.templateName, resultado.error);
    }
    return { enviado: resultado.ok };
  } catch (e: unknown) {
    console.error("[notifyUserWhatsApp] erro inesperado:", params.templateName, e);
    return { enviado: false };
  }
}
