import { supabaseAdmin } from "@/lib/supabaseAdmin";

const TIPO = "etiqueta_ml_esgotada" as const;

/**
 * Notifica owners/admins da org quando o cron de retry (lib/etiquetaMlRetry.ts,
 * lib/etiquetaMlRetryFornecedor.ts) esgota de vez as tentativas automáticas (teto de
 * ~20 dias) — achado 2026-12-04 (Sr Stark): sem isso o pedido simplesmente sumia da lista
 * do cron sem nenhum aviso diferente do lembrete rotineiro de sempre, ninguém sabia que o
 * sistema tinha desistido. Só pro admin — nunca pro seller/fornecedor (pedido explícito do
 * Sr Stark: muito seller já pergunta demais sobre o alerta de API, não aumentar isso).
 */
export async function notifyAdminsEtiquetaMlEsgotada(params: {
  org_id: string;
  pedido_id: string;
  marketplace_numero?: string | null;
  seller_nome?: string | null;
  fornecedor_nome?: string | null;
  erro_ml?: string | null;
  /** Canal da venda no texto — default "Mercado Livre"; o retry do TikTok passa o dele. */
  canal_label?: string;
}): Promise<void> {
  const { data: admins } = await supabaseAdmin
    .from("org_members")
    .select("user_id")
    .eq("org_id", params.org_id)
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .in("role_base", ["owner", "admin"]);

  const quem = params.seller_nome
    ? `seller ${params.seller_nome}`
    : params.fornecedor_nome
      ? `fornecedor ${params.fornecedor_nome}`
      : null;

  const rows = (admins ?? [])
    .filter((a): a is { user_id: string } => typeof a.user_id === "string" && a.user_id.length > 0)
    .map((a) => ({
      user_id: a.user_id,
      tipo: TIPO,
      titulo: "Paramos de tentar buscar uma etiqueta",
      mensagem: `Depois de ~20 dias tentando automaticamente, paramos de buscar a etiqueta real de envio (${params.canal_label ?? "Mercado Livre"}) do pedido ${params.marketplace_numero ?? params.pedido_id}${quem ? ` (${quem})` : ""}. Precisa de ação manual — verifique direto no ${params.canal_label ?? "Mercado Livre"}.${params.erro_ml ? ` Último motivo retornado: "${params.erro_ml}".` : ""}`,
      metadata: { pedido_id: params.pedido_id, marketplace_numero: params.marketplace_numero ?? null, erro_ml: params.erro_ml ?? null },
    }));

  if (rows.length === 0) return;
  await supabaseAdmin.from("notifications").insert(rows);
}

export { TIPO as NOTIFICACAO_TIPO_ETIQUETA_ML_ESGOTADA };
