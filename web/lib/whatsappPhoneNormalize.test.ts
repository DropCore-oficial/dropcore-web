import { describe, expect, it } from "vitest";
import { normalizeWhatsAppPhoneBR } from "@/lib/whatsappPhoneNormalize";

describe("normalizeWhatsAppPhoneBR", () => {
  it("normaliza DDD+número sem DDI (9 dígitos)", () => {
    expect(normalizeWhatsAppPhoneBR("(11) 98765-4321")).toBe("+5511987654321");
  });

  it("normaliza DDD+número sem DDI (8 dígitos)", () => {
    expect(normalizeWhatsAppPhoneBR("11 3456-7890")).toBe("+551134567890");
  });

  it("mantém quando já vem com DDI 55", () => {
    expect(normalizeWhatsAppPhoneBR("+55 11 98765-4321")).toBe("+5511987654321");
  });

  it("retorna null pra string vazia ou só texto", () => {
    expect(normalizeWhatsAppPhoneBR("")).toBeNull();
    expect(normalizeWhatsAppPhoneBR(null)).toBeNull();
    expect(normalizeWhatsAppPhoneBR("não informado")).toBeNull();
  });

  it("retorna null pra quantidade de dígitos não reconhecida", () => {
    expect(normalizeWhatsAppPhoneBR("123")).toBeNull();
    expect(normalizeWhatsAppPhoneBR("123456789012345")).toBeNull();
  });
});
