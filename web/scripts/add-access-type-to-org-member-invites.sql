/**
 * Convite de colaborador passa a carregar o tipo de acesso escolhido na hora de gerar o
 * link, em vez da pessoa nascer sempre "Nenhum (sem permissão extra)" e precisar de um
 * segundo passo manual na aba Membros depois de aceitar (achado real 2026-12-01, Sr Stark:
 * "não deveria ter algo pra eu vincular tiago ao email que quero?").
 */

alter table public.org_member_invites
  add column if not exists access_type_id uuid references public.org_access_types(id) on delete set null;

-- Muda a assinatura (novo parâmetro) — precisa dropar a versão antiga antes, senão as duas
-- coexistem e qualquer chamada com 3 args fica ambígua.
drop function if exists public.fn_org_membro_invite_criar(uuid, text, uuid);

create or replace function public.fn_org_membro_invite_criar(
  p_org_id uuid,
  p_email text,
  p_criado_por_user_id uuid,
  p_access_type_id uuid default null
)
returns table(token text, expira_em timestamptz)
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if p_access_type_id is not null then
    if not exists (
      select 1 from public.org_access_types
      where id = p_access_type_id and org_id = p_org_id
    ) then
      raise exception 'Tipo de acesso não pertence a esta organização.';
    end if;
  end if;

  return query
  insert into public.org_member_invites (org_id, email, criado_por_user_id, access_type_id)
  values (p_org_id, lower(btrim(p_email)), p_criado_por_user_id, p_access_type_id)
  returning org_member_invites.token, org_member_invites.expira_em;
end;
$function$;

revoke all on function public.fn_org_membro_invite_criar(uuid, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_org_membro_invite_criar(uuid, text, uuid, uuid) to service_role;

-- fn_org_membro_invite_aceitar já tinha a correção do #variable_conflict (ver
-- fix-fn-org-membro-invite-aceitar-ambiguous-org-id.sql) — mantém ela, só acrescenta
-- access_type_id no insert de org_members.
create or replace function public.fn_org_membro_invite_aceitar(
  p_token text,
  p_user_id uuid
)
returns table(ok boolean, motivo text, org_id uuid)
language plpgsql
security definer
set search_path to 'public'
as $function$
#variable_conflict use_column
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

  insert into public.org_members (org_id, user_id, role_base, pode_ver_dinheiro, access_type_id)
  values (v_invite.org_id, p_user_id, 'operacional', false, v_invite.access_type_id)
  on conflict (org_id, user_id) do nothing;

  update public.org_member_invites set usado = true where id = v_invite.id;

  return query select true, null::text, v_invite.org_id;
end;
$function$;

revoke all on function public.fn_org_membro_invite_aceitar(text, uuid) from public, anon, authenticated;
grant execute on function public.fn_org_membro_invite_aceitar(text, uuid) to service_role;
