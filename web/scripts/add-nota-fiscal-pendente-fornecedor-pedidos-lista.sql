-- Nova aba "Nota fiscal pendente" entre Buffer e Erro em app/fornecedor/pedidos/page.tsx —
-- achado 2026-12-04 (Sr Stark): pedido "em buffer" nem sempre é fila do ML (capacidade de
-- transportadora) — confirmado ao vivo na API real que 3 dos 9 pedidos do Djulios tinham
-- causa "invoice_pending" (falta emitir nota fiscal), não "buffered". Isso é AÇÃO do
-- fornecedor, não espera — e o próprio comentário em mercadoLivreApiClient.ts confirma que
-- o ML cancela o pedido se a nota fiscal nunca for emitida. Detecta via
-- `etiqueta_ml_ultimo_erro` (já gravado pelo cron em lib/etiquetaMlRetry.ts, só nunca tinha
-- sido lido por nenhuma tela até agora).

drop function if exists public.fn_fornecedor_pedidos_lista(uuid, uuid, text[], integer, integer, text, timestamptz, timestamptz, text, text);

create function public.fn_fornecedor_pedidos_lista(
  p_org_id uuid,
  p_fornecedor_id uuid,
  p_status text[],
  p_limit integer,
  p_offset integer,
  p_seller_nome text default null,
  p_desde timestamptz default null,
  p_ate timestamptz default null,
  p_buffer_ml text default null,
  p_etiqueta_impressa text default null,
  p_nota_fiscal text default null
)
returns table(
  id uuid, seller_id uuid, fornecedor_id uuid, sku_id uuid, nome_produto text,
  preco_venda numeric, valor_fornecedor numeric, status text, motivo_bloqueio text,
  motivo_bloqueio_responsavel text, cancelado_motivo text, criado_em timestamptz,
  etiqueta_pdf_url text, etiqueta_pdf_base64 text, etiqueta_impressa_em timestamptz,
  etiqueta_liberada_em timestamptz, marketplace_numero text, marketplace_pack_id text,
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

revoke all on function public.fn_fornecedor_pedidos_lista(uuid, uuid, text[], integer, integer, text, timestamptz, timestamptz, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_fornecedor_pedidos_lista(uuid, uuid, text[], integer, integer, text, timestamptz, timestamptz, text, text, text) to service_role;
