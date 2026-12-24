-- 2026-12-24 — Propagação de campos compartilhados entre variantes da mesma família
-- (pai + filhos, mesmo prefixo de SKU menos os 3 últimos dígitos).
--
-- Problema que resolve (caso real Consenso/Diego): editar descrição, categoria ML,
-- fiscal ou dimensão numa variante só atualizava AQUELA linha — os irmãos ficavam
-- defasados ("filho pobre"), e o kit que referencia um filho herdava dado incompleto.
-- Já existia meia-propagação (filho→pai do detalhes_produto_json no PATCH do
-- fornecedor); esta função generaliza: linha editada → família inteira.
--
-- Desenho de segurança (não perder dado nenhum, por construção):
-- 1. Propaga SOMENTE os campos em p_campos (os efetivamente alterados na edição),
--    filtrados por whitelist interna — campo fora da lista é ignorado mesmo que a
--    rota mande errado.
-- 2. Valores lidos da LINHA JÁ GRAVADA no banco (não de payload) — idempotente.
-- 3. detalhes_produto_json: preserva infoBasica.nomeProduto de cada destino
--    (nome_produto NÃO propaga — títulos por variante podem divergir de propósito);
--    fonte com json NULL nunca apaga o json dos irmãos.
-- 4. SKU fora do padrão ^[A-Z]+[0-9]{6}$ → no-op (não adivinha família de legado).
-- 5. link_fotos fica FORA: por design só o pai guarda o link da pasta (filhos nascem
--    com null em toda rota de criação).
--
-- Índice: o LIKE de prefixo em upper(sku) não aproveitava btree com collation
-- linguística (EXPLAIN 2026-12-24: Index Scan só por fornecedor_id, LIKE como
-- Filter) — índice text_pattern_ops criado junto, conferido com EXPLAIN depois.
--
-- Chamada por (service_role, rota já validou o dono — padrão da regra 9):
--   app/api/fornecedor/produtos/[id]/route.ts        (PATCH; branch admin + publicação do json)
--   app/api/org/alteracoes-pendentes/[id]/aprovar/route.ts
--   app/api/org/catalogo/search/update/route.ts

create index if not exists idx_skus_fornecedor_sku_upper_pattern
  on public.skus (fornecedor_id, upper(sku) text_pattern_ops);

create or replace function public.fn_sku_propagar_campos_compartilhados(
  p_org_id uuid,
  p_sku_id uuid,
  p_campos text[]
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.skus%rowtype;
  v_prefixo text;
  v_len int;
  v_campos text[];
  v_sets text;
  v_count int := 0;
  c_permitidos constant text[] := array[
    'descricao','marca','categoria','ncm','origem','cest','cfop',
    'comprimento_cm','largura_cm','altura_cm',
    'peso_kg','peso_liquido_kg','peso_bruto_kg',
    'dimensoes_pacote','data_lancamento','expedicao_override_linha',
    'detalhes_produto_json'
  ];
begin
  select * into v_row from public.skus where id = p_sku_id and org_id = p_org_id;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'sku_nao_encontrado', 'propagados', 0);
  end if;

  if upper(v_row.sku) !~ '^[A-Z]+[0-9]{6}$' then
    return jsonb_build_object('ok', true, 'motivo', 'sku_fora_do_padrao', 'propagados', 0);
  end if;

  select array_agg(distinct c) into v_campos
  from unnest(coalesce(p_campos, '{}')) c
  where c = any(c_permitidos);

  if v_campos is null then
    return jsonb_build_object('ok', true, 'motivo', 'nenhum_campo_propagavel', 'propagados', 0);
  end if;

  v_prefixo := upper(left(v_row.sku, length(v_row.sku) - 3));
  v_len := length(v_row.sku);

  select string_agg(
    case c
      when 'detalhes_produto_json' then
        'detalhes_produto_json = case '
        || 'when s.detalhes_produto_json is null then d.detalhes_produto_json '
        || 'when d.nome_produto is not null then jsonb_set(s.detalhes_produto_json, ''{infoBasica,nomeProduto}'', to_jsonb(d.nome_produto), true) '
        || 'else s.detalhes_produto_json end'
      else format('%I = s.%I', c, c)
    end, ', ')
  into v_sets
  from unnest(v_campos) c;

  execute format(
    'update public.skus d set %s from public.skus s '
    || 'where s.id = $1 and d.org_id = $2 and d.fornecedor_id = s.fornecedor_id '
    || 'and upper(d.sku) like $3 and length(d.sku) = $4 and d.id <> s.id',
    v_sets
  ) using p_sku_id, p_org_id, v_prefixo || '%', v_len;

  get diagnostics v_count = row_count;

  return jsonb_build_object('ok', true, 'propagados', v_count, 'campos', to_jsonb(v_campos));
end;
$$;

revoke all on function public.fn_sku_propagar_campos_compartilhados(uuid, uuid, text[]) from public;
grant execute on function public.fn_sku_propagar_campos_compartilhados(uuid, uuid, text[]) to service_role;
