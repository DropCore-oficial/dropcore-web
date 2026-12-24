-- 2026-12-17 — CORREÇÃO do kit (aprovada pelo Sr Stark na mesma data, "fez merda,
-- KIT tem que ter pai, e as variantes é filho igual anúncio normal"):
--
-- 1) SKU do kit SEM hífens: PREFIXOKITpppvvv (ex: DIEKIT001001, pai DIEKIT001000).
--    O formato anterior DIE-KIT-001001 quebrava o agrupador das telas
--    (regex ^[A-Z]+\d{3}\d{3}$ em paiKey) — cada variante virava um card solto
--    "Variantes (1)" em vez de 1 card com Variantes (4).
-- 2) A RPC agora cria a LINHA PAI (vvv=000, sem cor/tamanho) + as variantes filhas,
--    espelho exato do produto físico (DIE001000 + DIE001001..004). A receita do pai
--    aponta pro pai físico correspondente quando existir (DIEKIT001000 → 2×DIE001000),
--    senão pro componente da 1ª variante — assim até o pai tem estoque derivado e
--    vender o pai por engano expande certo no motor.
--
-- Script corretivo (não reescreve o aplicado add-kit-componentes-...sql, regra de
-- migrations). Os 4 kits DIE-KIT-001% criados no formato velho foram DELETADOS antes.

create or replace function public.fn_sku_kit_criar_familia(
  p_org_id uuid,
  p_fornecedor_id uuid,
  p_prefixo text,
  p_nome_produto text,
  p_quantidade_por_kit int,
  p_variantes jsonb,
  p_custo_base_kit numeric default null
)
returns table(sku text, cor text, tamanho text, estoque_atual int, custo_base numeric)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_base text;
  v_num_kit int;
  v_variante jsonb;
  v_idx int := 0;
  v_comp public.skus%rowtype;
  v_comp_pai public.skus%rowtype;
  v_pai_fisico_sku text;
  v_sku_novo text;
  v_estoque int;
  v_custo numeric;
