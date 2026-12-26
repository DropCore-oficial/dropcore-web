-- 2026-12-25 — Data-fix: busto das camisetas Djulios (e kits) = largura + 2 cm ("regra B").
-- APLICADO EM PRODUÇÃO 25/12 ~23h20.
--
-- Contexto: ML exige GARMENT_CHEST_WIDTH (largura do peito, peça deitada) na guia de
-- camiseta; o cadastro da Djulios só tinha "largura", que o Sr Stark confirmou ser a
-- largura NA CINTURA (slim fit, peito ≈ cintura + 2 cm na largura). Decisão explícita
-- dele ("ta sobe a B"): busto = largura + 2, aplicado UMA VEZ nesses grupos — NÃO é
-- conversão automática do sistema (a tentativa de sinônimo automático foi revertida no
-- mesmo dia, ver dd226a9). Quando a Djulios medir o peito real, corrigir no cadastro.
--
-- Grupos: DJU006000 (masculina), DJU007000 (feminina), DJUKIT001000/DJUKIT002000 (kits —
-- a herança automática da tabela só roda na CRIAÇÃO do kit, correção posterior não
-- propaga, por isso os kits entram direto aqui). Idempotente (não mexe onde busto já existe).

update public.produto_tabela_medidas t
set medidas = (
  select jsonb_object_agg(e.k, e.v || case when e.v ? 'largura' and not (e.v ? 'busto')
    then jsonb_build_object('busto', (e.v->>'largura')::numeric + 2) else '{}'::jsonb end)
  from jsonb_each(t.medidas) as e(k, v)
), atualizado_em = now()
where grupo_key in ('DJU006000','DJU007000','DJUKIT001000','DJUKIT002000');

update public.skus s
set detalhes_produto_json = jsonb_set(
  s.detalhes_produto_json, '{medidas,linhas}',
  (select jsonb_agg(l || case when l ? 'largura' and not (l ? 'busto')
     then jsonb_build_object('busto', (l->>'largura')::numeric + 2) else '{}'::jsonb end)
   from jsonb_array_elements(s.detalhes_produto_json->'medidas'->'linhas') as l)
)
where (s.sku like 'DJU006%' or s.sku like 'DJU007%' or s.sku like 'DJUKIT001%' or s.sku like 'DJUKIT002%')
  and jsonb_typeof(s.detalhes_produto_json->'medidas'->'linhas') = 'array';
