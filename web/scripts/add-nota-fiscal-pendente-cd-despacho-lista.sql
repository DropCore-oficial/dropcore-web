-- Mesmo achado/correção das outras 3 RPCs (fn_fornecedor_pedidos_lista,
-- fn_seller_pedidos_lista, fn_fornecedor_pedido_ml_listar) — a fila de despacho do CD
-- (fn_cd_despacho_lista) tinha o MESMO "buffer" conflando fila real do ML com nota fiscal
-- pendente (causa "invoice_pending"). Confirmado ao vivo: Djulios opera no CD
-- (opera_no_cd=true), então os mesmos pedidos que já achamos em `pedidos` também aparecem
-- aqui. Sem essa correção, a funcionária do CD via "No buffer ML" pra um pedido que na
-- verdade só precisa que o fornecedor emita a nota fiscal — ação, não espera.

drop function if exists public.fn_cd_despacho_lista(uuid, text, uuid, integer, integer);

create function public.fn_cd_despacho_lista(
  p_org_id uuid,
  p_status_bucket text,
  p_fornecedor_id uuid default null,
  p_limit integer default 20,
  p_offset integer default 0
)
returns table (
  pack_key text,
  seller_id uuid,
  seller_nome text,
  criado_em timestamptz,
  canal_venda text,
  marketplace_numero_principal text,
  etiqueta_pdf_url text,
  etiqueta_pdf_base64 text,
  etiqueta_impressa_em timestamptz,
  multi_fornecedor boolean,
  valor_dropcore_total numeric,
  pernas jsonb,
  total_count bigint,
  total_count_buffer bigint,
  total_count_nota_fiscal bigint,
  total_count_pra_enviar bigint,
  total_count_retirada bigint,
  total_count_enviados bigint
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
             p.etiqueta_impressa_em, p.etiqueta_ml_ultimo_erro, pi.fornecedor_id, f.nome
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
    pg.etiqueta_impressa_em, pg.multi_fornecedor, pg.valor_dropcore_total, pg.pernas,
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

revoke all on function public.fn_cd_despacho_lista(uuid, text, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.fn_cd_despacho_lista(uuid, text, uuid, integer, integer) to service_role;
