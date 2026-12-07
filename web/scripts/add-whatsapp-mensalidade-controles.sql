-- Alerta de mensalidade via WhatsApp (1º caso real do canal — ver docs/SCHEMA.md "Alertas
-- via WhatsApp"). Cadência aprovada pelo Sr Stark (2026-12-07): "vencendo" 1x só (3 dias
-- antes), "vencida" escalonada (D0 do bloqueio, +3d, +7d, depois 1x/semana — nunca diário
-- infinito, pra não derrubar a qualidade do número oficial), resumo de inadimplentes pro
-- admin 1x/dia. Controles como colunas na própria financial_mensalidades (dado derivado =
-- coluna, não tabela nova).

alter table public.financial_mensalidades
  add column if not exists wa_vencendo_enviado_em timestamptz,
  add column if not exists wa_vencida_envios integer not null default 0,
  add column if not exists wa_vencida_ultimo_em timestamptz;

-- Marca o envio de um alerta WhatsApp da mensalidade (escrita nova → RPC, regra 9).
-- p_evento: 'vencendo' (1x) | 'vencida' (incrementa contador da cadência escalonada).
create or replace function public.fn_mensalidade_wa_marcar(p_id uuid, p_evento text)
returns void
language sql
security definer
set search_path to 'public'
as $function$
  update public.financial_mensalidades
  set wa_vencendo_enviado_em = case when p_evento = 'vencendo' then now() else wa_vencendo_enviado_em end,
      wa_vencida_envios = case when p_evento = 'vencida' then wa_vencida_envios + 1 else wa_vencida_envios end,
      wa_vencida_ultimo_em = case when p_evento = 'vencida' then now() else wa_vencida_ultimo_em end
  where id = p_id;
$function$;

revoke all on function public.fn_mensalidade_wa_marcar(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_mensalidade_wa_marcar(uuid, text) to service_role;

-- Último envio de WhatsApp de um tipo pra um user (trava "1x/dia" do resumo do admin).
-- whatsapp_mensagens é tabela pós-regra-9: leitura só via RPC.
create or replace function public.fn_whatsapp_ultimo_envio(p_user_id uuid, p_tipo text)
returns timestamptz
language sql
security definer
set search_path to 'public'
as $function$
  select max(criado_em)
  from public.whatsapp_mensagens
  where user_id = p_user_id and tipo = p_tipo and status <> 'falhou';
$function$;

revoke all on function public.fn_whatsapp_ultimo_envio(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_whatsapp_ultimo_envio(uuid, text) to service_role;

-- Índice pro fn_whatsapp_ultimo_envio não varrer a tabela conforme o histórico cresce
-- (checklist "RPC índice, sempre").
create index if not exists idx_whatsapp_mensagens_user_tipo_criado
  on public.whatsapp_mensagens(user_id, tipo, criado_em desc);
