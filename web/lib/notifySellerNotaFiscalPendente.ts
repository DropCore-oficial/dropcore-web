/**
 * Alerta diário (cron 9h BRT) pro seller com pedido do Mercado Livre travado aguardando a
 * NOTA FISCAL dele (`invoice_pending` — mesma condição da aba "Nota fiscal pendente" de
 * fn_seller_pedidos_lista). A NF é do SELLER (a venda é na conta ML dele; o ML exige a NF
 * do CNPJ dele pra liberar a etiqueta — correção 2026-12-07, nunca é o fornecedor).
 * Canais: sino + WhatsApp, SEM e-mail (decisão explícita do Sr Stark 2026-12-07).
 * Agrupado: 1 mensagem por seller com TODOS os pedidos travados dele, nunca 1 por pedido.
 * Trava 1x/dia via fn_whatsapp_ultimo_envio (um retry manual do cron no mesmo dia não
 * pode duplicar — o deadline citado na mensagem é 12:30 BRT, corte de despacho do ML).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";

const TIPO = "nota_fiscal_pendente_seller";
const MAX_PEDIDOS_NA_LISTA = 8;

function primeiroNomeCapitalizado(nomeCompleto: string): string {
  const primeiro = nomeCompleto.trim().split(/\s+/)[0] || "";
  return primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase();
}

/**
 * Varre TODAS as orgs de uma vez (sem loop por org — a condição já filtra o que importa)
 * e dispara sino + WhatsApp pra cada seller com pelo menos 1 pedido aguardando NF.
 * Retorna quantos sellers foram avisados (pro log do cron).
 */
export async function notificarSellersNotaFiscalPendente(): Promise<number> {
  const { data: rows } = await supabaseAdmin
    .from("pedidos")
    .select("seller_id, marketplace_numero")
    .eq("status", "enviado")
    .eq("canal_venda", "mercado_livre")
    .is("etiqueta_pdf_url", null)
    .is("etiqueta_pdf_base64", null)
    .ilike("etiqueta_ml_ultimo_erro", "%invoice_pending%");
  if (!rows?.length) return 0;

  const porSeller = new Map<string, string[]>();
  for (const r of rows) {
    const lista = porSeller.get(r.seller_id as string) ?? [];
    lista.push((r.marketplace_numero as string | null) ?? "s/nº");
    porSeller.set(r.seller_id as string, lista);
  }

  const inicioHoje = new Date();
  inicioHoje.setHours(0, 0, 0, 0);

  let avisados = 0;
  for (const [sellerId, numeros] of porSeller) {
    const { data: seller } = await supabaseAdmin
      .from("sellers")
      .select("user_id, nome, nome_responsavel")
      .eq("id", sellerId)
      .maybeSingle();
    const userId = (seller?.user_id as string | null) ?? null;
    if (!userId) continue;

    // Trava 1x/dia (vale pros dois canais — sino e WhatsApp saem sempre juntos daqui).
    const { data: ultimo } = await supabaseAdmin.rpc("fn_whatsapp_ultimo_envio", {
      p_user_id: userId,
      p_tipo: TIPO,
    });
    if (ultimo && new Date(ultimo as string) >= inicioHoje) continue;

    const lista =
      numeros.length <= MAX_PEDIDOS_NA_LISTA
        ? numeros.map((n) => `#${n}`).join(", ")
        : `${numeros
            .slice(0, MAX_PEDIDOS_NA_LISTA)
            .map((n) => `#${n}`)
            .join(", ")} e mais ${numeros.length - MAX_PEDIDOS_NA_LISTA}`;
    const qtd = numeros.length;

    await supabaseAdmin.from("notifications").insert({
      user_id: userId,
      tipo: TIPO,
      titulo: "Nota fiscal pendente — emita hoje até 12:30",
      mensagem: `${qtd} pedido(s) do Mercado Livre travado(s) aguardando a sua nota fiscal: ${lista}. Sem a NF o ML não libera a etiqueta de envio e pode cancelar o pedido.`,
      metadata: { qtd, pedidos: numeros.slice(0, MAX_PEDIDOS_NA_LISTA) },
    });

    await notifyUserWhatsApp({
      userId,
      tipo: TIPO,
      templateName: "dropcore_nota_fiscal_pendente",
      languageCode: "pt_BR",
      bodyParams: [
        primeiroNomeCapitalizado(seller?.nome_responsavel?.trim() || seller?.nome || "Seller"),
        String(qtd),
        lista,
      ],
    });
    avisados++;
  }
  return avisados;
}
