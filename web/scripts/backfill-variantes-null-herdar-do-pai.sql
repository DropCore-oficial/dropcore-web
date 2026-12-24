-- 2026-12-24 — Backfill null-only EXECUTADO em produção (86 linhas): filho com campo
-- NULL herda o valor do pai da família (prefixo do SKU menos os 3 últimos dígitos).
-- NUNCA sobrescreve valor existente (coalesce) — divergência não-null pode ser
-- intencional e não dá pra saber a direção certa automaticamente.
--
-- Contexto: até hoje editar campo compartilhado numa variante não propagava pros
-- irmãos, e `grupo-adicionar-variantes` criava filho herdando só 8 campos do pai —
-- as duas causas foram corrigidas (RPC fn_sku_propagar_campos_compartilhados +
-- herança completa na rota). Este script curou o estoque de dados antigo.
-- Diagnóstico de 2026-12-24 bateu com a tese: variantes de sufixo alto (adicionadas
-- depois) de DJU/LAR sem marca/categoria/ncm/data_lancamento; filhos CON/DIE sem
-- detalhes_produto_json/dims.
--
-- Também re-rodado na sequência o backfill dos kits
-- (backfill-kits-existentes-herdar-dados-produto-base.sql) — os kits do Consenso
-- tinham herdado dados pobres do componente CON001001 antes da cura — e um patch
-- pontual explícito: descricao rica de CON001000 → CON001001..005 (lá o valor era
-- não-null, a genérica de fábrica; decisão explícita do Sr Stark, fora do null-only).

with pais as (
  select s.id, s.org_id, s.fornecedor_id,
         left(upper(s.sku), length(s.sku)-3) as prefixo, length(s.sku) as len,
         s.descricao, s.marca, s.categoria, s.ncm, s.origem, s.cest, s.cfop,
         s.comprimento_cm, s.largura_cm, s.altura_cm,
         s.peso_kg, s.peso_liquido_kg, s.peso_bruto_kg,
         s.dimensoes_pacote, s.data_lancamento, s.expedicao_override_linha,
         s.detalhes_produto_json
  from public.skus s
  where upper(s.sku) ~ '^[A-Z]+[0-9]{3}000$'
)
update public.skus f
set descricao = coalesce(f.descricao, p.descricao),
    marca = coalesce(f.marca, p.marca),
    categoria = coalesce(f.categoria, p.categoria),
    ncm = coalesce(f.ncm, p.ncm),
    origem = coalesce(f.origem, p.origem),
    cest = coalesce(f.cest, p.cest),
    cfop = coalesce(f.cfop, p.cfop),
    comprimento_cm = coalesce(f.comprimento_cm, p.comprimento_cm),
    largura_cm = coalesce(f.largura_cm, p.largura_cm),
    altura_cm = coalesce(f.altura_cm, p.altura_cm),
    peso_kg = coalesce(f.peso_kg, p.peso_kg),
    peso_liquido_kg = coalesce(f.peso_liquido_kg, p.peso_liquido_kg),
    peso_bruto_kg = coalesce(f.peso_bruto_kg, p.peso_bruto_kg),
    dimensoes_pacote = coalesce(f.dimensoes_pacote, p.dimensoes_pacote),
    data_lancamento = coalesce(f.data_lancamento, p.data_lancamento),
    expedicao_override_linha = coalesce(f.expedicao_override_linha, p.expedicao_override_linha),
    detalhes_produto_json = case
      when f.detalhes_produto_json is null and p.detalhes_produto_json is not null then
        case when f.nome_produto is not null
          then jsonb_set(p.detalhes_produto_json, '{infoBasica,nomeProduto}', to_jsonb(f.nome_produto), true)
          else p.detalhes_produto_json end
      else f.detalhes_produto_json end
from pais p
where f.org_id = p.org_id
  and f.fornecedor_id = p.fornecedor_id
  and upper(f.sku) like p.prefixo || '%'
  and length(f.sku) = p.len
  and f.id <> p.id
  and ((f.descricao is null and p.descricao is not null)
    or (f.marca is null and p.marca is not null)
    or (f.categoria is null and p.categoria is not null)
    or (f.ncm is null and p.ncm is not null)
    or (f.origem is null and p.origem is not null)
    or (f.cest is null and p.cest is not null)
    or (f.cfop is null and p.cfop is not null)
    or (f.comprimento_cm is null and p.comprimento_cm is not null)
    or (f.largura_cm is null and p.largura_cm is not null)
    or (f.altura_cm is null and p.altura_cm is not null)
    or (f.peso_kg is null and p.peso_kg is not null)
    or (f.peso_liquido_kg is null and p.peso_liquido_kg is not null)
    or (f.peso_bruto_kg is null and p.peso_bruto_kg is not null)
    or (f.dimensoes_pacote is null and p.dimensoes_pacote is not null)
    or (f.data_lancamento is null and p.data_lancamento is not null)
    or (f.expedicao_override_linha is null and p.expedicao_override_linha is not null)
    or (f.detalhes_produto_json is null and p.detalhes_produto_json is not null))
returning f.sku;
