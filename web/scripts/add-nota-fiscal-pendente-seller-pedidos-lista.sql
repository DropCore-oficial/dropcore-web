-- Mesmo achado/correção de add-nota-fiscal-pendente-fornecedor-pedidos-lista.sql, agora na
-- RPC do seller. Aqui não existe aba "Erro" separada (fica junto em "Pendências"), a nova
-- aba "Nota fiscal pendente" entra entre Buffer e Pendências.

drop function if exists public.fn_seller_pedidos_lista(uuid, uuid, text[], integer, integer, text, timestamptz, timestamptz, text, text);

create function public.fn_seller_pedidos_lista(
  p_org_id uuid,
  p_seller_id uuid,
  p_status text[],
  p_limit integer,
  p_offset integer,
  p_produto text default null,
  p_desde timestamptz default null,
  p_ate timestamptz default null,
  p_buffer_ml text default null,
  p_etiqueta_impressa text default null,
  p_nota_fiscal text default null
)
returns table(
  id uuid, nome_produto text, valor_total numeric, preco_venda numeric, status text,
  motivo_bloqueio text, motivo_bloqueio_responsavel text, cancelado_motivo text,
  criado_em timestamptz, referencia_externa text, tracking_codigo text, metodo_envio text,
  marketplace_numero text, marketplace_pack_id text, comprador_nome text, comprador_cidade text,
  comprador_uf text, comprador_fone text, canal_venda text, etiqueta_pdf_url text,
  etiqueta_pdf_base64 text, etiqueta_tentativas integer, etiqueta_impressa_em timestamptz,
  etiqueta_liberada_em timestamptz, pedido_origem_troca_id uuid, pedido_reposicao_id uuid,
  nota_fiscal_pendente boolean,
  total_count bigint, total_count_geral bigint, total_count_pendencias bigint,
  total_count_pra_enviar bigint, total_count_buffer bigint, total_count_nota_fiscal bigint,
  total_count_retirada bigint, total_count_enviados bigint, total_count_devolucao bigint,
  total_count_entregue bigint, total_count_cancelado bigint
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
      (p.etiqueta_impressa_em is not null) as etiqueta_ja_impressa
    from public.pedidos p
    where p.org_id = p_org_id
      and p.seller_id = p_seller_id
      and (p_produto is null or p_produto = '' or p.nome_produto ilike '%' || p_produto || '%')
      and (p_desde is null or p.criado_em >= p_desde)
      and (p_ate is null or p.criado_em <= p_ate)
  ),
  pacote_status as (
    select
      pack_key,
      bool_or(status in ('bloqueado', 'produto_nao_vinculado', 'anuncio_sem_sku', 'pendente_estoque', 'erro_saldo')) as tem_pendencia,
      bool_or(status = 'enviado' and not em_buffer and not nota_fiscal_pendente and not etiqueta_ja_impressa) as tem_pra_enviar,
      bool_or(em_buffer) as tem_buffer,
      bool_or(nota_fiscal_pendente) as tem_nota_fiscal_pendente,
      bool_or(status = 'enviado' and etiqueta_ja_impressa) as tem_retirada,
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
      count(*) filter (where tem_pendencia) as pendencias,
      count(*) filter (where tem_pra_enviar) as pra_enviar,
      count(*) filter (where tem_buffer) as buffer,
      count(*) filter (where tem_nota_fiscal_pendente) as nota_fiscal,
      count(*) filter (where tem_retirada) as retirada,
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
    order by
      case when status = 'enviado'
        and etiqueta_impressa_em is null
        and (etiqueta_pdf_url is not null or etiqueta_pdf_base64 is not null)
        then etiqueta_liberada_em end desc nulls last,
      criado_em desc
    limit p_limit offset p_offset
  )
  select
    pg.id, pg.nome_produto, pg.valor_total, pg.preco_venda, pg.status,
    pg.motivo_bloqueio, pg.motivo_bloqueio_responsavel, pg.cancelado_motivo,
    pg.criado_em, pg.referencia_externa, pg.tracking_codigo, pg.metodo_envio,
    pg.marketplace_numero, pg.marketplace_pack_id,
    pg.comprador_nome, pg.comprador_cidade, pg.comprador_uf, pg.comprador_fone,
    pg.canal_venda, pg.etiqueta_pdf_url, pg.etiqueta_pdf_base64, pg.etiqueta_tentativas,
    pg.etiqueta_impressa_em, pg.etiqueta_liberada_em, pg.pedido_origem_troca_id, pg.pedido_reposicao_id,
    pg.nota_fiscal_pendente,
    ft.total::bigint as total_count,
    c.geral::bigint as total_count_geral,
    c.pendencias::bigint as total_count_pendencias,
    c.pra_enviar::bigint as total_count_pra_enviar,
    c.buffer::bigint as total_count_buffer,
    c.nota_fiscal::bigint as total_count_nota_fiscal,
    c.retirada::bigint as total_count_retirada,
    c.enviados::bigint as total_count_enviados,
    c.devolucao::bigint as total_count_devolucao,
    c.entregue::bigint as total_count_entregue,
    c.cancelado::bigint as total_count_cancelado
  from contagens c
  cross join filtrado_total ft
  left join paginado pg on true;
$function$;

revoke all on function public.fn_seller_pedidos_lista(uuid, uuid, text[], integer, integer, text, timestamptz, timestamptz, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_seller_pedidos_lista(uuid, uuid, text[], integer, integer, text, timestamptz, timestamptz, text, text, text) to service_role;
