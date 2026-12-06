/**
 * `sellers.telefone`/`fornecedores.telefone` são texto livre, sem DDI nem E.164 (cadastro só
 * valida "mínimo 10 dígitos"). Normaliza em runtime pra formato aceito pela Graph API do
 * WhatsApp (E.164, ex. "+5511987654321") — nunca no banco, pra não exigir migração de dado
 * histórico nem travar cadastro existente.
 */

/** Telefone BR tem DDD (2) + número (8 ou 9 dígitos) = 10 ou 11 dígitos sem DDI. */
function isDddNumero(digits: string): boolean {
  return digits.length === 10 || digits.length === 11;
}

/** Retorna E.164 (ex. "+5511987654321") ou null se não for um telefone BR reconhecível. */
export function normalizeWhatsAppPhoneBR(raw: string | null | undefined): string | null {
  const digits = (raw ?? "").replace(/\D/g, "");
  if (!digits) return null;

  if (digits.startsWith("55") && isDddNumero(digits.slice(2))) {
    return `+${digits}`;
  }

  if (isDddNumero(digits)) {
    return `+55${digits}`;
  }

  return null;
}
