-- 2026-12-18 — KIT: suporte a "cores variadas" (combo de 2+ componentes por variante).
-- Aprovado pelo Sr Stark: "djulio coloca um produto com mais de uma cor, quero poder
-- combinar essas cores diferentes, não uma única cor".
--
-- Muda o contrato da RPC fn_sku_kit_criar_familia: cada variante agora recebe uma LISTA
-- de componentes (sku+quantidade), não mais 1 componente só. Isso cobre os dois modos
-- com a MESMA função:
--   - "Cor única": 1 componente por variante, quantidade=N (ex: 2× camisa branca P)
--   - "Cores variadas": 2+ componentes por variante (ex: 1× camisa branca P + 1× azul P)
-- O motor (submitSellerErpPedido) e o trigger de estoque (fn_skus_kit_estoque_recalc)
-- JÁ suportavam múltiplos componentes desde o desenho original de kit_componentes
-- (sempre foi uma lista) — nenhum dos dois precisa mudar.
--
-- Assinatura muda (remove p_quantidade_por_kit — a quantidade agora vem embutida em
-- cada componente da receita) — DROP explícito da versão antiga antes de criar.
-- Kits já criados com a versão anterior (ex: DIEKIT001000..004) continuam funcionando
-- sem nenhuma alteração: o formato final gravado em skus.kit_componentes não mudou.

drop function if exists public.fn_sku_kit_criar_familia(uuid, uuid, text, text, int, jsonb, numeric);

create function public.fn_sku_kit_criar_familia(
  p_org_id uuid,
  p_fornecedor_id uuid,
  p_prefixo text,
  p_nome_produto text,
  p_variantes jsonb, -- [{cor, tamanho, componentes: [{sku, quantidade}]}]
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
  v_componentes jsonb;
  v_componente jsonb;
  v_idx int := 0;
  v_comp public.skus%rowtype;
  v_sku_novo text;
  v_estoque int;
  v_custo numeric;
  v_peso numeric;
  v_receita jsonb;
  v_categoria text;
  v_imagem text;
  v_fornecedor_org_id uuid;
  v_qtd int;
  v_estoque_item int;
begin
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

  -- Validação de TUDO antes de inserir qualquer coisa (falha limpa, sem família pela metade).
  for v_variante in select * from jsonb_array_elements(p_variantes)
  loop
    v_componentes := v_variante->'componentes';
    if v_componentes is null or jsonb_array_length(v_componentes) = 0 or jsonb_array_length(v_componentes) > 6 then
      raise exception 'Cada variante precisa de 1 a 6 componentes';
    end if;
    for v_componente in select * from jsonb_array_elements(v_componentes)
    loop
      v_qtd := (v_componente->>'quantidade')::int;
      if v_qtd is null or v_qtd < 1 or v_qtd > 6 then
        raise exception 'Quantidade do componente % deve ser entre 1 e 6', v_componente->>'sku';
      end if;
      select * into v_comp
      from public.skus c
      where c.org_id = p_org_id
        and c.fornecedor_id = p_fornecedor_id
        and upper(c.sku) = upper(v_componente->>'sku')
        and c.status = 'ativo'
      limit 1;
      if v_comp.id is null then
        raise exception 'Componente % não encontrado/ativo neste fornecedor', v_componente->>'sku';
      end if;
      if v_comp.kit_componentes is not null then
        raise exception 'Componente % é um kit — kit de kit não é permitido', v_comp.sku;
      end if;
    end loop;
  end loop;

  -- Loop único: idx=0 gera o PAI (cor/tamanho null, mesma receita da 1ª variante da
  -- lista — simplificação segura: comprar o "pai" do kit debita o mesmo que a 1ª opção
  -- do anúncio), idx=1..N gera as variantes filhas. Mesmo cálculo pros dois.
  for v_variante in select * from jsonb_array_elements(p_variantes)
  loop
    v_receita := '[]'::jsonb;
    v_estoque := null;
    v_custo := 0;
    v_peso := 0;
    v_categoria := null;
    v_imagem := null;

    for v_componente in select * from jsonb_array_elements(v_variante->'componentes')
    loop
      select * into v_comp
      from public.skus c
      where c.org_id = p_org_id
        and c.fornecedor_id = p_fornecedor_id
        and upper(c.sku) = upper(v_componente->>'sku')
        and c.status = 'ativo'
      limit 1;

      if v_categoria is null then
        v_categoria := v_comp.categoria;
        v_imagem := v_comp.imagem_url;
        v_fornecedor_org_id := v_comp.fornecedor_org_id;
      end if;

      v_qtd := (v_componente->>'quantidade')::int;
      v_estoque_item := greatest(
        floor(greatest(coalesce(v_comp.estoque_atual,0) - greatest(coalesce(v_comp.estoque_reservado,0),0), 0)::numeric
              / v_qtd)::int, 0);
      v_estoque := least(coalesce(v_estoque, v_estoque_item), v_estoque_item);
      v_custo := v_custo + v_comp.custo_base * v_qtd;
      if v_comp.peso_kg is not null then v_peso := v_peso + v_comp.peso_kg * v_qtd; end if;
      v_receita := v_receita || jsonb_build_object('sku', v_comp.sku, 'quantidade', v_qtd);
    end loop;

    if v_idx = 0 then
      v_sku_novo := v_base || lpad(v_num_kit::text, 3, '0') || '000';
    else
      v_sku_novo := v_base || lpad(v_num_kit::text, 3, '0') || lpad(v_idx::text, 3, '0');
    end if;

    insert into public.skus (
      org_id, fornecedor_id, fornecedor_org_id, sku, nome_produto, cor, tamanho,
      categoria, status, custo_base, custo_dropcore,
      estoque_atual, estoque_reservado, estoque_minimo,
      peso_kg, imagem_url, kit_componentes
    ) values (
      p_org_id, p_fornecedor_id, v_fornecedor_org_id, v_sku_novo, p_nome_produto,
      case when v_idx = 0 then null else v_variante->>'cor' end,
      case when v_idx = 0 then null else v_variante->>'tamanho' end,
      v_categoria, 'ativo', coalesce(p_custo_base_kit, v_custo), null,
      v_estoque, 0, 0,
      nullif(v_peso, 0), v_imagem, v_receita
    );

    sku := v_sku_novo;
    cor := case when v_idx = 0 then null else v_variante->>'cor' end;
    tamanho := case when v_idx = 0 then null else v_variante->>'tamanho' end;
    estoque_atual := v_estoque;
    custo_base := coalesce(p_custo_base_kit, v_custo);
    return next;

    v_idx := v_idx + 1;
  end loop;
end;
$$;

revoke all on function public.fn_sku_kit_criar_familia(uuid, uuid, text, text, jsonb, numeric) from public;
grant execute on function public.fn_sku_kit_criar_familia(uuid, uuid, text, text, jsonb, numeric) to service_role;
