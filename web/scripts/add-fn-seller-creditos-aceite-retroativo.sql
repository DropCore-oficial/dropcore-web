-- Aceite retroativo das regras de crédito (decisão 2026-12-08): recargas lançadas
-- manualmente pelo admin ("force") nasceram sem credito_aceite_em/credito_termos_versao
-- (10 depósitos: Vinz Collection e Coimbra Company) — o seller nunca aceitou formalmente
-- a validade de 6 meses. O painel do seller passa a mostrar um modal bloqueante listando
-- essas recargas; o aceite carimba TODOS os depósitos aprovados sem aceite daquele seller.
-- Padrão regra inegociável 9: SECURITY DEFINER chamado só por supabaseAdmin a partir de
-- rota que já validou o dono — sem grant pra authenticated.
-- Índices usados: idx_seller_depositos_pix_seller, seller_credit_lots (deposito_id via
-- idx em FK — conferido com EXPLAIN na aplicação).

create or replace function public.fn_seller_creditos_aceite_pendente(p_seller_id uuid)
returns table(
  deposito_id uuid,
  valor numeric,
  criado_em timestamptz,
  lote_expira_em timestamptz,
  lote_valor_restante numeric
)
language sql
security definer
set search_path to 'public'
as $$
  select d.id, d.valor, d.criado_em, l.expira_em, l.valor_restante
  from public.seller_depositos_pix d
  left join public.seller_credit_lots l on l.deposito_id = d.id
  where d.seller_id = p_seller_id
    and d.status = 'aprovado'
    and d.credito_aceite_em is null
  order by d.criado_em;
$$;

create or replace function public.fn_seller_creditos_aceite_registrar(
  p_seller_id uuid,
  p_versao text
)
returns integer
language sql
security definer
set search_path to 'public'
as $$
  with atualizados as (
    update public.seller_depositos_pix
    set credito_termos_versao = p_versao,
        credito_aceite_em = now()
    where seller_id = p_seller_id
      and status = 'aprovado'
      and credito_aceite_em is null
    returning id
  )
  select count(*)::integer from atualizados;
$$;

revoke all on function public.fn_seller_creditos_aceite_pendente(uuid) from public;
revoke all on function public.fn_seller_creditos_aceite_pendente(uuid) from authenticated;
grant execute on function public.fn_seller_creditos_aceite_pendente(uuid) to service_role;

revoke all on function public.fn_seller_creditos_aceite_registrar(uuid, text) from public;
revoke all on function public.fn_seller_creditos_aceite_registrar(uuid, text) from authenticated;
grant execute on function public.fn_seller_creditos_aceite_registrar(uuid, text) to service_role;

-- Índice pro JOIN l.deposito_id = d.id (checklist "RPC índice") — FK estava sem índice.
create index if not exists idx_seller_credit_lots_deposito
  on public.seller_credit_lots using btree (deposito_id);
