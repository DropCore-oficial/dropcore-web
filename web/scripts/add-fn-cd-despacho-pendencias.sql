-- Nova aba "Pendências" na fila de despacho do CD (/admin/cd → "Pedidos pra despachar").
-- Achado 2026-12-03 (conversa com Sr Stark): pedido com status bloqueado/erro_saldo/
-- pendente_estoque/produto_nao_vinculado/anuncio_sem_sku, de fornecedor que opera no CD,
-- fica 100% invisível pra funcionária do CD — ela pode já ter o produto fisicamente
-- conferido no estoque sem nenhuma pista de por que aquele pedido nunca despacha.
--
-- Não reaproveita fn_cd_despacho_lista (que monta por PACOTE via pedido_itens) porque
-- pedido nesses status, em especial produto_nao_vinculado/anuncio_sem_sku, pode não ter
-- nenhuma linha em pedido_itens ainda (SKU nunca foi casado) — confirmado ao vivo: dos 365
-- pedidos produto_nao_vinculado reais hoje, nenhum tem pedido_itens. `pedidos.fornecedor_id`
-- já existe direto na tabela (sem depender de pedido_itens), então o filtro por
-- fornecedores.opera_no_cd sai direto dali.
--
-- Índice: idx_pedidos_org_status (org_id, status) e idx_pedidos_fornecedor (fornecedor_id)
-- já existem (criados em create-rpc-cd-despacho-lista-unificada.sql e antes) — cobrem o
-- filtro e o join desta função sem precisar de índice novo (conferir com EXPLAIN ANALYZE).

create or replace function public.fn_cd_despacho_pendencias_lista(
  p_org_id uuid,
  p_fornecedor_id uuid default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  pedido_id uuid,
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
    pg.pedido_id, pg.fornecedor_id, pg.fornecedor_nome, pg.nome_produto, pg.marketplace_numero,
    pg.valor_total, pg.status, pg.motivo_bloqueio, pg.criado_em,
    t.c::bigint as total_count
  from total t
  left join paginado pg on true;
$function$;

revoke all on function public.fn_cd_despacho_pendencias_lista(uuid, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.fn_cd_despacho_pendencias_lista(uuid, uuid, integer, integer) to service_role;
