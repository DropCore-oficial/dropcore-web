/**
 * Liberação antecipada de troca de fornecedor concedida pelo admin → avisa o SELLER por
 * sino + e-mail + WhatsApp (template `dropcore_liberacao_antecipada`, texto aprovado pelo
 * Sr Stark em 2026-12-17 — parte da retomada dos alertas que nunca dispararam; antes era
 * só e-mail). Evento raríssimo (0 liberações na história até a criação), mensagem
 * individual não fere a regra de resumo agrupado. Falha aqui nunca derruba o PATCH do
 * admin que concedeu a liberação.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserEmail } from "@/lib/notifyEmail";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";

const TIPO = "liberacao_antecipada" as const;

export async function notifySellerLiberacaoAntecipada(params: {
  userId: string;
  sellerNome: string;
  diasJanela: number;
}): Promise<void> {
  const titulo = "Liberação antecipada concedida";
  const mensagem = `Você foi liberado para trocar ou desvincular do fornecedor atual. Você tem ${params.diasJanela} dias para escolher — se não agir nesse prazo, o vínculo atual será renovado automaticamente.`;

  try {
    await supabaseAdmin.from("notifications").insert({
      user_id: params.userId,
      tipo: TIPO,
      titulo,
      mensagem,
    });
  } catch (e: unknown) {
    console.error("[notifySellerLiberacaoAntecipada] sino:", e);
  }

  try {
    await notifyUserEmail({
      userId: params.userId,
      subject: "Você já pode trocar de fornecedor",
      titulo,
      mensagem,
    });
  } catch (e: unknown) {
    console.error("[notifySellerLiberacaoAntecipada] e-mail:", e);
  }

  try {
    await notifyUserWhatsApp({
      userId: params.userId,
      tipo: TIPO,
      templateName: "dropcore_liberacao_antecipada",
      languageCode: "pt_BR",
      bodyParams: [params.sellerNome, String(params.diasJanela)],
    });
  } catch (e: unknown) {
    console.error("[notifySellerLiberacaoAntecipada] whatsapp:", e);
  }
}
