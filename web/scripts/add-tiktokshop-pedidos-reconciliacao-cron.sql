-- Fase 3 do TikTok Shop (2026-12-16): reconciliação de pedidos + ajustes de RPC.
-- 1) Lock advisory do cron (IDs já usados: 913001/02 Olist, 913010 Bling, 913011
--    bloqueados, 913012 etiqueta-olist, 913014 postado-auto, 913015 ml-reconciliacao).
-- 2) Agenda o cron a cada 15 min (mesmo ritmo do ML).
-- 3) fn_seller_tiktokshop_integracao_get ganha created_at — o ingest precisa ignorar
--    pedido criado antes da conexão (lição do ML de 2026-09-26). Tipo de retorno muda →
--    DROP + CREATE.
-- 4) fn_seller_tiktokshop_integracoes_conectadas — lista pros sellers da varredura.

CREATE OR REPLACE FUNCTION public.dropcore_try_tiktokshop_pedidos_reconciliacao_lock()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pg_try_advisory_lock(913016);
$$;

CREATE OR REPLACE FUNCTION public.dropcore_release_tiktokshop_pedidos_reconciliacao_lock()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pg_advisory_unlock(913016);
$$;

GRANT EXECUTE ON FUNCTION public.dropcore_try_tiktokshop_pedidos_reconciliacao_lock() TO postgres;
GRANT EXECUTE ON FUNCTION public.dropcore_release_tiktokshop_pedidos_reconciliacao_lock() TO postgres;

SELECT cron.schedule(
  'dropcore-tiktokshop-pedidos-reconciliacao',
  '*/15 * * * *',
  $$SELECT public.dropcore_cron_http_post('/api/cron/tiktokshop-pedidos-reconciliacao');$$
);

-- created_at no retorno (tipo muda → drop primeiro).
DROP FUNCTION public.fn_seller_tiktokshop_integracao_get(uuid);

CREATE FUNCTION public.fn_seller_tiktokshop_integracao_get(p_seller_id uuid)
RETURNS TABLE (
  seller_id uuid,
  org_id uuid,
  tts_open_id text,
  tts_seller_name text,
  tts_shop_id text,
  tts_shop_cipher text,
  tts_shop_region text,
  tts_access_token text,
  tts_refresh_token text,
  tts_access_token_expires_at timestamptz,
  tts_refresh_token_expires_at timestamptz,
  created_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT i.seller_id, i.org_id, i.tts_open_id, i.tts_seller_name, i.tts_shop_id,
         i.tts_shop_cipher, i.tts_shop_region, i.tts_access_token, i.tts_refresh_token,
         i.tts_access_token_expires_at, i.tts_refresh_token_expires_at, i.created_at
  FROM public.seller_tiktokshop_integrations i
  WHERE i.seller_id = p_seller_id
  LIMIT 1;
$$;

CREATE FUNCTION public.fn_seller_tiktokshop_integracoes_conectadas()
RETURNS TABLE (seller_id uuid, org_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT i.seller_id, i.org_id
  FROM public.seller_tiktokshop_integrations i
  WHERE i.tts_access_token IS NOT NULL;
$$;

-- Índice parcial pro WHERE da listagem de conectadas (regra "RPC índice") — hoje a tabela
-- é 1 linha por seller conectado (minúscula), mas a regra vale desde já.
CREATE INDEX seller_tiktokshop_integrations_conectadas_idx
  ON public.seller_tiktokshop_integrations (seller_id)
  WHERE tts_access_token IS NOT NULL;

REVOKE ALL ON FUNCTION public.fn_seller_tiktokshop_integracao_get(uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_seller_tiktokshop_integracoes_conectadas() FROM public, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.fn_seller_tiktokshop_integracao_get(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_seller_tiktokshop_integracoes_conectadas() TO service_role;
