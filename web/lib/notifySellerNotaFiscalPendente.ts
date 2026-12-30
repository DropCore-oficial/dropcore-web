/**
 * Alerta diário (cron 9h BRT) pro seller com pedido travado aguardando a NOTA FISCAL
 * dele. A NF é do SELLER (a venda é na conta de marketplace dele; é a NF do CNPJ dele
 * que libera a etiqueta — correção 2026-12-07, nunca é o fornecedor).
 * Canais: sino + WhatsApp, SEM e-mail (decisão explícita do Sr Stark 2026-12-07).
 * Agrupado: 1 mensagem por seller com TODOS os pedidos travados dele, nunca 1 por pedido.
 * Trava 1x/dia via fn_whatsapp_ultimo_envio (um retry manual do cron no mesmo dia não
 * pode duplicar).
 *
 * Dois marketplaces, mensagens separadas (instruções e prazos diferentes):
 * - Mercado Livre: `invoice_pending` (mesma condição da aba "Nota fiscal pendente" de
 *   fn_seller_pedidos_lista); NF emitida no Olist/ERP; deadline fixo 12:30 BRT (corte
 *   de despacho do ML). Template WhatsApp dedicado dropcore_nota_fiscal_pendente.
 * - TikTok Shop (2026-12-29, 1º pedido real Felipão travou mudo no CD): a cadeia do
 *   TikTok BR é NF-e anexada → ship → etiqueta ("Need invoice uploaded for all order
 *   before rts"); a NF-e é emitida no Seller Center do TikTok (botão "Emitir NF-e") e o
 *   prazo é o sla_prazo_despacho do pedido. WhatsApp via template genérico
 *   dropcore_alerta (aprovado 2026-12-07) — o template do ML tem texto fixo do ML.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";

const TIPO = "nota_fiscal_pendente_seller";
/** Tipo próprio pro TikTok — trava 1x/dia independente: seller com pendência nos DOIS
 * marketplaces recebe as duas mensagens (instruções diferentes), nunca uma engole a outra. */
const TIPO_TIKTOK = "nota_fiscal_pendente_seller_tiktok";
const MAX_PEDIDOS_NA_LISTA = 8;

const FMT_PRAZO_BRT = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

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

/**
 * Mesmo alerta pro TikTok Shop: pedido travado no ship/etiqueta porque falta a NF-e do
 * seller ("Need invoice uploaded for all order before rts" — erro real gravado pelo
 * retry em etiqueta_ml_ultimo_erro, coluna de nome histórico). Sem isso o seller não
 * fica sabendo e o pedido morre mudo no CD (caso real Felipão 2026-12-29).
 */
export async function notificarSellersNotaFiscalPendenteTiktok(): Promise<number> {
  const { data: rows } = await supabaseAdmin
    .from("pedidos")
    .select("seller_id, marketplace_numero, sla_prazo_despacho")
    .eq("status", "enviado")
    .eq("canal_venda", "tiktok_shop")
    .is("etiqueta_pdf_url", null)
    .is("etiqueta_pdf_base64", null)
    .ilike("etiqueta_ml_ultimo_erro", "%invoice uploaded%");
  if (!rows?.length) return 0;

  const porSeller = new Map<string, { numeros: string[]; prazoMaisCedo: Date | null }>();
  for (const r of rows) {
    const atual = porSeller.get(r.seller_id as string) ?? { numeros: [], prazoMaisCedo: null };
    atual.numeros.push((r.marketplace_numero as string | null) ?? "s/nº");
    const sla = r.sla_prazo_despacho ? new Date(r.sla_prazo_despacho as string) : null;
    if (sla && !Number.isNaN(sla.getTime()) && (!atual.prazoMaisCedo || sla < atual.prazoMaisCedo)) {
      atual.prazoMaisCedo = sla;
    }
    porSeller.set(r.seller_id as string, atual);
  }

  const inicioHoje = new Date();
  inicioHoje.setHours(0, 0, 0, 0);

  let avisados = 0;
  for (const [sellerId, info] of porSeller) {
    const { data: seller } = await supabaseAdmin
      .from("sellers")
      .select("user_id, nome, nome_responsavel")
      .eq("id", sellerId)
      .maybeSingle();
    const userId = (seller?.user_id as string | null) ?? null;
    if (!userId) continue;

    const { data: ultimo } = await supabaseAdmin.rpc("fn_whatsapp_ultimo_envio", {
      p_user_id: userId,
      p_tipo: TIPO_TIKTOK,
    });
    if (ultimo && new Date(ultimo as string) >= inicioHoje) continue;

    const numeros = info.numeros;
    const lista =
      numeros.length <= MAX_PEDIDOS_NA_LISTA
        ? numeros.map((n) => `#${n}`).join(", ")
        : `${numeros
            .slice(0, MAX_PEDIDOS_NA_LISTA)
            .map((n) => `#${n}`)
            .join(", ")} e mais ${numeros.length - MAX_PEDIDOS_NA_LISTA}`;
    const qtd = numeros.length;
    // Prazo do pedido mais urgente — no TikTok o deadline é o sla_prazo_despacho de cada
    // pedido (não existe o corte fixo 12:30 do ML).
    const prazoTexto = info.prazoMaisCedo
      ? ` Prazo de despacho mais apertado: ${FMT_PRAZO_BRT.format(info.prazoMaisCedo)} (horário de Brasília).`
      : "";

    await supabaseAdmin.from("notifications").insert({
      user_id: userId,
      tipo: TIPO_TIKTOK,
      titulo: "Nota fiscal pendente no TikTok Shop — emita pra liberar a etiqueta",
      mensagem: `${qtd} pedido(s) do TikTok Shop travado(s) aguardando a sua nota fiscal: ${lista}. Emita a NF-e no Seller Center do TikTok (botão "Emitir NF-e" no pedido) — sem ela o TikTok não libera a etiqueta de envio.${prazoTexto}`,
      metadata: { qtd, pedidos: numeros.slice(0, MAX_PEDIDOS_NA_LISTA), canal: "tiktok_shop" },
    });

    const nome = primeiroNomeCapitalizado(seller?.nome_responsavel?.trim() || seller?.nome || "Seller");
    await notifyUserWhatsApp({
      userId,
      tipo: TIPO_TIKTOK,
      templateName: "dropcore_alerta",
      languageCode: "pt_BR",
      bodyParams: [
        `📄 ${nome}, ${qtd} pedido(s) do TikTok Shop travado(s) esperando a SUA nota fiscal: ${lista}. Emita a NF-e no Seller Center do TikTok (botão "Emitir NF-e" no pedido) pra liberar a etiqueta de envio.${prazoTexto}`,
      ],
    });
    avisados++;
  }
  return avisados;
}
