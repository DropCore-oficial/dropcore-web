-- 2026-12-17 — WhatsApp pra TODO membro staff (owner/admin/operacional).
-- Aprovado pelo Sr Stark (pacote dos alertas de liberação antecipada + permissão).
--
-- Problema: a Geovana e demais membros `operacional` não conseguiam cadastrar telefone
-- ("Meus dados" devolvia 403) e, mesmo com telefone em org_members, a resolução de
-- destinatário ignorava o papel operacional — dois filtros `role_base in ('owner','admin')`.
-- CREATE OR REPLACE puro (assinaturas não mudam), grants preservados.

create or replace function public.fn_org_member_telefone_set(p_user_id uuid, p_telefone text)
returns void
language sql
security definer
set search_path to 'public'
as $function$
  update public.org_members
  set telefone = p_telefone
  where user_id = p_user_id
    and fornecedor_id is null
    and seller_id is null
    and role_base in ('owner', 'admin', 'operacional');
$function$;

create or replace function public.fn_whatsapp_destinatario_por_user_id(p_user_id uuid)
returns table(telefone text)
language sql
security definer
set search_path to 'public'
as $function$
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
      and om.role_base in ('owner', 'admin', 'operacional')
  )
  select c.telefone
  from candidatos c
  where c.telefone is not null and btrim(c.telefone) <> ''
  order by c.prioridade
  limit 1;
$function$;
