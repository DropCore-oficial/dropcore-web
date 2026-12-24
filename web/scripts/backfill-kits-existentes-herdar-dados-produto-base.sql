-- 2026-12-24 — Backfill pontual: cura os kits já criados ANTES da correção da RPC
-- (fix-fn-sku-kit-criar-familia-herda-dados-produto-base.sql) com os dados do
-- produto base deles — mesma regra agora usada na criação (ver esse arquivo pro
-- racional completo: raiz cúbica da quantidade nas 3 dimensões, soma de peso,
-- resto copiado do 1º componente).
-- Afeta só kits reais em produção hoje: DIEKIT001000..004, CONKIT001000..005.

with kit_primeiro_componente as (
  select
    s.id as kit_id,
    s.org_id,
    s.fornecedor_id,
    (s.kit_componentes->0->>'sku') as primeiro_sku,
    (
      select coalesce(sum((c->>'quantidade')::int), 1)
      from jsonb_array_elements(s.kit_componentes) c
    ) as qtd_total
  from public.skus s
  where s.kit_componentes is not null
),
kit_pesos as (
  select
    s.id as kit_id,
    sum(coalesce(comp.peso_liquido_kg, 0) * (c->>'quantidade')::int) as peso_liquido_total,
    sum(coalesce(comp.peso_bruto_kg, 0) * (c->>'quantidade')::int) as peso_bruto_total
  from public.skus s
  cross join lateral jsonb_array_elements(s.kit_componentes) c
  join public.skus comp
    on comp.fornecedor_id = s.fornecedor_id
   and upper(comp.sku) = upper(c->>'sku')
  where s.kit_componentes is not null
  group by s.id
)
update public.skus k
set
  descricao = comp.descricao,
  marca = comp.marca,
  ncm = comp.ncm,
  origem = comp.origem,
  cest = comp.cest,
  cfop = comp.cfop,
  link_fotos = comp.link_fotos,
  imagens_extra = comp.imagens_extra,
  expedicao_override_linha = comp.expedicao_override_linha,
  data_lancamento = comp.data_lancamento,
  dimensoes_pacote = comp.dimensoes_pacote,
  comprimento_cm = case when comp.comprimento_cm is not null
    then round(comp.comprimento_cm * power(greatest(kpc.qtd_total, 1)::numeric, 1.0/3.0), 1) end,
  largura_cm = case when comp.largura_cm is not null
    then round(comp.largura_cm * power(greatest(kpc.qtd_total, 1)::numeric, 1.0/3.0), 1) end,
  altura_cm = case when comp.altura_cm is not null
    then round(comp.altura_cm * power(greatest(kpc.qtd_total, 1)::numeric, 1.0/3.0), 1) end,
  peso_liquido_kg = nullif(kp.peso_liquido_total, 0),
  peso_bruto_kg = nullif(kp.peso_bruto_total, 0),
  detalhes_produto_json = case when comp.detalhes_produto_json is not null then
    jsonb_set(
      jsonb_set(comp.detalhes_produto_json, '{infoBasica,nomeProduto}', to_jsonb(k.nome_produto), true),
      '{infoBasica,categoria}', to_jsonb(comp.categoria), true
    )
  end
from kit_primeiro_componente kpc
join public.skus comp
  on comp.fornecedor_id = kpc.fornecedor_id
 and comp.org_id = kpc.org_id
 and upper(comp.sku) = upper(kpc.primeiro_sku)
join kit_pesos kp on kp.kit_id = kpc.kit_id
where k.id = kpc.kit_id;
