-- 2026-12-17 — KITS (lógica UpSeller): receita em jsonb + estoque derivado por trigger
-- + RPC de criação da família de variantes. Aprovado pelo Sr Stark nesta data.
--
-- Convenção de SKU travada com ele: PREFIXO-KIT-PPPVVV (ex: DIE-KIT-001001 =
-- kit-produto 001, variante 001). Bloco do produto muda por kit diferente; bloco da
-- variante muda por cor/tamanho — espelho exato dos SKUs normais (DIE001001).
--
-- Desenho:
-- 1) `skus.kit_componentes` jsonb — a RECEITA: [{"sku":"DIE001001","quantidade":2}].
--    NULL = produto físico normal (99,9% das linhas). Kit é linha normal de skus
--    (aparece no catálogo, tem custo, foto, etc.), mas estoque é DERIVADO.
-- 2) Trigger em skus: qualquer mudança de estoque_atual/estoque_reservado de um
--    produto físico recalcula estoque_atual de todo kit que o referencia:
--    min(floor((estoque - reservado) / quantidade_na_receita)). Materializar o estoque
--    do kit na própria linha faz TODAS as telas, syncs (ML/TikTok) e a trava ≤3
--    funcionarem sem mudança — o kit vira um SKU comum aos olhos do resto do sistema.
--    Kit nunca é componente de kit (sem aninhamento) — o trigger ignora linhas de kit,
--    então não há recursão.
-- 3) RPC fn_sku_kit_criar_familia (regra 9: escrita nova só via RPC, service_role):
--    cria a família inteira de variantes de um kit numa transação, alocando o próximo
--    número de kit-produto do fornecedor com advisory lock (sem corrida).
--    estoque_minimo do kit = 0 de propósito: alerta de repor é do COMPONENTE físico.

begin;

-- ============================================================================
-- 1. Coluna da receita + índice parcial (poucas linhas de kit; o índice cobre o
--    WHERE kit_componentes is not null do trigger e das consultas de kit)
-- ============================================================================
alter table public.skus add column if not exists kit_componentes jsonb;

create index if not exists idx_skus_kit_por_fornecedor
  on public.skus (fornecedor_id)
  where kit_componentes is not null;

-- Busca de componente por código case-insensitive (trigger e RPC usam
-- upper(sku) = upper(X)) — o ux_skus_org_sku existente é btree simples em sku e NÃO
-- atende expressão upper(); sem este, o join do trigger viraria Seq Scan conforme o
-- catálogo crescer (checklist "RPC índice", auditado em 2026-12-17).
create index if not exists idx_skus_fornecedor_sku_upper
  on public.skus (fornecedor_id, upper(sku));

-- ============================================================================
-- 2. Trigger: estoque do kit sempre derivado dos componentes
-- ============================================================================
create or replace function public.fn_skus_kit_estoque_recalc()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  -- Linha de kit não dispara recálculo (kit não é componente de kit) — evita recursão.
  if new.kit_componentes is not null then
    return new;
  end if;

  update public.skus k
  set estoque_atual = sub.estoque_kit
  from (
    select k2.id,
      coalesce(
        min(
          floor(
            greatest(coalesce(c.estoque_atual, 0) - greatest(coalesce(c.estoque_reservado, 0), 0), 0)::numeric
            / nullif((comp->>'quantidade')::int, 0)
          )
        ),
      0)::int as estoque_kit
    from public.skus k2
    cross join lateral jsonb_array_elements(k2.kit_componentes) comp
    join public.skus c
      on c.fornecedor_id = k2.fornecedor_id
     and upper(c.sku) = upper(comp->>'sku')
    where k2.kit_componentes is not null
      and k2.fornecedor_id = new.fornecedor_id
      and exists (
        select 1 from jsonb_array_elements(k2.kit_componentes) x
        where upper(x->>'sku') = upper(new.sku)
      )
    group by k2.id
  ) sub
  where k.id = sub.id
    and k.estoque_atual is distinct from sub.estoque_kit;

  return new;
end;
$$;

revoke all on function public.fn_skus_kit_estoque_recalc() from public;

drop trigger if exists trg_skus_kit_estoque_recalc on public.skus;
create trigger trg_skus_kit_estoque_recalc
  after insert or update of estoque_atual, estoque_reservado on public.skus
  for each row execute function public.fn_skus_kit_estoque_recalc();

-- ============================================================================
-- 3. RPC de criação da família do kit (uma chamada = todas as variantes)
--    p_variantes: [{"componente_sku":"DIE001001","cor":"Branco","tamanho":"P"}, ...]
--    p_custo_base_kit null = soma dos componentes (sem preço promocional)
-- ============================================================================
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
  v_num_kit int;
  v_variante jsonb;
  v_idx int := 0;
  v_comp public.skus%rowtype;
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

  -- Sem corrida na numeração do kit-produto deste fornecedor.
  perform pg_advisory_xact_lock(hashtext(p_fornecedor_id::text || '-kit'));

  select coalesce(max((regexp_match(s.sku, '^' || upper(p_prefixo) || '-KIT-(\d{3})\d{3}$'))[1]::int), 0) + 1
    into v_num_kit
  from public.skus s
  where s.fornecedor_id = p_fornecedor_id
    and s.kit_componentes is not null;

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

    v_sku_novo := upper(p_prefixo) || '-KIT-' || lpad(v_num_kit::text, 3, '0') || lpad(v_idx::text, 3, '0');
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

commit;
