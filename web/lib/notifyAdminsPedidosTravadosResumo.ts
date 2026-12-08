/**
 * Resumo diário (cron 9h BRT, mesma rota do alerta de NF pendente) pros owners/admins da
 * org: pedidos do Mercado Livre travados há 24h+ sem etiqueta, agrupados por causa — NF
 * pendente do SELLER (invoice_pending) vs falha técnica de etiqueta. 1 mensagem com tudo,
 * nunca 1 por pedido (resposta ao caso real de 2026-12: 13.852 sinos de etiqueta em 30
 * dias viraram ruído e um pedido ficou 8 dias parado sem ninguém ver). Usa o template
 * genérico `dropcore_alerta` (APPROVED em 2026-12-07) — texto vai inteiro na variável,
 * em linha única (param de template não aceita quebra de linha).
 * "Travado há X" = idade do pedido (criado_em) — não existe timestamp da 1ª falha de
 * etiqueta, só `etiqueta_ml_ultimo_erro` (texto). Trava 1x/dia via fn_whatsapp_ultimo_envio.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";

const TIPO = "pedidos_travados_resumo";
const MAX_PEDIDOS_POR_GRUPO = 4;

type PedidoTravado = {
  org_id: string;
  seller_id: string;
  marketplace_numero: string | null;
  criado_em: string;
  etiqueta_ml_ultimo_erro: string | null;
};

function listaPedidos(porSeller: Map<string, string[]>, nomes: Map<string, string>): string {
  const partes: string[] = [];
  let mostrados = 0;
  let total = 0;
  for (const nums of porSeller.values()) total += nums.length;
  for (const [sellerId, nums] of porSeller) {
    const restantes = MAX_PEDIDOS_POR_GRUPO - mostrados;
    if (restantes <= 0) break;
    const mostrar = nums.slice(0, restantes);
    mostrados += mostrar.length;
    partes.push(`${nomes.get(sellerId) ?? "Seller"}: ${mostrar.map((n) => `#${n}`).join(", ")}`);
  }
  const cortados = total - mostrados;
  return partes.join("; ") + (cortados > 0 ? ` e mais ${cortados}` : "");
}

/** Varre todas as orgs e manda o resumo pros admins de cada uma (só se houver travado 24h+). */
export async function whatsappPedidosTravadosResumoAdmins(): Promise<void> {
  const corte24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const { data: rows } = await supabaseAdmin
    .from("pedidos")
    .select("org_id, seller_id, marketplace_numero, criado_em, etiqueta_ml_ultimo_erro")
    .eq("status", "enviado")
    .eq("canal_venda", "mercado_livre")
    .is("etiqueta_pdf_url", null)
    .is("etiqueta_pdf_base64", null)
    .not("etiqueta_ml_ultimo_erro", "is", null)
    .lte("criado_em", corte24h);
  if (!rows?.length) return;

  const porOrg = new Map<string, PedidoTravado[]>();
  for (const r of rows as PedidoTravado[]) {
    const lista = porOrg.get(r.org_id) ?? [];
    lista.push(r);
    porOrg.set(r.org_id, lista);
  }

  const inicioHoje = new Date();
  inicioHoje.setHours(0, 0, 0, 0);

  for (const [orgId, pedidos] of porOrg) {
    const sellerIds = [...new Set(pedidos.map((p) => p.seller_id))];
    const { data: sellers } = await supabaseAdmin.from("sellers").select("id, nome").in("id", sellerIds);
    const nomes = new Map<string, string>((sellers ?? []).map((s) => [s.id as string, (s.nome as string)?.trim() || "Seller"]));

    const nf = new Map<string, string[]>();
    const falha = new Map<string, string[]>();
    let maisAntigoMs = Date.now();
    for (const p of pedidos) {
      const grupo = (p.etiqueta_ml_ultimo_erro ?? "").toLowerCase().includes("invoice_pending") ? nf : falha;
      const nums = grupo.get(p.seller_id) ?? [];
      nums.push(p.marketplace_numero ?? "s/nº");
      grupo.set(p.seller_id, nums);
      const ms = new Date(p.criado_em).getTime();
      if (ms < maisAntigoMs) maisAntigoMs = ms;
    }

    const qtdNf = [...nf.values()].reduce((s, v) => s + v.length, 0);
    const qtdFalha = [...falha.values()].reduce((s, v) => s + v.length, 0);
    const partes: string[] = [];
    if (qtdNf > 0) partes.push(`${qtdNf} aguardando nota fiscal do seller (${listaPedidos(nf, nomes)})`);
    if (qtdFalha > 0) partes.push(`${qtdFalha} com falha de etiqueta (${listaPedidos(falha, nomes)})`);
    const dias = Math.floor((Date.now() - maisAntigoMs) / (24 * 60 * 60 * 1000));
    const texto = `⚠️ ${pedidos.length} pedido(s) travados há mais de 24h sem etiqueta: ${partes.join(", ")}. Mais antigo: há ${dias} dia(s)`;

    const { data: admins } = await supabaseAdmin
      .from("org_members")
      .select("user_id")
      .eq("org_id", orgId)
      .in("role_base", ["owner", "admin"])
      .is("fornecedor_id", null)
      .is("seller_id", null)
      .not("telefone", "is", null);
    if (!admins?.length) continue;

    for (const a of admins) {
      const { data: ultimo } = await supabaseAdmin.rpc("fn_whatsapp_ultimo_envio", {
        p_user_id: a.user_id,
        p_tipo: TIPO,
      });
      if (ultimo && new Date(ultimo as string) >= inicioHoje) continue;

      await notifyUserWhatsApp({
        userId: a.user_id as string,
        tipo: TIPO,
        templateName: "dropcore_alerta",
        languageCode: "pt_BR",
        bodyParams: [texto],
      });
    }
  }
}
