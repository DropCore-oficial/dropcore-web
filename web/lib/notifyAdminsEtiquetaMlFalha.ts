import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserEmail } from "@/lib/notifyEmail";

const TIPO = "etiqueta_ml_falha" as const;

/**
 * Notifica owners/admins da org quando o cron de retry (web/lib/etiquetaMlRetry.ts)
 * esgota as tentativas automáticas de buscar a etiqueta real de envio no Mercado Livre —
 * alguém precisa checar manualmente (o ML costuma segurar a etiqueta num buffer de
 * transportadora; ver `mlBuscarPrevisaoLiberacaoEtiqueta`).
 */
export async function notifyAdminsEtiquetaMlFalha(params: {
  org_id: string;
  pedido_id: string;
  seller_nome?: string | null;
  /** Motivo real devolvido pelo ML na última tentativa (ver `mlBuscarEtiquetaPdf`) — ex.:
   * erro de nota fiscal sem emitir. Opcional porque nem toda falha tem corpo de erro útil. */
  erro_ml?: string | null;
  /** Canal da venda no texto do alerta — default "Mercado Livre" (compatível com todo
   * chamador existente); o retry do TikTok Shop (etiquetaTiktokRetry.ts) passa o dele. */
  canal_label?: string;
}): Promise<void> {
  const { data: admins } = await supabaseAdmin
    .from("org_members")
    .select("user_id")
    .eq("org_id", params.org_id)
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .in("role_base", ["owner", "admin"]);

  // Nº do ML no texto e no link (?busca= já é lido da URL pela tela /admin/pedidos) — o
  // uuid interno não serve pra nada na mão do admin.
  const { data: pedido } = await supabaseAdmin
    .from("pedidos")
    .select("marketplace_numero")
    .eq("id", params.pedido_id)
    .maybeSingle();
  const num = pedido?.marketplace_numero ?? null;
  const rotuloPedido = num ? `#${num}` : params.pedido_id;
  const ctaUrl = num
    ? `https://www.dropcore.com.br/admin/pedidos?busca=${encodeURIComponent(num)}`
    : "https://www.dropcore.com.br/admin/pedidos";

  const rows = (admins ?? [])
    .filter((a): a is { user_id: string } => typeof a.user_id === "string" && a.user_id.length > 0)
    .map((a) => ({
      user_id: a.user_id,
      tipo: TIPO,
      titulo: "Etiqueta de envio não chegou",
      mensagem: `A etiqueta real de envio (${params.canal_label ?? "Mercado Livre"}) do pedido ${rotuloPedido}${params.seller_nome ? ` (seller ${params.seller_nome})` : ""} não foi encontrada depois de várias tentativas automáticas.${(params.canal_label ?? "Mercado Livre") === "Mercado Livre" ? " Pode estar presa no buffer de liberação do próprio ML — verifique na tela de Pedidos." : " Verifique na tela de Pedidos."}${params.erro_ml ? ` Motivo retornado: "${params.erro_ml}".` : ""}`,
      metadata: { pedido_id: params.pedido_id, erro_ml: params.erro_ml ?? null, url: ctaUrl },
    }));

  if (rows.length === 0) return;
  await supabaseAdmin.from("notifications").insert(rows);

  // E-mail junto do sino (decisão 2026-12-07: "email e sino por enquanto") — este alerta
  // agora sai 1 ÚNICA vez por pedido (o re-lembrete de 6h morreu; a cobrança recorrente
  // vive no resumo diário de WhatsApp dos admins), então o e-mail não vira spam.
  await Promise.all(
    rows.map((r) =>
      notifyUserEmail({
        userId: r.user_id,
        subject: `⚠️ ${r.titulo}`,
        titulo: r.titulo,
        mensagem: r.mensagem,
        ctaUrl,
        ctaLabel: "Ver pedido",
      })
    )
  );
}

export { TIPO as NOTIFICACAO_TIPO_ETIQUETA_ML_FALHA };
