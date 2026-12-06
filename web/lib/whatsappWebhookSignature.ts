import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Valida `x-hub-signature-256` da Meta (Graph API webhooks). Diferente do Mercado Pago
 * (que assina um manifest textual construído a partir de id/ts — ver
 * lib/mercadoPagoWebhookSignature.ts): aqui a Meta assina o CORPO BRUTO inteiro do POST via
 * HMAC-SHA256 com o App Secret, formato do header `sha256=<hex>`. Doc: Meta for Developers →
 * Webhooks → Validating Payloads.
 */
export function verifyWhatsAppWebhookSignature(opts: {
  signatureHeader: string | null;
  rawBody: string;
  appSecret: string;
}): boolean {
  const secret = opts.appSecret.trim();
  const header = opts.signatureHeader?.trim();
  if (!secret || !header) return false;

  const prefix = "sha256=";
  if (!header.startsWith(prefix)) return false;
  const received = header.slice(prefix.length);

  const expected = createHmac("sha256", secret).update(opts.rawBody, "utf8").digest("hex");

  try {
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(received, "utf8");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
