/**
 * GET/POST /api/webhooks/whatsapp — webhook da API oficial do WhatsApp (Meta Graph API).
 * Configure esta URL no App Dashboard (Meta for Developers), campo `messages`.
 *
 * GET: handshake de verificação (hub.mode/hub.verify_token/hub.challenge).
 * POST: eventos de status de entrega (sent/delivered/read/failed), assinados via
 * x-hub-signature-256 (HMAC-SHA256 do corpo bruto inteiro — ver lib/whatsappWebhookSignature.ts).
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { verifyWhatsAppWebhookSignature } from "@/lib/whatsappWebhookSignature";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  const verifyToken = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim();
  if (mode === "subscribe" && verifyToken && token === verifyToken && challenge) {
    return new NextResponse(challenge, { status: 200 });
  }

  return NextResponse.json({ error: "Verificação falhou." }, { status: 403 });
}

type WhatsAppStatusErro = {
  code?: number;
  title?: string;
  message?: string;
  error_data?: { details?: string };
};

type WhatsAppStatusEntry = {
  entry?: {
    changes?: {
      value?: {
        statuses?: { id?: string; status?: string; errors?: WhatsAppStatusErro[] }[];
      };
    }[];
  }[];
};

/** "131042 — Business eligibility payment issue (detalhe...)" — incidente 14-15/12: o
 * canal caiu 2 dias por cartão recusado e ninguém soube o motivo porque este array era
 * descartado. */
function formatarErroStatus(errors: WhatsAppStatusErro[] | undefined): string | null {
  const e = errors?.[0];
  if (!e) return null;
  const partes = [e.code != null ? String(e.code) : null, e.title ?? e.message ?? null].filter(Boolean);
  const detalhe = e.error_data?.details;
  const texto = `${partes.join(" — ")}${detalhe ? ` (${detalhe})` : ""}`.trim();
  return texto ? texto.slice(0, 500) : null;
}

export async function POST(req: Request) {
  try {
    const rawBody = await req.text();

    const appSecret = process.env.WHATSAPP_APP_SECRET?.trim();
    if (appSecret) {
      const ok = verifyWhatsAppWebhookSignature({
        signatureHeader: req.headers.get("x-hub-signature-256"),
        rawBody,
        appSecret,
      });
      if (!ok) {
        console.warn("[webhook whatsapp] assinatura inválida ou ausente");
        return NextResponse.json({ received: true }, { status: 200 });
      }
    } else if (process.env.VERCEL_ENV === "production") {
      console.warn(
        "[webhook whatsapp] WHATSAPP_APP_SECRET ausente em produção — configure no App Dashboard e na Vercel",
      );
    }

    let body: WhatsAppStatusEntry;
    try {
      body = rawBody ? (JSON.parse(rawBody) as WhatsAppStatusEntry) : {};
    } catch {
      return NextResponse.json({ received: true }, { status: 200 });
    }

    const statuses = (body.entry ?? []).flatMap((entry) =>
      (entry.changes ?? []).flatMap((change) => change.value?.statuses ?? []),
    );

    for (const status of statuses) {
      if (!status.id || !status.status) continue;
      const { error } = await supabaseAdmin.rpc("fn_whatsapp_mensagem_atualizar_status", {
        p_wa_message_id: status.id,
        p_status: status.status,
        p_erro: formatarErroStatus(status.errors),
      });
      if (error) console.error("[webhook whatsapp] falha ao atualizar status:", error.message);
    }

    return NextResponse.json({ received: true });
  } catch (e: unknown) {
    console.error("[webhook whatsapp]", e);
    return NextResponse.json({ received: true }, { status: 200 });
  }
}
