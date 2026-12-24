/** Campos de `skus` compartilhados pela família inteira (pai + filhos do mesmo bloco):
 * editar numa variante deve valer pra todas — a propagação roda no banco via RPC
 * `fn_sku_propagar_campos_compartilhados` (ver web/scripts/fn-sku-propagar-campos-compartilhados.sql),
 * que tem esta MESMA whitelist por dentro (defesa em profundidade: campo fora da lista é
 * ignorado lá mesmo que a rota mande errado).
 *
 * Fora da lista de propósito: `nome_produto` (título pode divergir por variante),
 * `link_fotos` (por design só o pai guarda o link da pasta — filhos nascem null),
 * `cor`/`tamanho`/`sku`/`status`/estoques/custos/`imagem_url`/`imagens_extra` (por variante),
 * `kit_componentes`/`ml_sync_*` (estado próprio da linha). */
export const SKU_CAMPOS_COMPARTILHADOS = [
  "descricao",
  "marca",
  "categoria",
  "ncm",
  "origem",
  "cest",
  "cfop",
  "comprimento_cm",
  "largura_cm",
  "altura_cm",
  "peso_kg",
  "peso_liquido_kg",
  "peso_bruto_kg",
  "dimensoes_pacote",
  "data_lancamento",
  "expedicao_override_linha",
  "detalhes_produto_json",
] as const;

const SET_COMPARTILHADOS: ReadonlySet<string> = new Set(SKU_CAMPOS_COMPARTILHADOS);

/** Interseção entre as chaves de um patch aplicado e a lista compartilhada — é o que a
 * rota passa pra RPC em `p_campos` (só o que foi efetivamente alterado propaga). */
export function camposCompartilhadosTocados(patch: Record<string, unknown>): string[] {
  return Object.keys(patch).filter((k) => SET_COMPARTILHADOS.has(k));
}
