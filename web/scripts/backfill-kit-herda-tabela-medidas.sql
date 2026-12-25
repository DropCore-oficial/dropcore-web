-- 2026-12-25 — Backfill: kit herda a tabela de medidas do componente.
--
-- Causa (achado do Sr Stark): a RPC fn_sku_kit_criar_familia copia o
-- detalhes_produto_json do componente (que inclui medidas) pro kit, mas a tabela
-- canônica `produto_tabela_medidas` é por grupo_key e NUNCA era criada pro grupo do
-- kit — então a tela de edição/consulta do kit (que lê dessa tabela) aparecia vazia.
-- Corrigido na origem em app/api/org/kits/route.ts (copia a tabela do componente
-- após criar a família). Este script cura os kits já existentes.
--
-- Medidas NÃO escalam com a quantidade: o corpo de quem veste e o tamanho de cada peça
-- são os mesmos do componente; só a EMBALAGEM escala, e essa mora em skus.*_cm. Cópia
-- direta da tabela (peça + corporais + equivalência).

insert into public.produto_tabela_medidas
  (grupo_key, tipo_produto, medidas, medidas_corporais, equivalencias, atualizado_em)
select
  k.sku,                         -- grupo do kit (pai, cor/tamanho null)
  tc.tipo_produto, tc.medidas, tc.medidas_corporais, tc.equivalencias, now()
from public.skus k
join public.produto_tabela_medidas tc
  on tc.grupo_key = left(upper(k.kit_componentes->0->>'sku'), length(k.kit_componentes->0->>'sku') - 3) || '000'
where k.kit_componentes is not null
  and k.cor is null and k.tamanho is null
on conflict (grupo_key) do update
  set tipo_produto = excluded.tipo_produto,
      medidas = excluded.medidas,
      medidas_corporais = excluded.medidas_corporais,
      equivalencias = excluded.equivalencias,
      atualizado_em = now();
