-- Rotina diária pedindo a todo seller ativo a "liberação de hoje" do Mercado Livre
-- (código de autorização de devolução) — só WhatsApp, decisão Sr Stark 2026-12-07.
-- Roda todo dia às 7:30 HORÁRIO DE BRASÍLIA (= 10:30 UTC; pg_cron fica em UTC).
select cron.schedule(
  'dropcore-codigo-devolucao-diario',
  '30 10 * * *',
  $$SELECT public.dropcore_cron_http_post('/api/cron/codigo-devolucao-diario');$$
);
