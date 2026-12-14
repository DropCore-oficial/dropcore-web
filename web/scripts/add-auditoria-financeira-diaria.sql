-- add-auditoria-financeira-diaria.sql (2026-12-14)
--
-- Robô auditor financeiro diário (aprovado pelo Sr Stark após o incidente do estorno em
-- dobro de devolução — bug rodou 33 dias / R$ 2.615,80 sem ninguém perceber, e só foi
-- achado porque ele desconfiou). O robô NÃO impede bug de nascer: ele impede de crescer —
-- recalcula e cruza invariantes do financeiro 1x/dia e alerta o admin (sino + WhatsApp)
-- em até 24h quando alguma conta não fecha.
--
-- 6 verificações (todas teriam pego os casos reais de nov/dez 2026):
--  1. saldo_divergente      — sellers.saldo_atual ≠ recálculo direto do ledger
--  2. devolvida_sem_par     — BLOQUEIO/VENDA em DEVOLVIDO sem a linha DEVOLUCAO par
--                             (depois do fix de 2026-12-14, par ausente = seller PERDE o estorno)
--  3. estorno_orfao         — linha DEVOLUCAO cuja fonte ("ledger <uuid>" na referencia)
--                             não existe mais ou está em status que não justifica estorno
--                             vivo (fora de PAGO/DEVOLVIDO — ex. venda reativada = duplo benefício)
--  4. devolucao_paga_sem_lancamento — devolução detectada com ledger já PAGO e nenhum
--                             débito/troca lançado (só detecções novas, >= 2026-12-15;
--                             as anteriores foram decididas na mão pelo Sr Stark em 14/12)
--  5. debito_esquecido      — débito a descontar pendente com ciclo vencido há 14+ dias
--  6. saldo_negativo_mascarado — disponível bruto < 0 (o GREATEST(0,..) da função oficial
--                             esconde isso da tela; aqui é denunciado)
--
-- A conta do saldo é REPLICADA de propósito (não chama fn_seller_saldo_from_ledger):
-- reconciliação só vale se o recálculo for independente do código que está sendo auditado.
-- Se a fórmula oficial mudar, esta função TEM que mudar no mesmo commit.
--
-- Nota sobre a regra "RPC índice": roda 1x/dia em lote (não é tela), sobre tabelas
-- pequenas (financial_ledger ~centenas de linhas) — seq scan aceito de propósito; o
-- pareamento por texto de referencia (LIKE '%uuid%') não é indexável e é exatamente o
-- ponto frágil que a verificação 3 existe pra vigiar.

