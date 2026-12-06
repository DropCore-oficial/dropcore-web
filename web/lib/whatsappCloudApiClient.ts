/**
 * Cliente fino da API oficial do WhatsApp (Meta Graph API) — não BSP (Twilio etc.). Só sabe
 * mandar mensagem de TEMPLATE pré-aprovado: mensagem iniciada pela empresa fora da janela de
 * 24h de resposta do cliente exige template (política da Meta), nunca texto livre proativo.
 * Versão da API fixada (nunca "latest" — a Meta depreca versões antigas sem aviso prévio
 * dentro do app).
 */
const GRAPH_API_VERSION = "v21.0";

function getAccessToken(): string {
  return process.env.WHATSAPP_ACCESS_TOKEN?.trim() ?? "";
}

function getPhoneNumberId(): string {
  return process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ?? "";
}

/** Sem isso, envio de WhatsApp falha silenciosamente — mesmo padrão de `resendConfigured`. */
export const whatsappCloudApiConfigured = Boolean(getAccessToken() && getPhoneNumberId());

if (process.env.NODE_ENV === "development" && !whatsappCloudApiConfigured) {
  console.warn(
    "[whatsappCloudApiClient] WHATSAPP_ACCESS_TOKEN/WHATSAPP_PHONE_NUMBER_ID ausentes em .env.local. Envio de WhatsApp vai falhar no localhost.",
  );
}

export type WhatsAppTemplateMessageResult =
  | { ok: true; waMessageId: string }
  | { ok: false; error: string };

/**
 * Manda 1 mensagem de template com variáveis posicionais no corpo (`{{1}}`, `{{2}}`...).
 * `languageCode` é o código configurado na aprovação do template na Meta (ex. "pt_BR").
 */
export async function sendWhatsAppTemplateMessage(params: {
  toE164: string;
  templateName: string;
  languageCode: string;
  bodyParams: string[];
}): Promise<WhatsAppTemplateMessageResult> {
  if (!whatsappCloudApiConfigured) {
    return { ok: false, error: "WhatsApp Cloud API não configurado (env ausente)." };
  }

  const to = params.toE164.replace(/^\+/, "");
  const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${getPhoneNumberId()}/messages`;

  const body = {
    messaging_product: "whatsapp",
    to,
    type: "template",
    template: {
      name: params.templateName,
      language: { code: params.languageCode },
      components:
        params.bodyParams.length > 0
          ? [
              {
                type: "body",
                parameters: params.bodyParams.map((text) => ({ type: "text", text })),
              },
            ]
          : undefined,
    },
  };

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getAccessToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro de rede desconhecido";
    return { ok: false, error: `Falha de rede ao chamar Graph API: ${msg}` };
  }

  const json = (await res.json().catch(() => null)) as
    | { messages?: { id?: string }[]; error?: { message?: string } }
    | null;

  if (!res.ok || !json) {
    const apiError = json?.error?.message ?? `HTTP ${res.status}`;
    return { ok: false, error: `Graph API rejeitou o envio: ${apiError}` };
  }

  const waMessageId = json.messages?.[0]?.id;
  if (!waMessageId) {
    return { ok: false, error: "Graph API respondeu OK sem message id." };
  }

  return { ok: true, waMessageId };
}
