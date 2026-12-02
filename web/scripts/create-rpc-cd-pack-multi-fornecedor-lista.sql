-- Pacote do Mercado Livre (marketplace_pack_id) com itens de 2+ fornecedores do CD
-- DropCore simultaneamente — achado real 2026-11-30 (pedido do seller Felipão: 1 item da
-- DJULIOS + 1 item do DIEGO no mesmo checkout). `pedidos.marketplace_pack_id` com o mesmo
-- valor compartilha o mesmo `shipping_id` no ML (1 pacote físico, 1 etiqueta só — já
-- documentado em docs/SCHEMA.md), mas cada fornecedor vira sua própria linha em `pedidos` —
-- sem essa função, cada fornecedor (ou a tela /admin/cd filtrada por 1 fornecedor) não sabia
-- que o outro existia no mesmo pacote, arriscando imprimir a mesma etiqueta física 2 vezes
-- (o ML não aceita isso).
--
-- Leitura só, sem alterar dado nenhum. Cada "perna" do pacote mantém o fornecedor_id/
-- valor_fornecedor/valor_dropcore separados (privacidade financeira entre fornecedores não
-- muda) — só agrupa pro operador do CD ver o pacote físico inteiro de uma vez, com a soma de
-- `valor_dropcore` das duas pernas (comissão combinada, que só o admin/CD pode ver).
-- Execute no SQL Editor do Supabase (ou via MCP).

create index if not exists idx_pedidos_marketplace_pack_id_org
  on public.pedidos (org_id, marketplace_pack_id)
  where marketplace_pack_id is not null;

create or replace function public.fn_cd_pack_multi_fornecedor_lista(p_org_id uuid)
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
  valor_dropcore_total numeric,
  pernas jsonb
)
language sql
security definer
set search_path to 'public'
as $function$
  with itens_por_leg as (
    select
      p.id as pedido_id,
      p.marketplace_pack_id,
      p.seller_id,
      p.criado_em,
      p.canal_venda,
      p.marketplace_numero,
      p.status,
      p.etiqueta_pdf_url,
      p.etiqueta_pdf_base64,
      p.etiqueta_impressa_em,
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
      and p.marketplace_pack_id is not null
      and p.e_teste = false
      and f.opera_no_cd = true
    group by p.id, p.marketplace_pack_id, p.seller_id, p.criado_em, p.canal_venda,
             p.marketplace_numero, p.status, p.etiqueta_pdf_url, p.etiqueta_pdf_base64,
             p.etiqueta_impressa_em, pi.fornecedor_id, f.nome
  ),
  packs_multi as (
    select marketplace_pack_id
    from itens_por_leg
    group by marketplace_pack_id
    having count(distinct fornecedor_id) > 1
  ),
  por_pack as (
    select
      l.marketplace_pack_id as pack_key,
      min(l.seller_id::text)::uuid as seller_id,
      min(l.criado_em) as criado_em,
      min(l.canal_venda) as canal_venda,
      min(l.marketplace_numero) as marketplace_numero_principal,
      max(l.etiqueta_pdf_url) as etiqueta_pdf_url,
      max(l.etiqueta_pdf_base64) as etiqueta_pdf_base64,
      max(l.etiqueta_impressa_em) as etiqueta_impressa_em,
      -- Só entra na lista enquanto pelo menos 1 perna ainda não foi postada — depois que
      -- as duas chegam em aguardando_repasse, cada ledger já segue sozinho, não precisa
      -- mais de tratamento combinado (isso não é filtro de dinheiro, é só pra não poluir a
      -- tela do CD com pacote que já terminou de despachar).
      bool_or(l.status <> 'aguardando_repasse') as tem_pendencia,
      sum(l.valor_dropcore) as valor_dropcore_total,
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
    join packs_multi pm on pm.marketplace_pack_id = l.marketplace_pack_id
    group by l.marketplace_pack_id
  )
  select
    pp.pack_key, pp.seller_id, s.nome as seller_nome, pp.criado_em, pp.canal_venda,
    pp.marketplace_numero_principal, pp.etiqueta_pdf_url, pp.etiqueta_pdf_base64,
    pp.etiqueta_impressa_em, pp.valor_dropcore_total, pp.pernas
  from por_pack pp
  join public.sellers s on s.id = pp.seller_id
  where pp.tem_pendencia
  order by pp.criado_em desc;
$function$;

revoke all on function public.fn_cd_pack_multi_fornecedor_lista(uuid) from public, anon, authenticated;
grant execute on function public.fn_cd_pack_multi_fornecedor_lista(uuid) to service_role;
