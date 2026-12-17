-- 2026-12-17 — Prazo de despacho visível nas telas + estoque mínimo padrão.
-- Aprovado pelo Sr Stark nesta data.
--
-- 1) fn_fornecedor_pedidos_lista e fn_cd_despacho_lista passam a devolver
--    sla_prazo_despacho (badge "Despachar até ..." nas telas do fornecedor e do CD).
--    RETURNS TABLE muda => precisa de DROP + CREATE (CREATE OR REPLACE não deixa mudar
--    o tipo de retorno). Grants preservados: só service_role (conferido em produção:
--    proacl = postgres + service_role).
--    No CD (agrupado por pacote): o prazo do pack é o MIN() das pernas (o corte mais
--    apertado manda), e cada perna também leva o próprio prazo dentro do jsonb.
-- 2) skus.estoque_minimo: 0/243 SKUs tinham valor => alerta de estoque baixo era
--    impossível de disparar. Decisão Sr Stark 2026-12-17: aviso em 5 (este script) e
--    bloqueio "anuncia 0" desce de ≤5 pra ≤3 (mudança de código, mesmo pacote).
--
-- Índice do cron de SLA já existe (idx_pedidos_sla_prazo_despacho, parcial em
-- status + sla_prazo_despacho) — conferido antes deste script, nada a criar.

begin;

-- ============================================================================
-- 1a. fn_fornecedor_pedidos_lista — + sla_prazo_despacho (depois de etiqueta_liberada_em)
-- ============================================================================
drop function if exists public.fn_fornecedor_pedidos_lista(uuid, uuid, text[], integer, integer, text, timestamptz, timestamptz, text, text, text);

