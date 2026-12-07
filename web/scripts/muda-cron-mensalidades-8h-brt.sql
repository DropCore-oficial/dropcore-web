-- Pedido Sr Stark (2026-12-07): o cron diário de mensalidades (que agora também dispara os
-- alertas de WhatsApp de mensalidade) passa a rodar às 8h da manhã HORÁRIO DE BRASÍLIA
-- (= 11:00 UTC; antes era 09:00 UTC = 6h BRT). pg_cron não entende timezone — fica em UTC.
select cron.unschedule('dropcore-mensalidades-mes');
select cron.schedule(
  'dropcore-mensalidades-mes',
  '0 11 * * *',
  $$SELECT public.dropcore_cron_http_post('/api/cron/mensalidades-mes');$$
);