begin
  if p_quantidade_por_kit is null or p_quantidade_por_kit < 1 or p_quantidade_por_kit > 6 then
    raise exception 'quantidade_por_kit deve ser entre 1 e 6';
  end if;
  if p_variantes is null or jsonb_array_length(p_variantes) = 0 then
    raise exception 'p_variantes vazio';
  end if;
  if p_prefixo is null or btrim(p_prefixo) = '' then
    raise exception 'p_prefixo obrigatório';
  end if;

  v_base := upper(regexp_replace(p_prefixo, '[^A-Za-z]', '', 'g')) || 'KIT';

  perform pg_advisory_xact_lock(hashtext(p_fornecedor_id::text || '-kit'));

  select coalesce(max((regexp_match(s.sku, '^' || v_base || '(\d{3})\d{3}$'))[1]::int), 0) + 1
    into v_num_kit
  from public.skus s
  where s.fornecedor_id = p_fornecedor_id
    and s.kit_componentes is not null;

  -- ===== LINHA PAI (vvv=000): receita aponta pro pai físico quando existir =====
  select * into v_comp
  from public.skus c
  where c.org_id = p_org_id
    and c.fornecedor_id = p_fornecedor_id
    and upper(c.sku) = upper(p_variantes->0->>'componente_sku')
    and c.status = 'ativo'
  limit 1;
  if v_comp.id is null then
    raise exception 'Componente % não encontrado/ativo neste fornecedor', p_variantes->0->>'componente_sku';
  end if;

  v_pai_fisico_sku := left(v_comp.sku, length(v_comp.sku) - 3) || '000';
  select * into v_comp_pai
  from public.skus c
  where c.org_id = p_org_id
    and c.fornecedor_id = p_fornecedor_id
    and upper(c.sku) = upper(v_pai_fisico_sku)
    and c.status = 'ativo'
    and c.kit_componentes is null
  limit 1;
  if v_comp_pai.id is null then
    v_comp_pai := v_comp; -- sem pai físico: receita do pai do kit usa a 1ª variante
  end if;

  v_sku_novo := v_base || lpad(v_num_kit::text, 3, '0') || '000';
  v_estoque := greatest(
    floor(greatest(coalesce(v_comp_pai.estoque_atual,0) - greatest(coalesce(v_comp_pai.estoque_reservado,0),0), 0)::numeric
          / p_quantidade_por_kit)::int, 0);
  v_custo := coalesce(p_custo_base_kit, v_comp_pai.custo_base * p_quantidade_por_kit);

  insert into public.skus (
    org_id, fornecedor_id, fornecedor_org_id, sku, nome_produto, cor, tamanho,
    categoria, status, custo_base, custo_dropcore,
    estoque_atual, estoque_reservado, estoque_minimo,
    peso_kg, imagem_url, kit_componentes
  ) values (
    p_org_id, p_fornecedor_id, v_comp_pai.fornecedor_org_id, v_sku_novo, p_nome_produto,
    null, null,
    v_comp_pai.categoria, 'ativo', v_custo, null,
    v_estoque, 0, 0,
    case when v_comp_pai.peso_kg is not null then v_comp_pai.peso_kg * p_quantidade_por_kit end,
    v_comp_pai.imagem_url,
    jsonb_build_array(jsonb_build_object('sku', v_comp_pai.sku, 'quantidade', p_quantidade_por_kit))
  );

  sku := v_sku_novo; cor := null; tamanho := null;
  estoque_atual := v_estoque; custo_base := v_custo;
  return next;

  -- ===== VARIANTES FILHAS (vvv=001+) =====
  for v_variante in select * from jsonb_array_elements(p_variantes)
  loop
    v_idx := v_idx + 1;

    select * into v_comp
    from public.skus c
    where c.org_id = p_org_id
      and c.fornecedor_id = p_fornecedor_id
      and upper(c.sku) = upper(v_variante->>'componente_sku')
      and c.status = 'ativo'
    limit 1;

    if v_comp.id is null then
      raise exception 'Componente % não encontrado/ativo neste fornecedor', v_variante->>'componente_sku';
    end if;
    if v_comp.kit_componentes is not null then
      raise exception 'Componente % é um kit — kit de kit não é permitido', v_comp.sku;
    end if;

    v_sku_novo := v_base || lpad(v_num_kit::text, 3, '0') || lpad(v_idx::text, 3, '0');
    v_estoque := greatest(
      floor(greatest(coalesce(v_comp.estoque_atual,0) - greatest(coalesce(v_comp.estoque_reservado,0),0), 0)::numeric
            / p_quantidade_por_kit)::int, 0);
    v_custo := coalesce(p_custo_base_kit, v_comp.custo_base * p_quantidade_por_kit);

    insert into public.skus (
      org_id, fornecedor_id, fornecedor_org_id, sku, nome_produto, cor, tamanho,
      categoria, status, custo_base, custo_dropcore,
      estoque_atual, estoque_reservado, estoque_minimo,
      peso_kg, imagem_url, kit_componentes
    ) values (
      p_org_id, p_fornecedor_id, v_comp.fornecedor_org_id, v_sku_novo, p_nome_produto,
      v_variante->>'cor', v_variante->>'tamanho',
      v_comp.categoria, 'ativo', v_custo, null,
      v_estoque, 0, 0,
      case when v_comp.peso_kg is not null then v_comp.peso_kg * p_quantidade_por_kit end,
      v_comp.imagem_url,
      jsonb_build_array(jsonb_build_object('sku', v_comp.sku, 'quantidade', p_quantidade_por_kit))
    );

    sku := v_sku_novo; cor := v_variante->>'cor'; tamanho := v_variante->>'tamanho';
    estoque_atual := v_estoque; custo_base := v_custo;
    return next;
  end loop;
end;
$$;

revoke all on function public.fn_sku_kit_criar_familia(uuid, uuid, text, text, int, jsonb, numeric) from public;
grant execute on function public.fn_sku_kit_criar_familia(uuid, uuid, text, text, int, jsonb, numeric) to service_role;