create function public.fn_fornecedor_pedidos_lista(
  p_org_id uuid,
  p_fornecedor_id uuid,
  p_status text[],
  p_limit integer,
  p_offset integer,
  p_seller_nome text default null::text,
  p_desde timestamp with time zone default null::timestamp with time zone,
  p_ate timestamp with time zone default null::timestamp with time zone,
  p_buffer_ml text default null::text,
  p_etiqueta_impressa text default null::text,
  p_nota_fiscal text default null::text
)
returns table(
  id uuid, seller_id uuid, fornecedor_id uuid, sku_id uuid, nome_produto text,
  preco_venda numeric, valor_fornecedor numeric, status text, motivo_bloqueio text,
  motivo_bloqueio_responsavel text, cancelado_motivo text,
  criado_em timestamp with time zone, etiqueta_pdf_url text, etiqueta_pdf_base64 text,
  etiqueta_impressa_em timestamp with time zone, etiqueta_liberada_em timestamp with time zone,
  sla_prazo_despacho timestamp with time zone,
  marketplace_numero text, marketplace_pack_id text,
  comprador_nome text, comprador_cidade text, comprador_uf text, comprador_fone text,
  referencia_externa text, metodo_envio text, tracking_codigo text, canal_venda text,
  e_teste boolean, ledger_id uuid, pedido_origem_troca_id uuid, pedido_reposicao_id uuid,
  nota_fiscal_pendente boolean,
  total_count bigint, total_count_geral bigint, total_count_pra_enviar bigint,
  total_count_sem_estoque bigint, total_count_buffer bigint, total_count_nota_fiscal bigint,
  total_count_retirada bigint, total_count_erro bigint, total_count_enviados bigint,
  total_count_devolucao bigint, total_count_entregue bigint, total_count_cancelado bigint,
  total_count_bloqueado bigint
)
language sql
security definer
set search_path to 'public'
as $function$
  with base as (
    select p.*,
      coalesce(p.marketplace_pack_id, p.id::text) as pack_key,
      (p.status = 'enviado' and p.canal_venda = 'mercado_livre'
        and p.etiqueta_pdf_url is null and p.etiqueta_pdf_base64 is null
        and coalesce(p.etiqueta_ml_ultimo_erro, '') not ilike '%invoice_pending%') as em_buffer,
      (p.status = 'enviado' and p.canal_venda = 'mercado_livre'
        and p.etiqueta_pdf_url is null and p.etiqueta_pdf_base64 is null
        and p.etiqueta_ml_ultimo_erro ilike '%invoice_pending%') as nota_fiscal_pendente,
      (p.etiqueta_impressa_em is not null) as etiqueta_ja_impressa,
      coalesce(pi_sum.valor_fornecedor_item, p.valor_fornecedor) as valor_fornecedor_item
    from public.pedidos p
    join public.sellers s on s.id = p.seller_id
    left join lateral (
      select sum(pit.valor_fornecedor) as valor_fornecedor_item
      from public.pedido_itens pit
      where pit.pedido_id = p.id and pit.fornecedor_id = p_fornecedor_id
    ) pi_sum on true
    where p.org_id = p_org_id
      and (
        p.fornecedor_id = p_fornecedor_id
        or exists (
          select 1 from public.pedido_itens pit2
          where pit2.pedido_id = p.id and pit2.fornecedor_id = p_fornecedor_id
        )
      )
      and p.e_teste = false
      and p.status not in ('produto_nao_vinculado', 'anuncio_sem_sku')
      and (p_seller_nome is null or p_seller_nome = '' or s.nome ilike '%' || p_seller_nome || '%')
      and (p_desde is null or p.criado_em >= p_desde)
      and (p_ate is null or p.criado_em <= p_ate)
  ),
  pacote_status as (
    select
      pack_key,
      bool_or(status = 'bloqueado') as tem_bloqueado,
      bool_or(status = 'enviado' and not em_buffer and not nota_fiscal_pendente and not etiqueta_ja_impressa) as tem_enviado_pendente,
      bool_or(status = 'pendente_estoque') as tem_sem_estoque,
      bool_or(em_buffer) as tem_buffer,
      bool_or(nota_fiscal_pendente) as tem_nota_fiscal_pendente,
      bool_or(status = 'enviado' and etiqueta_ja_impressa) as tem_retirada,
      bool_or(status = 'erro_saldo') as tem_erro,
      bool_or(status = 'aguardando_repasse') as tem_enviados,
      bool_or(status in ('em_devolucao', 'devolvido', 'devolucao_sem_fornecedor', 'devolucao_nao_procede', 'troca_em_andamento', 'troca_concluida')) as tem_devolucao,
      bool_or(status = 'entregue') as tem_entregue,
      bool_or(status = 'cancelado') as tem_cancelado
    from base
    group by pack_key
  ),
  contagens as (
    select
      count(*) as geral,
      count(*) filter (where tem_bloqueado) as bloqueado,
      count(*) filter (where tem_enviado_pendente) as pra_enviar_enviado,
      count(*) filter (where tem_sem_estoque) as sem_estoque,
      count(*) filter (where tem_buffer) as buffer,
      count(*) filter (where tem_nota_fiscal_pendente) as nota_fiscal,
      count(*) filter (where tem_retirada) as retirada,
      count(*) filter (where tem_erro) as erro,
      count(*) filter (where tem_enviados) as enviados,
      count(*) filter (where tem_devolucao) as devolucao,
      count(*) filter (where tem_entregue) as entregue,
      count(*) filter (where tem_cancelado) as cancelado
    from pacote_status
  ),
  filtrado as (
    select b.*
    from base b
    where (p_status is null or b.status = any(p_status))
      and (
        p_buffer_ml is null
        or (p_buffer_ml = 'somente' and b.em_buffer)
        or (p_buffer_ml = 'excluir' and not b.em_buffer)
      )
      and (
        p_nota_fiscal is null
        or (p_nota_fiscal = 'somente' and b.nota_fiscal_pendente)
        or (p_nota_fiscal = 'excluir' and not b.nota_fiscal_pendente)
      )
      and (
        p_etiqueta_impressa is null
        or (p_etiqueta_impressa = 'somente' and b.etiqueta_ja_impressa)
        or (p_etiqueta_impressa = 'excluir' and not b.etiqueta_ja_impressa)
      )
  ),
  filtrado_total as (
    select count(*) as total from filtrado
  ),
  paginado as (
    select *
    from filtrado
    order by criado_em desc
    limit p_limit offset p_offset
  )
  select
    pg.id, pg.seller_id, p_fornecedor_id as fornecedor_id, pg.sku_id, pg.nome_produto,
    pg.preco_venda, pg.valor_fornecedor_item as valor_fornecedor, pg.status,
    pg.motivo_bloqueio, pg.motivo_bloqueio_responsavel, pg.cancelado_motivo,
    pg.criado_em, pg.etiqueta_pdf_url, pg.etiqueta_pdf_base64,
    pg.etiqueta_impressa_em, pg.etiqueta_liberada_em,
    pg.sla_prazo_despacho,
    pg.marketplace_numero, pg.marketplace_pack_id,
    pg.comprador_nome, pg.comprador_cidade, pg.comprador_uf, pg.comprador_fone,
    pg.referencia_externa, pg.metodo_envio, pg.tracking_codigo, pg.canal_venda,
    pg.e_teste, pg.ledger_id, pg.pedido_origem_troca_id, pg.pedido_reposicao_id,
    pg.nota_fiscal_pendente,
    ft.total::bigint as total_count,
    c.geral::bigint as total_count_geral,
    c.pra_enviar_enviado::bigint as total_count_pra_enviar,
    c.sem_estoque::bigint as total_count_sem_estoque,
    c.buffer::bigint as total_count_buffer,
    c.nota_fiscal::bigint as total_count_nota_fiscal,
    c.retirada::bigint as total_count_retirada,
    c.erro::bigint as total_count_erro,
    c.enviados::bigint as total_count_enviados,
    c.devolucao::bigint as total_count_devolucao,
    c.entregue::bigint as total_count_entregue,
    c.cancelado::bigint as total_count_cancelado,
    c.bloqueado::bigint as total_count_bloqueado
  from contagens c
  cross join filtrado_total ft
  left join paginado pg on true;
