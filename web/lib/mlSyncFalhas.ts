/**
 * Log persistente + retry de falha de sync com o Mercado Livre (push de estoque ou
 * ingestão de pedido) — ver web/scripts/create-ml-sync-falhas-log-retry.sql. Antes disso,
 * qualquer falha nesses dois caminhos virava só console.error (perdido em produção).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export type MlSyncFalhaTipo = "estoque_push" | "pedido_ingest";

/** Desde 2026-12-16 (Fase 6 TikTok) o trilho é multi-canal: `canal` separa falha do ML e
 * do TikTok (índice único e resolver também filtram por canal — sucesso num canal nunca
 * resolve falha do outro). Default "mercado_livre" mantém todo chamador antigo intacto. */
export type MlSyncFalhaCanal = "mercado_livre" | "tiktok_shop";

export async function registrarMlSyncFalha(opts: {
  orgId: string;
  sellerId: string;
  fornecedorId: string | null;
  tipo: MlSyncFalhaTipo;
  sku?: string | null;
  /** No TikTok guarda o tts_product_id (coluna ml_item_id é nome histórico). */
  mlItemId?: string | null;
  referenciaExterna?: string | null;
  erro: string;
  canal?: MlSyncFalhaCanal;
}): Promise<void> {
  const { error } = await supabaseAdmin.rpc("fn_ml_sync_falha_registrar", {
    p_org_id: opts.orgId,
    p_seller_id: opts.sellerId,
    p_fornecedor_id: opts.fornecedorId,
    p_tipo: opts.tipo,
    p_sku: opts.sku ?? null,
    p_ml_item_id: opts.mlItemId ?? null,
    p_referencia_externa: opts.referenciaExterna ?? null,
    p_erro: opts.erro.slice(0, 2000),
    p_canal: opts.canal ?? "mercado_livre",
  });
  if (error) console.error("[registrarMlSyncFalha]", opts.tipo, opts.sellerId, error.message);
}

export type MlSyncFalhaPendente = {
  id: string;
  org_id: string;
  seller_id: string;
  fornecedor_id: string | null;
  tipo: MlSyncFalhaTipo;
  sku: string | null;
  ml_item_id: string | null;
  referencia_externa: string | null;
  tentativas: number;
  max_tentativas: number;
  canal: MlSyncFalhaCanal;
};

export async function listarMlSyncFalhasPendentes(limit = 50): Promise<MlSyncFalhaPendente[]> {
  const { data, error } = await supabaseAdmin.rpc("fn_ml_sync_falha_listar_pendentes", { p_limit: limit });
  if (error) {
    console.error("[listarMlSyncFalhasPendentes]", error.message);
    return [];
  }
  return (data ?? []) as MlSyncFalhaPendente[];
}

export async function marcarResultadoMlSyncFalha(id: string, sucesso: boolean, erro?: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc("fn_ml_sync_falha_marcar_resultado", {
    p_id: id,
    p_sucesso: sucesso,
    p_erro: erro ? erro.slice(0, 2000) : null,
  });
  if (error) console.error("[marcarResultadoMlSyncFalha]", id, error.message);
}

/**
 * Chamar sempre que o mesmo seller+tipo+sku sincronizar com sucesso de novo — resolve na
 * hora qualquer falha antiga daquele item em vez de esperar a janela de 48h do resumo
 * expirar sozinha. Nunca lança erro: isso é limpeza de bookkeeping, não pode derrubar o
 * sync real do estoque se falhar.
 */
export async function resolverMlSyncFalha(opts: {
  sellerId: string;
  tipo: MlSyncFalhaTipo;
  sku?: string | null;
  referenciaExterna?: string | null;
  canal?: MlSyncFalhaCanal;
}): Promise<void> {
  const { error } = await supabaseAdmin.rpc("fn_ml_sync_falha_resolver", {
    p_seller_id: opts.sellerId,
    p_tipo: opts.tipo,
    p_sku: opts.sku ?? null,
    p_referencia_externa: opts.referenciaExterna ?? null,
    p_canal: opts.canal ?? "mercado_livre",
  });
  if (error) console.error("[resolverMlSyncFalha]", opts.tipo, opts.sellerId, error.message);
}
