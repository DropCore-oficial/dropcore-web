/**
 * Notifica owners/admins da org (sino + e-mail) sobre problema real de sync com o
 * Mercado Livre — achado 2026-11-24: fornecedor/seller nunca age nisso, quem corrige é
 * sempre o admin, então o aviso tem que ir direto pra ele, nunca só pro painel do
 * fornecedor (que ninguém olha).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserEmail } from "@/lib/notifyEmail";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";

const TIPO_DIVERGENCIA = "ml_sync_divergencia_admin" as const;
const TIPO_FALHA_RECORRENTE = "ml_sync_falha_recorrente_admin" as const;
const TIPO_FALHA_RECORRENTE_SELLER = "ml_sync_falha_recorrente_seller" as const;

/** Achado real 2026-11-26: as duas mensagens abaixo sempre mandavam "reconecte o Mercado
 * Livre" e falavam de "conexão com problema", mesmo quando o erro era só o próprio ML
 * limitando a taxa de chamadas (rate limit, comum em pico de venda com vários sellers
 * revendendo o mesmo fornecedor) — reconectar não ajuda nesse caso e só assusta o seller à
 * toa (chegou a gerar mensagem preocupada de seller pro Sr Stark). Rate limit se resolve
 * sozinho (retry com espera progressiva já existe); só pede reconexão quando o erro for
 * outra coisa (token expirado, não autorizado, etc). */
function ehErroRateLimit(erro: string | null): boolean {
  return Boolean(erro && /too_many_requests|rate.?limit/i.test(erro));
}