$function$;

revoke all on function public.fn_fornecedor_pedidos_lista(uuid, uuid, text[], integer, integer, text, timestamptz, timestamptz, text, text, text) from public;
grant execute on function public.fn_fornecedor_pedidos_lista(uuid, uuid, text[], integer, integer, text, timestamptz, timestamptz, text, text, text) to service_role;

-- ============================================================================
-- 1b. fn_cd_despacho_lista — + sla_prazo_despacho (min() das pernas do pacote;
--     cada perna também leva o próprio prazo no jsonb)
-- ============================================================================
drop function if exists public.fn_cd_despacho_lista(uuid, text, uuid, integer, integer);

create function public.fn_cd_despacho_lista(
  p_org_id uuid,
  p_status_bucket text,
  p_fornecedor_id uuid default null::uuid,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table(
  pack_key text, seller_id uuid, seller_nome text, criado_em timestamp with time zone,
  canal_venda text, marketplace_numero_principal text, etiqueta_pdf_url text,
  etiqueta_pdf_base64 text, etiqueta_impressa_em timestamp with time zone,
  sla_prazo_despacho timestamp with time zone,
  multi_fornecedor boolean, valor_dropcore_total numeric, pernas jsonb,
  total_count bigint, total_count_buffer bigint, total_count_nota_fiscal bigint,
  total_count_pra_enviar bigint, total_count_retirada bigint, total_count_enviados bigint
)
language sql
security definer
set search_path to 'public'
as $function$
  with itens_por_leg as (
    select
      p.id as pedido_id,
      coalesce(p.marketplace_pack_id, p.id::text) as pack_key,
      p.seller_id,
      p.criado_em,
      p.canal_venda,
      p.marketplace_numero,
      p.status,
      p.etiqueta_pdf_url,
      p.etiqueta_pdf_base64,
      p.etiqueta_impressa_em,
      p.etiqueta_ml_ultimo_erro,
      p.sla_prazo_despacho,
      pi.fornecedor_id,
      f.nome as fornecedor_nome,
      sum(pi.valor_fornecedor) as valor_fornecedor,
      sum(pi.valor_dropcore) as valor_dropcore,
      jsonb_agg(
        jsonb_build_object(
          'sku', s.sku, 'nome_produto', s.nome_produto, 'cor', s.cor, 'tamanho', s.tamanho, 'quantidade', pi.quantidade
        )
        order by s.sku
      ) as itens
    from public.pedidos p
    join public.pedido_itens pi on pi.pedido_id = p.id
    join public.fornecedores f on f.id = pi.fornecedor_id
    left join public.skus s on s.id = pi.sku_id
    where p.org_id = p_org_id
      and p.e_teste = false
      and f.opera_no_cd = true
      and p.status in ('enviado', 'aguardando_repasse')
    group by p.id, p.marketplace_pack_id, p.seller_id, p.criado_em, p.canal_venda,
             p.marketplace_numero, p.status, p.etiqueta_pdf_url, p.etiqueta_pdf_base64,
             p.etiqueta_impressa_em, p.etiqueta_ml_ultimo_erro, p.sla_prazo_despacho,
             pi.fornecedor_id, f.nome
  ),
  packs_elegiveis as (
    select distinct pack_key
    from itens_por_leg
    where p_fornecedor_id is null or fornecedor_id = p_fornecedor_id
  ),
  por_pack as (
    select
      l.pack_key,
      min(l.seller_id::text)::uuid as seller_id,
      min(l.criado_em) as criado_em,
      min(l.canal_venda) as canal_venda,
      min(l.marketplace_numero) as marketplace_numero_principal,
      max(l.etiqueta_pdf_url) as etiqueta_pdf_url,
      max(l.etiqueta_pdf_base64) as etiqueta_pdf_base64,
      max(l.etiqueta_impressa_em) as etiqueta_impressa_em,
      min(l.sla_prazo_despacho) as sla_prazo_despacho,
      count(distinct l.fornecedor_id) > 1 as multi_fornecedor,
      sum(l.valor_dropcore) as valor_dropcore_total,
      bool_or(l.status = 'enviado') as tem_enviado,
      bool_and(l.status = 'aguardando_repasse') as todos_aguardando_repasse,
      bool_or(
        l.status = 'enviado' and l.canal_venda = 'mercado_livre'
        and l.etiqueta_pdf_url is null and l.etiqueta_pdf_base64 is null
        and coalesce(l.etiqueta_ml_ultimo_erro, '') not ilike '%invoice_pending%'
      ) as tem_buffer,
      bool_or(
        l.status = 'enviado' and l.canal_venda = 'mercado_livre'
        and l.etiqueta_pdf_url is null and l.etiqueta_pdf_base64 is null
        and l.etiqueta_ml_ultimo_erro ilike '%invoice_pending%'
      ) as tem_nota_fiscal,
      jsonb_agg(
        jsonb_build_object(
          'pedido_id', l.pedido_id,
          'fornecedor_id', l.fornecedor_id,
          'fornecedor_nome', l.fornecedor_nome,
          'status', l.status,
          'valor_fornecedor', l.valor_fornecedor,
          'valor_dropcore', l.valor_dropcore,
          'marketplace_numero', l.marketplace_numero,
          'etiqueta_impressa_em', l.etiqueta_impressa_em,
          'sla_prazo_despacho', l.sla_prazo_despacho,
          'itens', l.itens
        )
        order by l.fornecedor_nome
      ) as pernas
    from itens_por_leg l
    join packs_elegiveis pe on pe.pack_key = l.pack_key
    group by l.pack_key
  ),
  classificado as (
    select
      pp.*,
      (case
        when pp.todos_aguardando_repasse then 'enviados'
        when pp.etiqueta_impressa_em is not null then 'retirada'
        when pp.tem_nota_fiscal then 'nota_fiscal'
        when pp.tem_buffer then 'buffer'
        when pp.tem_enviado then 'pra_enviar'
        else 'outro'
      end) as bucket
    from por_pack pp
  ),
  contagens as (
    select
      count(*) filter (where bucket = 'buffer') as buffer,
      count(*) filter (where bucket = 'nota_fiscal') as nota_fiscal,
      count(*) filter (where bucket = 'pra_enviar') as pra_enviar,
      count(*) filter (where bucket = 'retirada') as retirada,
      count(*) filter (where bucket = 'enviados') as enviados
    from classificado
  ),
  filtrado as (
    select * from classificado where bucket = p_status_bucket
  ),
  filtrado_total as (
    select count(*) as total from filtrado
  ),
  paginado as (
    select * from filtrado order by criado_em asc limit p_limit offset p_offset
  )
  select
    pg.pack_key, pg.seller_id, s.nome as seller_nome, pg.criado_em, pg.canal_venda,
    pg.marketplace_numero_principal, pg.etiqueta_pdf_url, pg.etiqueta_pdf_base64,
    pg.etiqueta_impressa_em,
    pg.sla_prazo_despacho,
    pg.multi_fornecedor, pg.valor_dropcore_total, pg.pernas,
    ft.total::bigint as total_count,
    c.buffer::bigint as total_count_buffer,
    c.nota_fiscal::bigint as total_count_nota_fiscal,
    c.pra_enviar::bigint as total_count_pra_enviar,
    c.retirada::bigint as total_count_retirada,
    c.enviados::bigint as total_count_enviados
  from contagens c
  cross join filtrado_total ft
  left join paginado pg on true
  left join public.sellers s on s.id = pg.seller_id
  order by pg.criado_em asc;
$function$;

revoke all on function public.fn_cd_despacho_lista(uuid, text, uuid, integer, integer) from public;
grant execute on function public.fn_cd_despacho_lista(uuid, text, uuid, integer, integer) to service_role;

-- ============================================================================
-- 2. Estoque mínimo padrão = 5 (aviso; o bloqueio ≤3 é código)
-- ============================================================================
update public.skus set estoque_minimo = 5 where estoque_minimo is null;
alter table public.skus alter column estoque_minimo set default 5;

commit;
