-- Achado 2026-11-26 (Sr Stark): ml_sync_log e ml_sync_falhas (status='resolvido') não
-- tinham NENHUMA limpeza — cresciam pra sempre. ml_sync_log já tinha 517 mil linhas / 186 MB
-- em só 7 dias (a tela que lê de lá, fn_ml_sync_log_listar_admin, só mostra as últimas 50 —
-- não precisa de histórico longo nenhum). ml_sync_falhas tinha 20.593 linhas / 6,2 MB em 14
-- dias; falha "resolvido" só serve pra auditoria/debug recente, não pra sempre.
--
-- Retenção: ml_sync_log 7 dias (puro log, tela só usa os últimos 50); ml_sync_falhas
-- 'resolvido' 30 dias (vale manter um pouco mais pra investigação tipo a de hoje). Nunca
-- apaga 'pendente'/'esgotado' — esses continuam vivos até resolver de verdade.

CREATE OR REPLACE FUNCTION public.fn_limpar_logs_ml_antigos()
RETURNS TABLE(apagados_sync_log bigint, apagados_sync_falhas bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_log bigint;
  v_falhas bigint;
BEGIN
  DELETE FROM public.ml_sync_log WHERE criado_em < now() - interval '7 days';
  GET DIAGNOSTICS v_log = ROW_COUNT;

  DELETE FROM public.ml_sync_falhas
  WHERE status = 'resolvido' AND atualizado_em < now() - interval '30 days';
  GET DIAGNOSTICS v_falhas = ROW_COUNT;

  RETURN QUERY SELECT v_log, v_falhas;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_limpar_logs_ml_antigos FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_limpar_logs_ml_antigos() TO postgres;

-- 1x por dia, 05h UTC (02h BRT) — depois das varreduras de devolução/disputa (04h/04h30).
SELECT cron.schedule(
  'dropcore-limpeza-logs-ml-antigos',
  '0 5 * * *',
  $$SELECT public.dropcore_cron_http_post('/api/cron/limpeza-logs-ml-antigos', 60000);$$
);
