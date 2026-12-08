-- Observabilidade de avisos (decisão Sr Stark 2026-12-08, pacote de 3 itens):
-- 1) e-mail era ponto cego (notifyEmail não gravava nada) → tabela email_logs no molde
--    da whatsapp_mensagens, escrita/leitura só via RPC (regra inegociável 9);
-- 2) alerta horário de falha de envio (WhatsApp+e-mail) pro WhatsApp do admin;
-- 3) placar diário de saúde dos envios às 8h.
-- RLS ligada sem policy de propósito: ninguém acessa direto, só service_role via RPC.

create table if not exists public.email_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  tipo text not null default 'generico',
  assunto text not null,
  destinatario text not null,
  status text not null check (status in ('enviado', 'falhou')),
  erro text,
  criado_em timestamptz not null default now()
);

alter table public.email_logs enable row level security;

create index if not exists idx_email_logs_criado on public.email_logs (criado_em desc);
create index if not exists idx_email_logs_status_criado on public.email_logs (status, criado_em desc);

-- whatsapp_mensagens só tinha índice composto (user_id, tipo, criado_em) — as consultas
-- de saúde/falha varrem por janela de tempo pura.
create index if not exists idx_whatsapp_mensagens_criado on public.whatsapp_mensagens (criado_em desc);
create index if not exists idx_whatsapp_mensagens_status_criado on public.whatsapp_mensagens (status, criado_em desc);

create or replace function public.fn_email_log_registrar(
  p_user_id uuid,
  p_tipo text,
  p_assunto text,
  p_destinatario text,
  p_status text,
  p_erro text
)
returns uuid
language sql
security definer
set search_path to 'public'
as $$
  insert into public.email_logs (user_id, tipo, assunto, destinatario, status, erro)
  values (p_user_id, coalesce(p_tipo, 'generico'), p_assunto, p_destinatario, p_status, p_erro)
  returning id;
$$;

-- Falhas de envio na janela (alerta horário). Exclui o próprio alerta de falhas pra não
-- retroalimentar (falha do alerta viraria alerta da falha do alerta, loop infinito).
create or replace function public.fn_envios_falhas_janela(p_desde timestamptz)
returns table(canal text, tipo text, erro text, qtd bigint)
language sql
security definer
set search_path to 'public'
as $$
  select 'whatsapp'::text, w.tipo, coalesce(w.erro, 'erro não registrado'), count(*)
  from public.whatsapp_mensagens w
  where w.criado_em >= p_desde and w.status = 'falhou' and w.tipo <> 'envio_falhas_alerta'
  group by w.tipo, coalesce(w.erro, 'erro não registrado')
  union all
  select 'email'::text, e.tipo, coalesce(e.erro, 'erro não registrado'), count(*)
  from public.email_logs e
  where e.criado_em >= p_desde and e.status = 'falhou'
  group by e.tipo, coalesce(e.erro, 'erro não registrado');
$$;

-- Placar diário de saúde dos envios (janela = ontem em BRT, calculada pelo chamador).
create or replace function public.fn_envios_saude_resumo(p_desde timestamptz, p_ate timestamptz)
returns table(
  wa_total bigint,
  wa_entregues bigint,
  wa_pendentes bigint,
  wa_falhas bigint,
  emails_total bigint,
  emails_falhas bigint,
  sinos bigint
)
language sql
security definer
set search_path to 'public'
as $$
  select
    (select count(*) from public.whatsapp_mensagens w where w.criado_em >= p_desde and w.criado_em < p_ate),
    (select count(*) from public.whatsapp_mensagens w where w.criado_em >= p_desde and w.criado_em < p_ate and w.status in ('delivered', 'read')),
    (select count(*) from public.whatsapp_mensagens w where w.criado_em >= p_desde and w.criado_em < p_ate and w.status in ('enviado', 'sent')),
    (select count(*) from public.whatsapp_mensagens w where w.criado_em >= p_desde and w.criado_em < p_ate and w.status = 'falhou'),
    (select count(*) from public.email_logs e where e.criado_em >= p_desde and e.criado_em < p_ate),
    (select count(*) from public.email_logs e where e.criado_em >= p_desde and e.criado_em < p_ate and e.status = 'falhou'),
    (select count(*) from public.notifications n where n.criado_em >= p_desde and n.criado_em < p_ate);
$$;

revoke all on function public.fn_email_log_registrar(uuid, text, text, text, text, text) from public;
revoke all on function public.fn_email_log_registrar(uuid, text, text, text, text, text) from authenticated;
grant execute on function public.fn_email_log_registrar(uuid, text, text, text, text, text) to service_role;

revoke all on function public.fn_envios_falhas_janela(timestamptz) from public;
revoke all on function public.fn_envios_falhas_janela(timestamptz) from authenticated;
grant execute on function public.fn_envios_falhas_janela(timestamptz) to service_role;

revoke all on function public.fn_envios_saude_resumo(timestamptz, timestamptz) from public;
revoke all on function public.fn_envios_saude_resumo(timestamptz, timestamptz) from authenticated;
grant execute on function public.fn_envios_saude_resumo(timestamptz, timestamptz) to service_role;

-- Cron horário do alerta de falhas (aos :10, depois dos crons que mandam coisa na hora
-- cheia — assim a falha deles entra na mesma varredura).
select cron.schedule(
  'dropcore-alertas-envio-falhas',
  '10 * * * *',
  $$SELECT public.dropcore_cron_http_post('/api/cron/alertas-envio-falhas');$$
);
