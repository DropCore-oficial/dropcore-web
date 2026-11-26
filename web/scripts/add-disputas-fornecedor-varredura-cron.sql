-- Cron de segurança pra disputa fornecedor x seller (2026-11-26): detecção em tempo real
-- (webhook "claims" -> detectarDisputasFornecedorPorMlUserId) depende 100% do ML entregar o
-- webhook. Achado real: essa detecção antes só rodava dentro do gestor de IA "Amanda", atrás
-- do add-on pago `gestores_ia_addon_ativo` — nenhum seller sem o add-on tinha reclamação com
-- evidência virando disputa nenhuma, mesmo sendo dinheiro de verdade (quem arca com o custo,
-- fornecedor ou seller). Corrigido: webhook agora chama direto, independente de add-on.
-- Essa rotina varre TODO seller com integração ML ativa 1x/dia, sem depender de add-on nem
-- do webhook ter chegado — mesmo princípio e mesmo horário já usado pra devolução (ver
-- add-ml-devolucao-varredura-cron.sql).
-- Lock advisory 913028 (próximo livre; até 913027 já em uso por outros crons).

CREATE OR REPLACE FUNCTION public.dropcore_try_disputas_fornecedor_varredura_lock()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pg_try_advisory_lock(913028);
$$;

CREATE OR REPLACE FUNCTION public.dropcore_release_disputas_fornecedor_varredura_lock()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT pg_advisory_unlock(913028);
$$;

-- Função SECURITY DEFINER nasce aberta por default do Supabase — revoke explícito sempre
-- (regra inegociável 9 / checklist do CLAUDE.md), só o pg_cron (role postgres) chama.
REVOKE ALL ON FUNCTION public.dropcore_try_disputas_fornecedor_varredura_lock FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.dropcore_release_disputas_fornecedor_varredura_lock FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dropcore_try_disputas_fornecedor_varredura_lock() TO postgres;
GRANT EXECUTE ON FUNCTION public.dropcore_release_disputas_fornecedor_varredura_lock() TO postgres;

-- 1x por dia, 04h30 UTC (01h30 BRT) — logo depois da varredura de devolução (04h UTC), pra
-- não concorrer pelo mesmo horário.
SELECT cron.schedule(
  'dropcore-disputas-fornecedor-varredura',
  '30 4 * * *',
  $$SELECT public.dropcore_cron_http_post('/api/cron/disputas-fornecedor-varredura', 120000);$$
);
