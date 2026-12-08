-- Corrige fn_whatsapp_destinatario_por_user_id: seller NUNCA resolvia telefone.
-- Bug (achado 2026-12-08): a função só olhava org_members, mas 0 dos 15 sellers têm
-- vínculo lá — seller é ligado por sellers.user_id direto (14/15 com telefone em
-- sellers.telefone). Resultado: TODO WhatsApp pra seller (mensalidade vencendo/vencida,
-- NF pendente, código de devolução) era pulado em silêncio desde o início do canal.
-- Correção: fallback por sellers.user_id + ordem de prioridade explícita (UNION ALL +
-- LIMIT sem ORDER BY não garante ordem) + ignora telefone vazio pra cair no próximo
-- candidato. Índices já existentes: idx_sellers_user_id, idx_org_members_user_id.

create or replace function public.fn_whatsapp_destinatario_por_user_id(p_user_id uuid)
returns table(telefone text)
language sql
security definer
set search_path to 'public'
as $$
  with candidatos as (
    select f.telefone, 1 as prioridade
    from public.org_members om
    join public.fornecedores f on f.id = om.fornecedor_id
    where om.user_id = p_user_id and om.fornecedor_id is not null
    union all
    select s.telefone, 2 as prioridade
    from public.org_members om
    join public.sellers s on s.id = om.seller_id
    where om.user_id = p_user_id and om.seller_id is not null
    union all
    select s.telefone, 3 as prioridade
    from public.sellers s
    where s.user_id = p_user_id
    union all
    select om.telefone, 4 as prioridade
    from public.org_members om
    where om.user_id = p_user_id
      and om.fornecedor_id is null
      and om.seller_id is null
      and om.role_base in ('owner', 'admin')
  )
  select c.telefone
  from candidatos c
  where c.telefone is not null and btrim(c.telefone) <> ''
  order by c.prioridade
  limit 1;
$$;

revoke all on function public.fn_whatsapp_destinatario_por_user_id(uuid) from public;
revoke all on function public.fn_whatsapp_destinatario_por_user_id(uuid) from authenticated;
grant execute on function public.fn_whatsapp_destinatario_por_user_id(uuid) to service_role;
