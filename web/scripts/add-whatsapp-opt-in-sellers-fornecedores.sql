-- Fase 1 do projeto "Alertas via WhatsApp" (ver docs/SCHEMA.md). Opt-in explícito exigido
-- pela política da Meta antes de qualquer mensagem de notificação proativa — não existe
-- hoje em nenhuma tabela. sellers.telefone/fornecedores.telefone já existem (cadastro),
-- não precisam de coluna nova.

alter table public.sellers
  add column if not exists whatsapp_opt_in boolean not null default false,
  add column if not exists whatsapp_opt_in_em timestamptz;

alter table public.fornecedores
  add column if not exists whatsapp_opt_in boolean not null default false,
  add column if not exists whatsapp_opt_in_em timestamptz;

-- Resolve destinatário (telefone + opt-in) a partir do user_id autenticado, sem .from()
-- direto em código novo (regra inegociável 9 do CLAUDE.md). Chamada só por
-- supabaseAdmin.rpc(...) a partir de lib/notifyUserWhatsApp.ts.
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
  limit 1;
$function$;

revoke all on function public.fn_whatsapp_destinatario_por_user_id(uuid) from public, anon, authenticated;
grant execute on function public.fn_whatsapp_destinatario_por_user_id(uuid) to service_role;

-- Garante Index Scan na busca por user_id dentro da função acima (checklist "RPC índice,
-- sempre" do CLAUDE.md) — conferir com EXPLAIN ANALYZE antes de considerar pronto.
create index if not exists idx_org_members_user_id on public.org_members(user_id);
