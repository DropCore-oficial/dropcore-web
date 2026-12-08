-- Correção de dados 2026-12-08: o refechamento do ciclo 2026-11-10 (feito pra varrer um
-- pedido atrasado do CONSENSO) resetou pra 'pendente' os 2 repasses do ciclo que JÁ
-- estavam pagos desde 2026-11-12 (DJULIOS R$3.532,50 e CONSENSO R$35,00) — bug do POST
-- /api/org/financial/repasse-semanal, que gravava status 'pendente' incondicional no
-- upsert do recálculo (corrigido no código na mesma data: agora preserva status de quem
-- já está 'pago').
--
-- Este script devolveu os 2 registros pra 'pago'. O pago_em original (2026-11-12) nunca
-- foi perdido — é o critério do WHERE. Aplicado em produção em 2026-12-08: 2 linhas.
-- Idempotente (re-rodar afeta 0 linhas se não houver vítima nova do mesmo bug).

UPDATE public.financial_repasse_fornecedor
SET status = 'pago'
WHERE ciclo_repasse = '2026-11-10'
  AND status = 'pendente'
  AND pago_em IS NOT NULL;