async function destinatariosAdmin(orgId: string): Promise<string[]> {
  const { data } = await supabaseAdmin
    .from("org_members")
    .select("user_id")
    .eq("org_id", orgId)
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .in("role_base", ["owner", "admin"]);
  return (data ?? [])
    .map((a) => (a as { user_id: string | null }).user_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

/** O marketplace aceitou a escrita mas o valor final é diferente do que mandamos —
 * exatamente o tipo de silêncio que já causou overselling real (ver DJU003031/Felipão,
 * 2026-11-23). Dispara na hora, não espera acumular. No ML a confirmação vem na própria
 * resposta do PUT; no TikTok Shop é uma leitura logo após a escrita (2026-12-26). */
export async function notifyAdminsMlSyncDivergencia(params: {
  org_id: string;
  seller_id: string;
  seller_nome?: string | null;
  fornecedor_id: string | null;
  sku: string;
  /** Id do anúncio no ML ou do produto no TikTok (coluna/metadata de nome histórico). */
  ml_item_id: string;
  enviado: number;
  confirmado: number;
  canal?: "mercado_livre" | "tiktok_shop";
}): Promise<void> {
  const destinatarios = await destinatariosAdmin(params.org_id);
  if (destinatarios.length === 0) return;

  const tiktok = params.canal === "tiktok_shop";

  // No TikTok a divergência re-dispara a cada rodada do retry (cron de 1 min, até 100
  // tentativas) — sem dedupe o admin receberia sino+e-mail POR MINUTO. 1 aviso por
  // SKU/produto a cada 24h; o retry segue tentando em silêncio. No ML não muda nada:
  // lá a divergência só re-dispara em push novo (venda/reposição), não em loop.
  if (tiktok) {
    const corte = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: recentes } = await supabaseAdmin
      .from("notifications")
      .select("id")
      .eq("user_id", destinatarios[0]!)
      .eq("tipo", TIPO_DIVERGENCIA)
      .gte("criado_em", corte)
      .contains("metadata", { sku: params.sku, ml_item_id: params.ml_item_id, canal: "tiktok_shop" })
      .limit(1);
    if (recentes?.length) return;
  }
  const titulo = tiktok
    ? "TikTok Shop gravou estoque diferente do enviado"
    : "Mercado Livre confirmou estoque diferente do enviado";
  const mensagem = tiktok
    ? `SKU ${params.sku} (seller ${params.seller_nome ?? params.seller_id}): mandamos ${params.enviado} e o TikTok Shop ficou com ${params.confirmado} no produto ${params.ml_item_id}. O update foi aceito mas a leitura de conferência não bate — confira esse produto direto na conta do seller.`
    : `SKU ${params.sku} (seller ${params.seller_nome ?? params.seller_id}): mandamos ${params.enviado} e o Mercado Livre confirmou ${params.confirmado} no anúncio ${params.ml_item_id}. O PUT foi aceito (HTTP 200) mas o valor final não bate — confira esse anúncio direto na conta do seller.`;

  await supabaseAdmin.from("notifications").insert(
    destinatarios.map((userId) => ({
      user_id: userId,
      tipo: TIPO_DIVERGENCIA,
      titulo,
      mensagem,
      metadata: {
        seller_id: params.seller_id,
        fornecedor_id: params.fornecedor_id,
        sku: params.sku,
        ml_item_id: params.ml_item_id,
        enviado: params.enviado,
        confirmado: params.confirmado,
        canal: params.canal ?? "mercado_livre",
      },
    })),
  );

  await Promise.all(
    destinatarios.map((userId) =>
      notifyUserEmail({ userId, subject: `⚠️ ${titulo}`, titulo, mensagem }),
    ),
  );
}

/** Mesmo seller/fornecedor acumulando falha de sync com o ML (pendente ou esgotado) acima
 * do limite — dedup por janela de tempo pra não virar spam (ver chamador, cron
 * ml-sync-alerta-admin). */
export async function notifyAdminsMlSyncFalhaRecorrente(params: {
  org_id: string;
  seller_id: string;
  seller_nome?: string | null;
  fornecedor_id: string | null;
  fornecedor_nome?: string | null;
  qtd_pendente: number;
  qtd_esgotado: number;
  ultimo_erro: string | null;
}): Promise<void> {
  const destinatarios = await destinatariosAdmin(params.org_id);
  if (destinatarios.length === 0) return;

  const quem = params.fornecedor_nome
    ? `${params.seller_nome ?? params.seller_id} / fornecedor ${params.fornecedor_nome}`
    : (params.seller_nome ?? params.seller_id);
  const rateLimit = ehErroRateLimit(params.ultimo_erro);
  const titulo = rateLimit ? "Mercado Livre limitando chamadas (rate limit)" : "Falha recorrente de sync com o Mercado Livre";
  const mensagem = rateLimit
    ? `${quem}: ${params.qtd_pendente} falha(s) ainda tentando e ${params.qtd_esgotado} que desistiram de tentar, todas por limite de taxa do próprio Mercado Livre ("${params.ultimo_erro}") — comum em pico de venda, não é problema de conexão. O retry automático (com espera progressiva) já está tentando de novo sozinho; só vale investigar se continuar assim por muitas horas.`
    : `${quem}: ${params.qtd_pendente} falha(s) ainda tentando e ${params.qtd_esgotado} que desistiram de tentar. Último erro: "${params.ultimo_erro ?? "sem detalhe"}". Provavelmente precisa reconectar o Mercado Livre dessa conta.`;

  await supabaseAdmin.from("notifications").insert(
    destinatarios.map((userId) => ({
      user_id: userId,
      tipo: TIPO_FALHA_RECORRENTE,
      titulo,
      mensagem,
      metadata: {
        seller_id: params.seller_id,
        fornecedor_id: params.fornecedor_id,
        qtd_pendente: params.qtd_pendente,
        qtd_esgotado: params.qtd_esgotado,
      },
    })),
  );

  await Promise.all(
    destinatarios.map((userId) =>
      notifyUserEmail({ userId, subject: `⚠️ ${titulo}`, titulo, mensagem }),
    ),
  );
}

/** Avisa o PRÓPRIO seller (sino + e-mail) quando a conexão ML dele quebra DE VERDADE —
 * ele é quem reconecta (OAuth na conta dele). Recalibragem 2026-12-07 (Sr Stark: "fica
 * alarmando ele à toa, ficam perguntando o que deu de erro no nosso sistema"):
 * - RATE LIMIT → seller NÃO recebe NADA (resolve sozinho, não há ação dele; antes recebia
 *   sino+e-mail a cada 2h até em pico de venda — 307 avisos/30d);
 * - quebra real → máx 1x/DIA (dedupe de quem chama, ver mlSyncAlertaAdmin), texto deixando
 *   explícito que NÃO é erro do DropCore + botão direto pra tela de reconexão;
 * - admins ganham WhatsApp NA HORA (template dropcore_alerta) — o incidente no bolso. */
export async function notifySellerMlSyncFalhaRecorrente(params: {
  org_id: string;
  seller_id: string;
  seller_nome: string;
  seller_user_id: string;
  qtd_pendente: number;
  qtd_esgotado: number;
  ultimo_erro: string | null;
}): Promise<void> {
  if (ehErroRateLimit(params.ultimo_erro)) return;

  const qtdRepresado = params.qtd_pendente + params.qtd_esgotado;
  const titulo = "Sua conexão com o Mercado Livre expirou — reconecte em 2 cliques";
  const mensagem = `Não é um erro do DropCore: o Mercado Livre encerrou a autorização da sua conta (isso acontece periodicamente por segurança, ex: troca de senha ou token vencido). Enquanto não reconectar, o estoque dos seus anúncios NÃO atualiza no Mercado Livre — você pode vender produto sem estoque. ${qtdRepresado} atualização(ões) de estoque aguardando — serão aplicadas sozinhas assim que reconectar.`;
  const ctaUrl = "https://www.dropcore.com.br/seller/integracoes-marketplace";

  await supabaseAdmin.from("notifications").insert({
    user_id: params.seller_user_id,
    tipo: TIPO_FALHA_RECORRENTE_SELLER,
    titulo,
    mensagem,
    metadata: { seller_id: params.seller_id, qtd_pendente: params.qtd_pendente, qtd_esgotado: params.qtd_esgotado, url: ctaUrl },
  });

  await notifyUserEmail({
    userId: params.seller_user_id,
    subject: `🚨 ${titulo}`,
    titulo,
    mensagem,
    ctaUrl,
    ctaLabel: "Reconectar Mercado Livre",
  });

  // WhatsApp pros admins NA HORA — quebra real de conexão é incidente (memória: 3 casos
  // reais que o Sr Stark só descobriu tarde). Trava natural de 1x/dia: este fluxo inteiro
  // só roda 1x/dia por seller (dedupe do chamador).
  const erroCurto = (params.ultimo_erro ?? "token expirado").replace(/\s+/g, " ").slice(0, 60);
  const adminIds = await destinatariosAdmin(params.org_id);
  for (const adminId of adminIds) {
    await notifyUserWhatsApp({
      userId: adminId,
      tipo: "ml_sync_incidente",
      templateName: "dropcore_alerta",
      languageCode: "pt_BR",
      bodyParams: [
        `🚨 Conexão ML do seller ${params.seller_nome} QUEBROU (${erroCurto}) — estoque dele não atualiza no ML, ${qtdRepresado} sync(s) represado(s). Ele foi avisado pra reconectar; se não agir, cobra ele`,
      ],
    });
  }
}

export {
  TIPO_DIVERGENCIA as NOTIFICACAO_TIPO_ML_SYNC_DIVERGENCIA_ADMIN,
  TIPO_FALHA_RECORRENTE as NOTIFICACAO_TIPO_ML_SYNC_FALHA_RECORRENTE_ADMIN,
  TIPO_FALHA_RECORRENTE_SELLER as NOTIFICACAO_TIPO_ML_SYNC_FALHA_RECORRENTE_SELLER,
};
