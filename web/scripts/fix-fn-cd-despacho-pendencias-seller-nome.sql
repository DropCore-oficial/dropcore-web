-- Corrige fn_cd_despacho_pendencias_lista: faltava o seller (quem está vendendo) — só
-- devolvia fornecedor_nome, e o card no front usava esse nome no mesmo lugar em que as
-- outras 4 abas mostram o SELLER, confundindo quem lê (achado 2026-12-03, Sr Stark: via
-- "Consenso" — nome de um FORNECEDOR real — no lugar onde esperava o nome do seller).
-- pedidos.seller_id já existe direto na tabela (sempre preenchido, inclusive em
-- produto_nao_vinculado) — mesmo padrão de fornecedor_id usado no script anterior.

create or replace function public.fn_cd_despacho_pendencias_lista(
  p_org_id uuid,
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
  total_count bigint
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
  total as (
    select count(*) as c from elegiveis
  ),
  paginado as (
    select * from elegiveis order by criado_em asc limit p_limit offset p_offset
  )
  select
    pg.pedido_id, pg.seller_id, pg.seller_nome, pg.fornecedor_id, pg.fornecedor_nome,
    pg.nome_produto, pg.marketplace_numero, pg.valor_total, pg.status, pg.motivo_bloqueio,
    pg.criado_em,
    t.c::bigint as total_count
  from total t
  left join paginado pg on true;
$function$;

revoke all on function public.fn_cd_despacho_pendencias_lista(uuid, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.fn_cd_despacho_pendencias_lista(uuid, uuid, integer, integer) to service_role;
