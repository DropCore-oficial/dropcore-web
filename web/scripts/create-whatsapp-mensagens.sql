-- Fase 1 do projeto "Alertas via WhatsApp" (ver docs/SCHEMA.md). notifyEmail.ts é
-- fire-and-forget, sem log — insuficiente aqui porque o WhatsApp precisa correlacionar o
-- wamid (id da mensagem na Meta) com o status de entrega que chega depois, via webhook
-- (sent/delivered/read/failed).

create table public.whatsapp_mensagens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  notification_id uuid references public.notifications(id) on delete set null,
  tipo text not null,
  template_name text not null,
  telefone_e164 text not null,
  wa_message_id text,
  status text not null default 'enviando', -- enviando|enviado|entregue|lido|falhou
  erro text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create index if not exists idx_whatsapp_mensagens_wa_message_id on public.whatsapp_mensagens(wa_message_id);
create index if not exists idx_whatsapp_mensagens_user_id on public.whatsapp_mensagens(user_id);

alter table public.whatsapp_mensagens enable row level security;
-- Sem policy de leitura ampla por enquanto: só service_role acessa, via as 2 RPCs abaixo
-- (lib/notifyUserWhatsApp.ts grava, o webhook atualiza status). Nenhuma tela lê essa
-- tabela ainda — se/quando precisar (ex. admin ver histórico de envio), criar policy
-- dedicada nessa hora, não antes.

create or replace function public.fn_whatsapp_mensagem_registrar(
  p_user_id uuid,
  p_tipo text,
  p_template_name text,
  p_telefone_e164 text,
  p_notification_id uuid default null,
  p_wa_message_id text default null,
  p_status text default 'enviando',
  p_erro text default null
)
returns uuid
language sql
security definer
set search_path to 'public'
as $function$
  insert into public.whatsapp_mensagens (
    user_id, notification_id, tipo, template_name, telefone_e164, wa_message_id, status, erro
  )
  values (
    p_user_id, p_notification_id, p_tipo, p_template_name, p_telefone_e164, p_wa_message_id, p_status, p_erro
  )
  returning id;
$function$;

revoke all on function public.fn_whatsapp_mensagem_registrar(uuid, text, text, text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.fn_whatsapp_mensagem_registrar(uuid, text, text, text, uuid, text, text, text) to service_role;

create or replace function public.fn_whatsapp_mensagem_atualizar_status(p_wa_message_id text, p_status text)
returns void
language sql
security definer
set search_path to 'public'
as $function$
  update public.whatsapp_mensagens
  set status = p_status, atualizado_em = now()
  where wa_message_id = p_wa_message_id;
$function$;

revoke all on function public.fn_whatsapp_mensagem_atualizar_status(text, text) from public, anon, authenticated;
grant execute on function public.fn_whatsapp_mensagem_atualizar_status(text, text) to service_role;