CREATE OR REPLACE FUNCTION public.fn_auditoria_financeira_diaria(p_org_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
WITH calc AS (
  SELECT s.id, s.nome, coalesce(s.saldo_atual, 0) AS saldo_gravado,
    coalesce(sum(l.valor_total) FILTER (WHERE l.tipo = 'CREDITO'), 0)
    - coalesce(sum(l.valor_total) FILTER (WHERE l.tipo IN ('BLOQUEIO','VENDA')
        AND l.status IN ('BLOQUEADO','ENTREGUE','AGUARDANDO_REPASSE','EM_DEVOLUCAO')), 0)
    - coalesce(sum(l.valor_total) FILTER (WHERE l.tipo IN ('BLOQUEIO','VENDA')
        AND l.status IN ('PAGO','DEVOLVIDO')), 0)
    + coalesce(sum(l.valor_total) FILTER (WHERE l.tipo = 'DEVOLUCAO' AND l.valor_total > 0), 0)
      AS disponivel_bruto
  FROM public.sellers s
  LEFT JOIN public.financial_ledger l ON l.seller_id = s.id
  WHERE s.org_id = p_org_id
  GROUP BY s.id, s.nome, s.saldo_atual
),
saldo_divergente AS (
  SELECT nome, saldo_gravado, round(greatest(0, disponivel_bruto)::numeric, 2) AS saldo_calculado
  FROM calc
  WHERE abs(coalesce(saldo_gravado, 0) - greatest(0, disponivel_bruto)) > 0.01
  LIMIT 10
),
saldo_negativo AS (
  SELECT nome, round(disponivel_bruto::numeric, 2) AS disponivel_bruto
  FROM calc
  WHERE disponivel_bruto < -0.01
  LIMIT 10
),
devolvida_sem_par AS (
  SELECT f.id, s.nome AS seller, f.valor_total
  FROM public.financial_ledger f
  LEFT JOIN public.sellers s ON s.id = f.seller_id
  WHERE f.org_id = p_org_id
    AND f.tipo IN ('BLOQUEIO','VENDA')
    AND f.status = 'DEVOLVIDO'
    AND NOT EXISTS (
      SELECT 1 FROM public.financial_ledger d
      WHERE d.tipo = 'DEVOLUCAO' AND d.referencia LIKE '%' || f.id || '%'
    )
  LIMIT 10
),
estorno_orfao AS (
  SELECT d.id, s.nome AS seller, d.valor_total,
         coalesce(f.status::text, 'FONTE_INEXISTENTE') AS fonte_status
  FROM public.financial_ledger d
  LEFT JOIN public.sellers s ON s.id = d.seller_id
  LEFT JOIN public.financial_ledger f
    ON f.id = (regexp_match(d.referencia, 'ledger ([0-9a-f-]{36})'))[1]::uuid
  WHERE d.org_id = p_org_id
    AND d.tipo = 'DEVOLUCAO'
    AND d.valor_total > 0
    AND d.referencia ~ 'ledger [0-9a-f-]{36}'
    AND (f.id IS NULL OR f.status NOT IN ('PAGO','DEVOLVIDO'))
  LIMIT 10
),
devolucao_paga_sem_lancamento AS (
  SELECT det.ml_claim_id, f.id AS ledger_id, f.valor_total
  FROM public.seller_ml_devolucoes_detectadas det
  JOIN public.financial_ledger f ON f.id = det.ledger_id AND f.status = 'PAGO'
  WHERE f.org_id = p_org_id
    AND det.criado_em >= '2026-12-15'
    AND NOT EXISTS (SELECT 1 FROM public.financial_debito_descontar db WHERE db.ledger_id = f.id)
    AND NOT EXISTS (SELECT 1 FROM public.financial_troca_pendente t WHERE t.ledger_original_id = f.id)
  LIMIT 10
),
debito_esquecido AS (
  SELECT db.id, fo.nome AS fornecedor, db.valor_fornecedor, db.ciclo_a_descontar
  FROM public.financial_debito_descontar db
  LEFT JOIN public.fornecedores fo ON fo.id = db.fornecedor_id
  WHERE db.org_id = p_org_id
    AND db.descontado IS NOT TRUE
    AND db.ciclo_a_descontar < current_date - interval '14 days'
  LIMIT 10
)
SELECT jsonb_build_object(
  'saldo_divergente', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM saldo_divergente x),
  'devolvida_sem_par', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM devolvida_sem_par x),
  'estorno_orfao', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM estorno_orfao x),
  'devolucao_paga_sem_lancamento', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM devolucao_paga_sem_lancamento x),
  'debito_esquecido', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM debito_esquecido x),
  'saldo_negativo_mascarado', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM saldo_negativo x)
);
$function$;

REVOKE ALL ON FUNCTION public.fn_auditoria_financeira_diaria(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_auditoria_financeira_diaria(uuid) TO service_role;

-- 1x/dia às 10:30 UTC (07:30 BRT) — antes do cron de mensalidades das 8h BRT, pra qualquer
-- alerta chegar junto com o começo do dia do admin.
SELECT cron.schedule(
  'dropcore-auditoria-financeira',
  '30 10 * * *',
  $$SELECT public.dropcore_cron_http_post('/api/cron/auditoria-financeira', 120000);$$
);
