-- Simplificação do projeto "Alertas via WhatsApp" (docs/SCHEMA.md) — pedido explícito do
-- Sr Stark (2026-12-04): "igual funciona hoje o e-mail, porém via WhatsApp". E-mail nunca
-- teve opt-in separado (lib/notifyEmail.ts só checa se existe e-mail); WhatsApp passa a
-- seguir o mesmo critério — telefone cadastrado = recebe, sem flag de consentimento à
-- parte. Nada em produção depende ainda dessas colunas/funções (código novo, não
-- deployado) — seguro derrubar e recriar na mesma migração.

alter table public.sellers drop column if exists whatsapp_opt_in;
alter table public.sellers drop column if exists whatsapp_opt_in_em;

alter table public.fornecedores drop column if exists whatsapp_opt_in;
alter table public.fornecedores drop column if exists whatsapp_opt_in_em;

alter table public.org_members drop column if exists whatsapp_opt_in;
alter table public.org_members drop column if exists whatsapp_opt_in_em;

drop function if exists public.fn_whatsapp_destinatario_por_user_id(uuid);
create function public.fn_whatsapp_destinatario_por_user_id(p_user_id uuid)
returns table(telefone text)
language sql
security definer
set search_path to 'public'
as $function$
  select f.telefone
  from public.org_members om
  join public.fornecedores f on f.id = om.fornecedor_id
  where om.user_id = p_user_id and om.fornecedor_id is not null
  union all
  select s.telefone
  from public.org_members om
  join public.sellers s on s.id = om.seller_id
  where om.user_id = p_user_id and om.seller_id is not null
  union all
  select om.telefone
  from public.org_members om
  where om.user_id = p_user_id
    and om.fornecedor_id is null
    and om.seller_id is null
    and om.role_base in ('owner', 'admin')
  limit 1;
$function$;

revoke all on function public.fn_whatsapp_destinatario_por_user_id(uuid) from public, anon, authenticated;
grant execute on function public.fn_whatsapp_destinatario_por_user_id(uuid) to service_role;

drop function if exists public.fn_org_member_whatsapp_opt_in_set(uuid, text, boolean);
create function public.fn_org_member_telefone_set(p_user_id uuid, p_telefone text)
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
    and role_base in ('owner', 'admin');
$function$;

revoke all on function public.fn_org_member_telefone_set(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_org_member_telefone_set(uuid, text) to service_role;
