-- Alerta diário de nota fiscal pendente pro seller (sino + WhatsApp, sem e-mail —
-- decisão Sr Stark 2026-12-07): roda todo dia às 9h da manhã HORÁRIO DE BRASÍLIA
-- (= 12:00 UTC; pg_cron não entende timezone, fica em UTC). Deadline citado na
-- mensagem: emitir a NF até 12:30 BRT (corte de despacho do ML).
select cron.schedule(
  'dropcore-nota-fiscal-pendente',
  '0 12 * * *',
  $$SELECT public.dropcore_cron_http_post('/api/cron/nota-fiscal-pendente');$$
);
