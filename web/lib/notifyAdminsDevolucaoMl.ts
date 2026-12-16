import { supabaseAdmin } from "@/lib/supabaseAdmin";

const TIPO = "devolucao_ml_provavel_admin" as const;

/**
 * Notifica owners/admins da org quando a detecção de devolução (ver mlDevolucaoDeteccao.ts)
 * encontra uma reclamação do Mercado Livre que parece devolução real (arrependimento ou
 * sem evidência anexada) — v1 só notifica, confirmação em /admin/devolucoes continua manual.
 */
export async function notifyAdminsDevolucaoMl(params: {
  org_id: string;
  seller_id: string;
  seller_nome?: string | null;
  pedido_id: string | null;
  ml_claim_id: string;
  /** "tts_return" = devolução do TikTok Shop (Fase 7) — mesmo registro/tela, canal outro. */
  criterio: "repentant" | "sem_evidencia" | "tts_return";
}): Promise<void> {
  const { data: admins } = await supabaseAdmin
    .from("org_members")
    .select("user_id")
    .eq("org_id", params.org_id)
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .in("role_base", ["owner", "admin"]);

  const ehTiktok = params.criterio === "tts_return";
  const motivoCriterio =
    params.criterio === "repentant"
      ? "o próprio Mercado Livre classificou como arrependimento de compra"
      : params.criterio === "tts_return"
        ? "o TikTok Shop registrou um pedido de devolução/reembolso do comprador"
        : "não tem foto/evidência anexada (padrão comum de devolução sem disputa)";

  const rows = (admins ?? [])
    .filter((a): a is { user_id: string } => typeof a.user_id === "string" && a.user_id.length > 0)
    .map((a) => ({
      user_id: a.user_id,
      tipo: TIPO,
      titulo: ehTiktok ? "Devolução no TikTok Shop" : "Possível devolução no Mercado Livre",
      mensagem: `${ehTiktok ? "Devolução" : "Reclamação"} ${params.ml_claim_id} do seller${params.seller_nome ? ` ${params.seller_nome}` : ""} ${ehTiktok ? "foi aberta no TikTok Shop" : "parece devolução real"} — ${motivoCriterio}. Confira em Bloqueios e devoluções.`,
      metadata: { seller_id: params.seller_id, pedido_id: params.pedido_id, ml_claim_id: params.ml_claim_id },
    }));

  if (rows.length === 0) return;
  await supabaseAdmin.from("notifications").insert(rows);
}

export { TIPO as NOTIFICACAO_TIPO_DEVOLUCAO_ML_ADMIN };
