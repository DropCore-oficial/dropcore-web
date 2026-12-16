-- Fase 4 do TikTok Shop (2026-12-16): vínculo SKU (DropCore) <-> produto/SKU do TikTok.
-- Espelho de seller_mercadolivre_sku_map, populado por job de sync (lê o seller_sku de
-- cada SKU de produto do catálogo via API), não por ação do seller. Diferença de modelo:
-- no TikTok a variação é um "sku" com id próprio dentro do produto — guardamos
-- (tts_product_id, tts_sku_id); o update de estoque é por produto com lista de sku ids.
-- Trilho novo = regra 9: leitura/escrita SÓ via RPC service_role (o mapa do ML é
-- pré-regra-9 e segue com .from(); este aqui já nasce certo).

create table public.seller_tiktokshop_sku_map (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null references public.sellers(id) on delete cascade,
  sku text not null,
  tts_product_id text not null,
  tts_sku_id text not null,
  atualizado_em timestamptz not null default now(),
  -- Chave do upsert do sync (1 linha por SKU do TikTok); o mesmo SKU DropCore pode
  -- aparecer em mais de um produto (republicação), igual no ML.
  unique (seller_id, tts_product_id, tts_sku_id)
);

create index idx_seller_tts_sku_map_seller_sku
  on public.seller_tiktokshop_sku_map (seller_id, sku);

alter table public.seller_tiktokshop_sku_map enable row level security;
-- Deny-all: acesso só via RPCs abaixo (service_role).
revoke all on public.seller_tiktokshop_sku_map from public, anon, authenticated;

-- ============================================================================
-- RPCs (regra 9) — chamadas só por supabaseAdmin a partir de jobs server-side.
-- ============================================================================

-- Upsert em lote do sync — p_linhas: [{sku, tts_product_id, tts_sku_id}, ...].
create or replace function public.fn_seller_tiktokshop_sku_map_upsert_lote(
  p_seller_id uuid,
  p_linhas jsonb
)
returns integer
language sql
security definer
set search_path = public
as $$
  with linhas as (
    select
      (l->>'sku') as sku,
      (l->>'tts_product_id') as tts_product_id,
      (l->>'tts_sku_id') as tts_sku_id
    from jsonb_array_elements(coalesce(p_linhas, '[]'::jsonb)) l
    where coalesce(l->>'sku', '') <> ''
      and coalesce(l->>'tts_product_id', '') <> ''
      and coalesce(l->>'tts_sku_id', '') <> ''
  ), upserted as (
    insert into public.seller_tiktokshop_sku_map (seller_id, sku, tts_product_id, tts_sku_id)
    select p_seller_id, sku, tts_product_id, tts_sku_id from linhas
    on conflict (seller_id, tts_product_id, tts_sku_id) do update set
      sku = excluded.sku,
      atualizado_em = now()
    returning 1
  )
  select count(*)::integer from upserted;
$$;

-- Vínculos de um conjunto de SKUs — caminho do push de estoque.
create or replace function public.fn_seller_tiktokshop_sku_map_por_skus(
  p_seller_id uuid,
  p_skus text[]
)
returns table (sku text, tts_product_id text, tts_sku_id text)
language sql
security definer
set search_path = public
as $$
  select m.sku, m.tts_product_id, m.tts_sku_id
  from public.seller_tiktokshop_sku_map m
  where m.seller_id = p_seller_id
    and upper(m.sku) = any(select upper(s) from unnest(p_skus) s);
$$;

-- Limpeza de produto morto (republicado/excluído no TikTok) — remove tudo que NÃO está
-- na varredura completa atual (lição do ML 2026-11-24: sem delete, produto morto acumula
-- e o push tenta escrever nele pra sempre). p_product_ids vazio = limpa o mapa inteiro.
create or replace function public.fn_seller_tiktokshop_sku_map_limpar(
  p_seller_id uuid,
  p_product_ids text[]
)
returns integer
language sql
security definer
set search_path = public
as $$
  with removidas as (
    delete from public.seller_tiktokshop_sku_map m
    where m.seller_id = p_seller_id
      and not (m.tts_product_id = any(coalesce(p_product_ids, '{}')))
    returning 1
  )
  select count(*)::integer from removidas;
$$;

-- Remove 1 produto específico do mapa — usado quando o push descobre produto excluído.
create or replace function public.fn_seller_tiktokshop_sku_map_delete_product(
  p_seller_id uuid,
  p_product_id text
)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.seller_tiktokshop_sku_map
  where seller_id = p_seller_id and tts_product_id = p_product_id;
$$;

revoke all on function public.fn_seller_tiktokshop_sku_map_upsert_lote(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.fn_seller_tiktokshop_sku_map_por_skus(uuid, text[]) from public, anon, authenticated;
revoke all on function public.fn_seller_tiktokshop_sku_map_limpar(uuid, text[]) from public, anon, authenticated;
revoke all on function public.fn_seller_tiktokshop_sku_map_delete_product(uuid, text) from public, anon, authenticated;

grant execute on function public.fn_seller_tiktokshop_sku_map_upsert_lote(uuid, jsonb) to service_role;
grant execute on function public.fn_seller_tiktokshop_sku_map_por_skus(uuid, text[]) to service_role;
grant execute on function public.fn_seller_tiktokshop_sku_map_limpar(uuid, text[]) to service_role;
grant execute on function public.fn_seller_tiktokshop_sku_map_delete_product(uuid, text) to service_role;
