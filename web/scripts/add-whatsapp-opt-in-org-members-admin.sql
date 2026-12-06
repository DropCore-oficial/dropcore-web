-- Extensão do projeto "Alertas via WhatsApp" (docs/SCHEMA.md) — 3ª classe de destinatário:
-- admin/colaborador DropCore (org_members com role_base owner/admin, sem fornecedor_id/
-- seller_id vinculado — mesmo recorte que notifyAdminsEtiquetaMlEsgotada.ts já usa pra achar
-- quem notificar no sino). org_members hoje é só vínculo (sem coluna de perfil pessoal);
-- telefone fica direto aqui, 1 linha por colaborador nesse papel.

alter table public.org_members
  add column if not exists telefone text,
  add column if not exists whatsapp_opt_in boolean not null default false,
  add column if not exists whatsapp_opt_in_em timestamptz;

-- 3ª ramificação: quando o user_id é admin/colaborador (sem fornecedor_id/seller_id), pega
-- telefone/opt-in direto de org_members. Mesma assinatura de antes — grants já setados na
-- migração anterior são preservados pelo CREATE OR REPLACE.
create or replace function public.fn_whatsapp_destinatario_por_user_id(p_user_id uuid)
returns table(telefone text, opt_in boolean)
language sql
security definer
set search_path to 'public'
as $function$
  select f.telefone, f.whatsapp_opt_in
  from public.org_members om
  join public.fornecedores f on f.id = om.fornecedor_id
  where om.user_id = p_user_id and om.fornecedor_id is not null
  union all
  select s.telefone, s.whatsapp_opt_in
  from public.org_members om
  join public.sellers s on s.id = om.seller_id
  where om.user_id = p_user_id and om.seller_id is not null
  union all
  select om.telefone, om.whatsapp_opt_in
  from public.org_members om
  where om.user_id = p_user_id
    and om.fornecedor_id is null
    and om.seller_id is null
    and om.role_base in ('owner', 'admin')
  limit 1;
$function$;

-- Escrita do próprio telefone/opt-in pelo colaborador (chamada só por supabaseAdmin a partir
-- de uma rota que já validou o dono da sessão — regra inegociável 9 do CLAUDE.md — por isso
-- não confere auth.uid() aqui dentro, mas só service_role executa).
create or replace function public.fn_org_member_whatsapp_opt_in_set(
  p_user_id uuid,
  p_telefone text,
  p_opt_in boolean
)
returns void
language sql
security definer
set search_path to 'public'
as $function$
  update public.org_members
  set telefone = p_telefone,
      whatsapp_opt_in = p_opt_in,
      whatsapp_opt_in_em = case when p_opt_in then now() else null end
  where user_id = p_user_id
    and fornecedor_id is null
    and seller_id is null
    and role_base in ('owner', 'admin');
$function$;

revoke all on function public.fn_org_member_whatsapp_opt_in_set(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.fn_org_member_whatsapp_opt_in_set(uuid, text, boolean) to service_role;
