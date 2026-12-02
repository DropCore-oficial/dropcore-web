-- Fase 1 do sistema de permissões granulares (inspirado no "Tipos de acesso" do Mercado
-- Livre) — ver web/lib/orgPermissions.ts pro catálogo de chaves. Owner/admin continuam com
-- acesso total sem depender disso; `access_type_id` só vale pra `role_base='operacional'`.
-- 100% aditivo: nenhuma rota existente lê essa coluna/tabela ainda, então nada muda de
-- comportamento até a Fase 2 (ligar a checagem de verdade nas rotas).
-- Execute no SQL Editor do Supabase (ou via MCP).

create table if not exists public.org_access_types (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  nome text not null,
  permissoes jsonb not null default '[]'::jsonb,
  criado_por_user_id uuid references auth.users(id) on delete set null,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  unique (org_id, nome)
);

alter table public.org_access_types enable row level security;
-- Deny-all de propósito (nenhuma policy) — só RPC SECURITY DEFINER/service_role acessa.

create index if not exists idx_org_access_types_org on public.org_access_types (org_id);

revoke all on public.org_access_types from public, anon, authenticated;
grant select, insert, update, delete on public.org_access_types to service_role;

alter table public.org_members
  add column if not exists access_type_id uuid references public.org_access_types(id) on delete set null;

create index if not exists idx_org_members_access_type on public.org_members (access_type_id) where access_type_id is not null;

-- Cria ou atualiza um tipo de acesso (upsert por id — se p_id vier null, cria novo).
create or replace function public.fn_org_access_type_upsert(
  p_org_id uuid,
  p_id uuid,
  p_nome text,
  p_permissoes jsonb,
  p_user_id uuid
)
returns table(id uuid, nome text, permissoes jsonb)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
begin
  if p_id is null then
    insert into public.org_access_types (org_id, nome, permissoes, criado_por_user_id)
    values (p_org_id, btrim(p_nome), coalesce(p_permissoes, '[]'::jsonb), p_user_id)
    returning org_access_types.id into v_id;
  else
    update public.org_access_types
    set nome = btrim(p_nome), permissoes = coalesce(p_permissoes, '[]'::jsonb), atualizado_em = now()
    where org_access_types.id = p_id and org_access_types.org_id = p_org_id
    returning org_access_types.id into v_id;
  end if;

  if v_id is null then
    raise exception 'Tipo de acesso não encontrado.';
  end if;

  return query select t.id, t.nome, t.permissoes from public.org_access_types t where t.id = v_id;
end;
$function$;

revoke all on function public.fn_org_access_type_upsert(uuid, uuid, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.fn_org_access_type_upsert(uuid, uuid, text, jsonb, uuid) to service_role;

-- Exclui um tipo de acesso. Membros que usavam ele voltam pra null automaticamente
-- (FK ON DELETE SET NULL já cobre isso, não precisa lógica extra aqui).
create or replace function public.fn_org_access_type_excluir(p_org_id uuid, p_id uuid)
returns table(ok boolean)
language sql
security definer
set search_path to 'public'
as $function$
  delete from public.org_access_types where id = p_id and org_id = p_org_id
  returning true;
$function$;

revoke all on function public.fn_org_access_type_excluir(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_org_access_type_excluir(uuid, uuid) to service_role;

-- Lista os tipos de acesso da org + quantos membros usam cada um.
create or replace function public.fn_org_access_type_listar(p_org_id uuid)
returns table(id uuid, nome text, permissoes jsonb, total_membros bigint, atualizado_em timestamptz)
language sql
security definer
set search_path to 'public'
as $function$
  select
    t.id, t.nome, t.permissoes,
    count(m.id)::bigint as total_membros,
    t.atualizado_em
  from public.org_access_types t
  left join public.org_members m on m.access_type_id = t.id
  where t.org_id = p_org_id
  group by t.id, t.nome, t.permissoes, t.atualizado_em
  order by t.nome asc;
$function$;

revoke all on function public.fn_org_access_type_listar(uuid) from public, anon, authenticated;
grant execute on function public.fn_org_access_type_listar(uuid) to service_role;

-- Atribui (ou remove, com p_access_type_id null) um tipo de acesso a um membro operacional.
create or replace function public.fn_org_membro_access_type_set(
  p_org_id uuid,
  p_member_id uuid,
  p_access_type_id uuid
)
returns table(ok boolean, motivo text)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_role text;
begin
  select role_base into v_role from public.org_members where id = p_member_id and org_id = p_org_id;
  if v_role is null then
    return query select false, 'Membro não encontrado.'::text;
    return;
  end if;
  if v_role <> 'operacional' then
    return query select false, 'Tipo de acesso só se aplica a membro operacional — owner/admin já têm acesso completo.'::text;
    return;
  end if;
  if p_access_type_id is not null then
    if not exists (select 1 from public.org_access_types where id = p_access_type_id and org_id = p_org_id) then
      return query select false, 'Tipo de acesso não pertence a esta organização.'::text;
      return;
    end if;
  end if;

  update public.org_members set access_type_id = p_access_type_id where id = p_member_id and org_id = p_org_id;
  return query select true, null::text;
end;
$function$;

revoke all on function public.fn_org_membro_access_type_set(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_org_membro_access_type_set(uuid, uuid, uuid) to service_role;
