-- "Meus Pedidos" do fornecedor — pedido do Sr Stark 2026-12-02: antes de ligar o CD pra
-- fazer fulfillment da venda direta do fornecedor no próprio Mercado Livre (fase futura, com
-- cobrança), o fornecedor já consegue puxar os próprios pedidos ML pro painel DropCore e
-- imprimir a etiqueta de lá — só uma ajuda, sem cobrar nada, sem tocar no financeiro da
-- DropCore (sem repasse, sem valor_dropcore). Piloto: só Djulios por enquanto.
--
-- Tabela separada de `pedidos` de propósito: `pedidos` é profundamente acoplado ao modelo
-- financeiro do seller (repasse, valor_dropcore, SKU do catálogo DropCore) — essa venda é
-- 100% do fornecedor, sem seller no meio, sem repasse. Misturar arriscava essas linhas caírem
-- sem querer em alguma RPC financeira que assume todo pedido tem seller_id.
--
-- Execute no SQL Editor do Supabase (ou via MCP).

create table if not exists public.fornecedor_pedidos_ml (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  fornecedor_id uuid not null references public.fornecedores(id) on delete cascade,
  marketplace_numero text not null,
  marketplace_pack_id text,
  status_ml text,
  comprador_nome text,
  comprador_cidade text,
  comprador_uf text,
  valor_total numeric,
  itens jsonb not null default '[]'::jsonb,
  etiqueta_pdf_base64 text,
  etiqueta_buscada_em timestamptz,
  criado_em_ml timestamptz,
  sincronizado_em timestamptz not null default now(),
  criado_em timestamptz not null default now(),
  unique (fornecedor_id, marketplace_numero)
);

alter table public.fornecedor_pedidos_ml enable row level security;
-- Deny-all de propósito (nenhuma policy) — só RPC SECURITY DEFINER/service_role acessa.

create index if not exists idx_fornecedor_pedidos_ml_fornecedor on public.fornecedor_pedidos_ml (fornecedor_id, criado_em_ml desc);

revoke all on public.fornecedor_pedidos_ml from public, anon, authenticated;
grant select, insert, update, delete on public.fornecedor_pedidos_ml to service_role;

-- Cria ou atualiza 1 pedido (idempotente por fornecedor_id+marketplace_numero) — chamado
-- tanto pelo pull manual (botão "Atualizar") quanto pelo webhook orders_v2 já registrado.
create or replace function public.fn_fornecedor_pedido_ml_upsert(
  p_org_id uuid,
  p_fornecedor_id uuid,
  p_marketplace_numero text,
  p_marketplace_pack_id text,
  p_status_ml text,
  p_comprador_nome text,
  p_comprador_cidade text,
  p_comprador_uf text,
  p_valor_total numeric,
  p_itens jsonb,
  p_criado_em_ml timestamptz
)
returns table(id uuid)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
begin
  insert into public.fornecedor_pedidos_ml (
    org_id, fornecedor_id, marketplace_numero, marketplace_pack_id, status_ml,
    comprador_nome, comprador_cidade, comprador_uf, valor_total, itens, criado_em_ml, sincronizado_em
  )
  values (
    p_org_id, p_fornecedor_id, p_marketplace_numero, p_marketplace_pack_id, p_status_ml,
    p_comprador_nome, p_comprador_cidade, p_comprador_uf, p_valor_total, coalesce(p_itens, '[]'::jsonb), p_criado_em_ml, now()
  )
  on conflict (fornecedor_id, marketplace_numero) do update set
    marketplace_pack_id = excluded.marketplace_pack_id,
    status_ml = excluded.status_ml,
    comprador_nome = excluded.comprador_nome,
    comprador_cidade = excluded.comprador_cidade,
    comprador_uf = excluded.comprador_uf,
    valor_total = excluded.valor_total,
    itens = excluded.itens,
    criado_em_ml = excluded.criado_em_ml,
    sincronizado_em = now()
  returning fornecedor_pedidos_ml.id into v_id;

  return query select v_id;
end;
$function$;

revoke all on function public.fn_fornecedor_pedido_ml_upsert(uuid, uuid, text, text, text, text, text, text, numeric, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_fornecedor_pedido_ml_upsert(uuid, uuid, text, text, text, text, text, text, numeric, jsonb, timestamptz) to service_role;

-- Grava o PDF da etiqueta já buscada/normalizada no ML (mesmo pipeline do seller: crop +
-- rotação física já aplicados antes de chamar isso — ver mlBuscarEtiquetaPdf).
create or replace function public.fn_fornecedor_pedido_ml_etiqueta_set(
  p_fornecedor_id uuid,
  p_marketplace_numero text,
  p_etiqueta_pdf_base64 text
)
returns table(ok boolean)
language sql
security definer
set search_path to 'public'
as $function$
  update public.fornecedor_pedidos_ml
  set etiqueta_pdf_base64 = p_etiqueta_pdf_base64, etiqueta_buscada_em = now()
  where fornecedor_id = p_fornecedor_id and marketplace_numero = p_marketplace_numero
  returning true;
$function$;

revoke all on function public.fn_fornecedor_pedido_ml_etiqueta_set(uuid, text, text) from public, anon, authenticated;
grant execute on function public.fn_fornecedor_pedido_ml_etiqueta_set(uuid, text, text) to service_role;

-- Lista os pedidos ML do fornecedor pra tela "Meus Pedidos".
create or replace function public.fn_fornecedor_pedido_ml_listar(p_fornecedor_id uuid)
returns table(
  id uuid, marketplace_numero text, marketplace_pack_id text, status_ml text,
  comprador_nome text, comprador_cidade text, comprador_uf text, valor_total numeric,
  itens jsonb, tem_etiqueta boolean, criado_em_ml timestamptz
)
language sql
security definer
set search_path to 'public'
as $function$
  select
    p.id, p.marketplace_numero, p.marketplace_pack_id, p.status_ml,
    p.comprador_nome, p.comprador_cidade, p.comprador_uf, p.valor_total,
    p.itens, (p.etiqueta_pdf_base64 is not null) as tem_etiqueta, p.criado_em_ml
  from public.fornecedor_pedidos_ml p
  where p.fornecedor_id = p_fornecedor_id
  order by p.criado_em_ml desc nulls last
  limit 200;
$function$;

revoke all on function public.fn_fornecedor_pedido_ml_listar(uuid) from public, anon, authenticated;
grant execute on function public.fn_fornecedor_pedido_ml_listar(uuid) to service_role;

-- Busca o PDF já salvo (+ dados pra desenhar a tabela de produto, igual o formato que o
-- seller já vê) de 1 pedido específico, pra servir no "Imprimir etiqueta".
create or replace function public.fn_fornecedor_pedido_ml_etiqueta_get(p_fornecedor_id uuid, p_id uuid)
returns table(
  etiqueta_pdf_base64 text,
  marketplace_numero text,
  comprador_nome text,
  valor_total numeric,
  itens jsonb,
  criado_em_ml timestamptz
)
language sql
security definer
set search_path to 'public'
as $function$
  select p.etiqueta_pdf_base64, p.marketplace_numero, p.comprador_nome, p.valor_total, p.itens, p.criado_em_ml
  from public.fornecedor_pedidos_ml p
  where p.fornecedor_id = p_fornecedor_id and p.id = p_id;
$function$;

revoke all on function public.fn_fornecedor_pedido_ml_etiqueta_get(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_fornecedor_pedido_ml_etiqueta_get(uuid, uuid) to service_role;
