-- Fase 7 do TikTok Shop (2026-12-16): devoluções do TikTok entram no MESMO registro,
-- trava financeira e telas do ML (seller_ml_devolucoes_detectadas + fn_devolucao_*),
-- com ml_claim_id prefixado 'tts:{return_id}' e criterio novo 'tts_return' (a API do
-- TikTok é explícita — sem a heurística repentant/sem_evidencia do ML).
-- As varreduras do ML foram blindadas no código pra pular 'tts:%' e vice-versa.

ALTER TABLE public.seller_ml_devolucoes_detectadas
  DROP CONSTRAINT seller_ml_devolucoes_detectadas_criterio_check;

ALTER TABLE public.seller_ml_devolucoes_detectadas
  ADD CONSTRAINT seller_ml_devolucoes_detectadas_criterio_check
  CHECK (criterio IN ('repentant', 'sem_evidencia', 'tts_return'));
