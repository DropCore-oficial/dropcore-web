import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyWhatsAppWebhookSignature } from "@/lib/whatsappWebhookSignature";

describe("verifyWhatsAppWebhookSignature", () => {
  it("valida assinatura HMAC do corpo bruto inteiro", () => {
    const secret = "meta-app-secret-test";
    const rawBody = JSON.stringify({ entry: [{ id: "123" }] });
    const sig = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");

    expect(
      verifyWhatsAppWebhookSignature({
        signatureHeader: `sha256=${sig}`,
        rawBody,
        appSecret: secret,
      }),
    ).toBe(true);
  });

  it("rejeita assinatura incorreta", () => {
    expect(
      verifyWhatsAppWebhookSignature({
        signatureHeader: "sha256=deadbeef",
        rawBody: "{}",
        appSecret: "secret",
      }),
    ).toBe(false);
  });

  it("rejeita quando o corpo muda (mesma assinatura antiga)", () => {
    const secret = "meta-app-secret-test";
    const sig = createHmac("sha256", secret).update("{}", "utf8").digest("hex");
    expect(
      verifyWhatsAppWebhookSignature({
        signatureHeader: `sha256=${sig}`,
        rawBody: '{"adulterado":true}',
        appSecret: secret,
      }),
    ).toBe(false);
  });

  it("rejeita header ausente ou sem prefixo sha256=", () => {
    expect(
      verifyWhatsAppWebhookSignature({ signatureHeader: null, rawBody: "{}", appSecret: "secret" }),
    ).toBe(false);
    expect(
      verifyWhatsAppWebhookSignature({ signatureHeader: "abc123", rawBody: "{}", appSecret: "secret" }),
    ).toBe(false);
  });
});
