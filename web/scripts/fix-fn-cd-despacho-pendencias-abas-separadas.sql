-- Corrige fn_cd_despacho_pendencias_lista: troca a aba única "Pendências" (misturava 5
-- status) por contagem individual por status — achado 2026-12-03 (Sr Stark): fornecedor
-- (app/fornecedor/pedidos/page.tsx) não tem aba "Pendências" genérica, tem Erro/Sem
-- estoque/Bloqueado como abas separadas lado a lado com Buffer/Pra enviar/etc. CD devia
-- seguir o mesmo padrão em vez de inventar um agrupamento novo.
-- Mesmo racional de fn_cd_despacho_lista: contagens sempre calculadas pras 5, independente
-- de qual p_status foi pedido — assim os badges das outras abas não zeram.

drop function if exists public.fn_cd_despacho_pendencias_lista(uuid, uuid, integer, integer);

create function public.fn_cd_despacho_pendencias_lista(
  p_org_id uuid,
  p_status text default null,
  p_fornecedor_id uuid default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  pedido_id uuid,
  seller_id uuid,
  seller_nome text,
  fornecedor_id uuid,
  fornecedor_nome text,
  nome_produto text,
  marketplace_numero text,
  valor_total numeric,
  status text,
  motivo_bloqueio text,
  criado_em timestamptz,
  total_count bigint,
  total_count_erro bigint,
  total_count_sem_estoque bigint,
  total_count_bloqueado bigint,
  total_count_fora_catalogo bigint,
  total_count_anuncio_sem_sku bigint
)
language sql
security definer
set search_path to 'public'
as $function$
  with elegiveis as (
    select
      p.id as pedido_id,
      p.seller_id,
      s.nome as seller_nome,
      p.fornecedor_id,
      f.nome as fornecedor_nome,
      p.nome_produto,
      p.marketplace_numero,
      p.valor_total,
      p.status,
      p.motivo_bloqueio,
      p.criado_em
    from public.pedidos p
    join public.fornecedores f on f.id = p.fornecedor_id
    left join public.sellers s on s.id = p.seller_id
    where p.org_id = p_org_id
      and p.e_teste = false
      and f.opera_no_cd = true
      and p.status in ('bloqueado', 'erro_saldo', 'pendente_estoque', 'produto_nao_vinculado', 'anuncio_sem_sku')
      and (p_fornecedor_id is null or p.fornecedor_id = p_fornecedor_id)
  ),
  contagens as (
    select
      count(*) filter (where status = 'erro_saldo') as erro,
      count(*) filter (where status = 'pendente_estoque') as sem_estoque,
      count(*) filter (where status = 'bloqueado') as bloqueado,
      count(*) filter (where status = 'produto_nao_vinculado') as fora_catalogo,
      count(*) filter (where status = 'anuncio_sem_sku') as anuncio_sem_sku
    from elegiveis
  ),
  filtrado as (
    select * from elegiveis where p_status is null or status = p_status
  ),
  filtrado_total as (
    select count(*) as total from filtrado
  ),
  paginado as (
    select * from filtrado order by criado_em asc limit p_limit offset p_offset
  )
  select
    pg.pedido_id, pg.seller_id, pg.seller_nome, pg.fornecedor_id, pg.fornecedor_nome,
    pg.nome_produto, pg.marketplace_numero, pg.valor_total, pg.status, pg.motivo_bloqueio,
    pg.criado_em,
    ft.total::bigint as total_count,
    c.erro::bigint as total_count_erro,
    c.sem_estoque::bigint as total_count_sem_estoque,
    c.bloqueado::bigint as total_count_bloqueado,
    c.fora_catalogo::bigint as total_count_fora_catalogo,
    c.anuncio_sem_sku::bigint as total_count_anuncio_sem_sku
  from contagens c
  cross join filtrado_total ft
  left join paginado pg on true;
$function$;

revoke all on function public.fn_cd_despacho_pendencias_lista(uuid, text, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.fn_cd_despacho_pendencias_lista(uuid, text, uuid, integer, integer) to service_role;
