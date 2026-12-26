-- 2026-12-25 — Data-fix complementar ao datafix-busto-camisetas-djulios-regra-b.sql.
-- APLICADO EM PRODUÇÃO 25/12 ~23h40. (Script novo de propósito — nunca reescrever
-- script já aplicado.)
--
-- O ML recusa a guia quando dois tamanhos têm o MESMO valor de GARMENT_CHEST_WIDTH
-- ("Duplicated measure ... was found in row SIZE GG"): a tabela da Djulios tem G e GG
-- com a mesma largura (52), então a regra B gerou busto 54/54. Decisão do Sr Stark
-- ("grava 55 entt"): GG = 55 na camiseta masculina e no kit masculino.

update public.produto_tabela_medidas t
set medidas = jsonb_set(t.medidas, '{GG,busto}', '55'::jsonb), atualizado_em = now()
where grupo_key in ('DJU006000','DJUKIT001000') and t.medidas ? 'GG';

update public.skus s
set detalhes_produto_json = jsonb_set(
  s.detalhes_produto_json, '{medidas,linhas}',
  (select jsonb_agg(case when l->>'tamanho' = 'GG' then l || '{"busto":55}'::jsonb else l end)
   from jsonb_array_elements(s.detalhes_produto_json->'medidas'->'linhas') as l)
)
where (s.sku like 'DJU006%' or s.sku like 'DJUKIT001%')
  and jsonb_typeof(s.detalhes_produto_json->'medidas'->'linhas') = 'array';
