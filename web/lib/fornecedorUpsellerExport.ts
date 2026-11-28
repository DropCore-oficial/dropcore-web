/**
 * Fecha o gap de estoque do fornecedor que controla o próprio estoque num ERP externo sem API
 * de escrita (caso real: UpSeller — só API de leitura, escrita exigiria upgrade pago que o
 * fornecedor recusou, ver docs/SCHEMA.md). Gera a planilha pronta no formato nativo da UpSeller
 * ("Estoque > Entrada/Saída > Saída Manual > Importar SKU": só SKU + Quantidade, como baixa/
 * delta) a partir de `skus.upseller_baixa_pendente` — o fornecedor só sobe no ERP dele, sem
 * fazer conta de cabeça nem depender de lembrar de repassar cada venda.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { buildSingleSheetXlsx } from "@/lib/xlsxWriteLite";

export type UpsellerBaixaPendenteItem = {
  sku_id: string;
  sku: string;
  quantidade_pendente: number;
};

export async function listarBaixasPendentesUpseller(opts: {
  orgId: string;
  fornecedorId: string;
}): Promise<UpsellerBaixaPendenteItem[]> {
  const { data, error } = await supabaseAdmin.rpc("fn_fornecedor_upseller_baixas_pendentes_lista", {
    p_org_id: opts.orgId,
    p_fornecedor_id: opts.fornecedorId,
  });
  if (error) throw new Error(error.message);
  return (data ?? []) as UpsellerBaixaPendenteItem[];
}

/** Planilha no formato exato do modelo nativo da UpSeller (confirmado baixando o modelo real
 * em "Saída Manual > Criar Saída > Importar SKU"): 2 colunas, SKU e Quantidade. */
export function buildUpsellerSaidaManualXlsx(itens: UpsellerBaixaPendenteItem[]): Uint8Array {
  const rows: (string | number)[][] = [["SKU", "Quantidade"]];
  for (const item of itens) rows.push([item.sku, item.quantidade_pendente]);
  return buildSingleSheetXlsx(rows);
}

/** Confirma que o fornecedor já aplicou a baixa no ERP externo — desconta exatamente o que foi
 * exportado (não zera tudo: venda que entrou na janela entre exportar e confirmar fica
 * pendente pro próximo round, não se perde). */
export async function confirmarBaixasPendentesUpseller(opts: {
  orgId: string;
  fornecedorId: string;
  itens: Array<{ sku_id: string; quantidade: number }>;
}): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc("fn_fornecedor_upseller_baixas_pendentes_confirmar", {
    p_org_id: opts.orgId,
    p_fornecedor_id: opts.fornecedorId,
    p_itens: opts.itens,
  });
  if (error) throw new Error(error.message);
  return typeof data === "number" ? data : 0;
}
