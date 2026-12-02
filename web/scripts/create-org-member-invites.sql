-- Convite por link pra colaborador de org (ex: operador do CD) — mesmo padrão de
-- seller_invites/fornecedor_invites (token + link público + a pessoa define a própria
-- senha), que até hoje não existia pra membro de org: a única forma de dar acesso era o
-- owner/admin já ter o e-mail cadastrado no Supabase Auth antes (POST /api/org/membros
-- falhava com "crie a conta e depois adicione"). Decisão 2026-12-01 (auditoria de
-- segurança, Sr Stark): esse convite NUNCA pode criar admin — `role_base` é travado em
-- 'operacional' por CHECK constraint no banco, não só por regra de aplicação. Promover a
-- admin/owner continua exigindo o fluxo manual existente (POST /api/org/membros/set-role,
-- só owner).
-- Execute no SQL Editor do Supabase (ou via MCP).

create table if not exists public.org_member_invites (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.orgs(id) on delete cascade,
  email text not null,
  role_base text not null default 'operacional' check (role_base = 'operacional'),
  token text not null default encode(gen_random_bytes(32), 'hex'),
  usado boolean not null default false,
  expira_em timestamptz not null default (now() + interval '7 days'),
  criado_por_user_id uuid references auth.users(id) on delete set null,
  criado_em timestamptz not null default now()
);

alter table public.org_member_invites enable row level security;
-- Deny-all de propósito (nenhuma policy) — só RPC SECURITY DEFINER/service_role acessa,
-- mesmo padrão de seller_invites/fornecedor_invites.

create unique index if not exists idx_org_member_invites_token on public.org_member_invites (token);
create index if not exists idx_org_member_invites_org_pendente on public.org_member_invites (org_id) where usado = false;

revoke all on public.org_member_invites from public, anon, authenticated;
grant select, insert, update on public.org_member_invites to service_role;

-- Cria o convite — chamada só depois de requireAdminForOrgId validar owner/admin na rota.
create or replace function public.fn_org_membro_invite_criar(
  p_org_id uuid,
  p_email text,
  p_criado_por_user_id uuid
)
returns table(token text, expira_em timestamptz)
language sql
security definer
set search_path to 'public'
as $function$
  insert into public.org_member_invites (org_id, email, criado_por_user_id)
  values (p_org_id, lower(btrim(p_email)), p_criado_por_user_id)
  returning org_member_invites.token, org_member_invites.expira_em;
$function$;

revoke all on function public.fn_org_membro_invite_criar(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.fn_org_membro_invite_criar(uuid, text, uuid) to service_role;

-- Valida o token (tela pública de cadastro chama antes de mostrar o formulário).
create or replace function public.fn_org_membro_invite_validar(p_token text)
returns table(org_id uuid, org_nome text, email text, valido boolean, motivo text)
language sql
security definer
set search_path to 'public'
as $function$
  select
    i.org_id,
    o.nome as org_nome,
    i.email,
    (i.usado = false and i.expira_em > now()) as valido,
    case
      when i.usado then 'Este convite já foi usado.'
      when i.expira_em <= now() then 'Este convite expirou.'
      else null
    end as motivo
  from public.org_member_invites i
  join public.orgs o on o.id = i.org_id
  where i.token = p_token;
$function$;

revoke all on function public.fn_org_membro_invite_validar(text) from public, anon, authenticated;
grant execute on function public.fn_org_membro_invite_validar(text) to service_role;

-- Aceita o convite — chamada DEPOIS de criar/validar a conta no Supabase Auth (TypeScript).
-- Atômica: trava a linha do convite, confere validade de novo (corrida), insere org_members
-- sempre com role_base='operacional' (trava dupla: CHECK da tabela + valor fixo aqui) e
-- marca usado — nunca deixa 2 aceites do mesmo token duplicarem o membro.
create or replace function public.fn_org_membro_invite_aceitar(
  p_token text,
  p_user_id uuid
)
returns table(ok boolean, motivo text, org_id uuid)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_invite public.org_member_invites%rowtype;
begin
  select * into v_invite from public.org_member_invites where token = p_token for update;

  if not found then
    return query select false, 'Convite não encontrado.'::text, null::uuid;
    return;
  end if;
  if v_invite.usado then
    return query select false, 'Este convite já foi usado.'::text, null::uuid;
    return;
  end if;
  if v_invite.expira_em <= now() then
    return query select false, 'Este convite expirou.'::text, null::uuid;
    return;
  end if;

  insert into public.org_members (org_id, user_id, role_base, pode_ver_dinheiro)
  values (v_invite.org_id, p_user_id, 'operacional', false)
  on conflict (org_id, user_id) do nothing;

  update public.org_member_invites set usado = true where id = v_invite.id;

  return query select true, null::text, v_invite.org_id;
end;
$function$;

revoke all on function public.fn_org_membro_invite_aceitar(text, uuid) from public, anon, authenticated;
grant execute on function public.fn_org_membro_invite_aceitar(text, uuid) to service_role;
