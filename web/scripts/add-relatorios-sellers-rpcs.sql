-- add-relatorios-sellers-rpcs.sql (2026-12-14)
--
-- Relatórios de venda/devolução pros sellers (aprovados pelo Sr Stark na prévia visual):
--   1. fn_seller_relatorio_diario   — resumo de ontem (e-mail + sino + WhatsApp 1 linha);
--                                     SÓ envia em dia com movimento (decisão explícita).
--   2. fn_seller_relatorio_semanal  — semana seg→dom completa com comparativo vs anterior.
--   3. fn_org_relatorio_semanal_admin — consolidado da operação pro admin (visão de dono).
-- Janelas chegam prontas como timestamptz (fuso América/São_Paulo resolvido no TS, mesmo
-- padrão de janelaOntemBrt em notifyAdminsSaudeEnvios.ts) — SQL não adivinha fuso.
-- Critério de "venda" = o MESMO do dashboard (fn_org_dashboard_pro_30d): status fora de
-- cancelado/erro_saldo/pendente_estoque/bloqueado e e_teste = false.
-- Grant só service_role (regra 9) — chamadas via supabaseAdmin nos crons.
-- Índices: pedidos/financial_ledger já têm índice por seller_id/org_id (usados pelas
-- listas); janela por criado_em varre no máximo 7 dias de linhas de 1 org — conferido
-- EXPLAIN no dry-run (Index Scan por seller_id, filtro de data em cima).

CREATE OR REPLACE FUNCTION public.fn_seller_relatorio_diario(
  p_org_id uuid, p_seller_id uuid, p_inicio timestamptz, p_fim timestamptz
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
WITH vendas AS (
  SELECT p.id, p.nome_produto, coalesce(p.valor_total, 0) AS valor_total
  FROM public.pedidos p
  WHERE p.org_id = p_org_id AND p.seller_id = p_seller_id
    AND p.criado_em >= p_inicio AND p.criado_em < p_fim
    AND p.status NOT IN ('cancelado','erro_saldo','pendente_estoque','bloqueado')
    AND p.e_teste = false
),
top_produtos AS (
  SELECT v.nome_produto AS produto,
         sum(coalesce(it.un, 1))::int AS un,
         sum(v.valor_total) AS total
  FROM vendas v
  LEFT JOIN LATERAL (
    SELECT sum(pi.quantidade)::int AS un FROM public.pedido_itens pi WHERE pi.pedido_id = v.id
  ) it ON true
  GROUP BY v.nome_produto
  ORDER BY sum(v.valor_total) DESC
  LIMIT 3
),
dev_novas AS (
  SELECT coalesce(p.marketplace_numero, left(f.pedido_id::text, 8)) AS numero,
         coalesce(f.valor_total, 0) AS valor
  FROM public.financial_ledger f
  LEFT JOIN public.pedidos p ON p.id = f.pedido_id
  WHERE f.org_id = p_org_id AND f.seller_id = p_seller_id
    AND f.tipo IN ('BLOQUEIO','VENDA')
    AND f.em_devolucao_desde >= p_inicio AND f.em_devolucao_desde < p_fim
  LIMIT 10
),
dev_concluidas AS (
  SELECT coalesce(p.marketplace_numero, left(d.pedido_id::text, 8)) AS numero,
         coalesce(d.valor_total, 0) AS valor
  FROM public.financial_ledger d
  LEFT JOIN public.pedidos p ON p.id = d.pedido_id
  WHERE d.org_id = p_org_id AND d.seller_id = p_seller_id
    AND d.tipo = 'DEVOLUCAO' AND d.valor_total > 0
    AND d.criado_em >= p_inicio AND d.criado_em < p_fim
  LIMIT 10
),
nf AS (
  SELECT count(*)::int AS pendentes
  FROM public.pedidos p
  WHERE p.org_id = p_org_id AND p.seller_id = p_seller_id
    AND p.status = 'enviado' AND p.canal_venda = 'mercado_livre'
    AND p.etiqueta_pdf_url IS NULL AND p.etiqueta_pdf_base64 IS NULL
    AND p.etiqueta_ml_ultimo_erro ILIKE '%invoice_pending%'
),
saldo AS (
  SELECT coalesce(s.saldo_atual, 0) AS disponivel,
         coalesce(s.saldo_bloqueado_devolucao, 0) AS bloqueado_devolucao,
         coalesce(s.nome_responsavel, s.nome) AS nome
  FROM public.sellers s
  WHERE s.id = p_seller_id AND s.org_id = p_org_id
)
SELECT jsonb_build_object(
  'vendas', jsonb_build_object(
    'qtd', (SELECT count(*) FROM vendas),
    'total', (SELECT coalesce(sum(valor_total), 0) FROM vendas)
  ),
  'top_produtos', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM top_produtos x),
  'devolucoes_novas', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM dev_novas x),
  'devolucoes_concluidas', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM dev_concluidas x),
  'nf_pendentes', (SELECT pendentes FROM nf),
  'saldo', (SELECT to_jsonb(s) FROM saldo s)
);
$function$;

REVOKE ALL ON FUNCTION public.fn_seller_relatorio_diario(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_seller_relatorio_diario(uuid, uuid, timestamptz, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_seller_relatorio_semanal(
  p_org_id uuid, p_seller_id uuid,
  p_inicio timestamptz, p_fim timestamptz,
  p_prev_inicio timestamptz, p_prev_fim timestamptz
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
WITH vendas AS (
  SELECT p.id, p.nome_produto, coalesce(p.valor_total, 0) AS valor_total,
         (p.criado_em AT TIME ZONE 'America/Sao_Paulo')::date AS dia
  FROM public.pedidos p
  WHERE p.org_id = p_org_id AND p.seller_id = p_seller_id
    AND p.criado_em >= p_inicio AND p.criado_em < p_fim
    AND p.status NOT IN ('cancelado','erro_saldo','pendente_estoque','bloqueado')
    AND p.e_teste = false
),
vendas_prev AS (
  SELECT coalesce(p.valor_total, 0) AS valor_total
  FROM public.pedidos p
  WHERE p.org_id = p_org_id AND p.seller_id = p_seller_id
    AND p.criado_em >= p_prev_inicio AND p.criado_em < p_prev_fim
    AND p.status NOT IN ('cancelado','erro_saldo','pendente_estoque','bloqueado')
    AND p.e_teste = false
),
por_dia AS (
  SELECT dia, count(*)::int AS qtd, sum(valor_total) AS total
  FROM vendas GROUP BY dia ORDER BY dia
),
top_produtos AS (
  SELECT v.nome_produto AS produto,
         sum(coalesce(it.un, 1))::int AS un,
         sum(v.valor_total) AS total
  FROM vendas v
  LEFT JOIN LATERAL (
    SELECT sum(pi.quantidade)::int AS un FROM public.pedido_itens pi WHERE pi.pedido_id = v.id
  ) it ON true
  GROUP BY v.nome_produto
  ORDER BY sum(v.valor_total) DESC
  LIMIT 5
),
dev_novas AS (
  SELECT f.id, coalesce(f.valor_total, 0) AS valor, p.nome_produto
  FROM public.financial_ledger f
  LEFT JOIN public.pedidos p ON p.id = f.pedido_id
  WHERE f.org_id = p_org_id AND f.seller_id = p_seller_id
    AND f.tipo IN ('BLOQUEIO','VENDA')
    AND f.em_devolucao_desde >= p_inicio AND f.em_devolucao_desde < p_fim
),
dev_novas_prev AS (
  SELECT count(*)::int AS qtd
  FROM public.financial_ledger f
  WHERE f.org_id = p_org_id AND f.seller_id = p_seller_id
    AND f.tipo IN ('BLOQUEIO','VENDA')
    AND f.em_devolucao_desde >= p_prev_inicio AND f.em_devolucao_desde < p_prev_fim
),
dev_concluidas AS (
  SELECT coalesce(d.valor_total, 0) AS valor
  FROM public.financial_ledger d
  WHERE d.org_id = p_org_id AND d.seller_id = p_seller_id
    AND d.tipo = 'DEVOLUCAO' AND d.valor_total > 0
    AND d.criado_em >= p_inicio AND d.criado_em < p_fim
),
dev_mantidas AS (
  SELECT coalesce(f.valor_total, 0) AS valor
  FROM public.financial_ledger f
  WHERE f.org_id = p_org_id AND f.seller_id = p_seller_id
    AND f.tipo IN ('BLOQUEIO','VENDA')
    AND f.referencia ILIKE '%venda mantida%'
    AND f.atualizado_em >= p_inicio AND f.atualizado_em < p_fim
),
dev_produto_repetido AS (
  SELECT nome_produto AS produto, count(*)::int AS qtd
  FROM dev_novas WHERE nome_produto IS NOT NULL
  GROUP BY nome_produto HAVING count(*) >= 2
  ORDER BY count(*) DESC LIMIT 1
),
creditos AS (
  SELECT coalesce(sum(l.valor_restante), 0) AS valor, min(l.expira_em) AS primeira_data
  FROM public.seller_credit_lots l
  WHERE l.org_id = p_org_id AND l.seller_id = p_seller_id
    AND l.status = 'ativo' AND l.valor_restante > 0
    AND l.expira_em IS NOT NULL
    AND l.expira_em <= now() + interval '30 days'
),
saldo AS (
  SELECT coalesce(s.saldo_atual, 0) AS disponivel,
         coalesce(s.saldo_bloqueado_devolucao, 0) AS bloqueado_devolucao,
         coalesce(s.nome_responsavel, s.nome) AS nome
  FROM public.sellers s
  WHERE s.id = p_seller_id AND s.org_id = p_org_id
)
SELECT jsonb_build_object(
  'atual', jsonb_build_object(
    'qtd', (SELECT count(*) FROM vendas),
    'total', (SELECT coalesce(sum(valor_total), 0) FROM vendas)
  ),
  'anterior', jsonb_build_object(
    'qtd', (SELECT count(*) FROM vendas_prev),
    'total', (SELECT coalesce(sum(valor_total), 0) FROM vendas_prev)
  ),
  'por_dia', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.dia), '[]'::jsonb) FROM por_dia x),
  'top_produtos', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM top_produtos x),
  'dev', jsonb_build_object(
    'novas_qtd', (SELECT count(*) FROM dev_novas),
    'novas_valor', (SELECT coalesce(sum(valor), 0) FROM dev_novas),
    'novas_prev_qtd', (SELECT qtd FROM dev_novas_prev),
    'concluidas_qtd', (SELECT count(*) FROM dev_concluidas),
    'concluidas_valor', (SELECT coalesce(sum(valor), 0) FROM dev_concluidas),
    'mantidas_qtd', (SELECT count(*) FROM dev_mantidas),
    'mantidas_valor', (SELECT coalesce(sum(valor), 0) FROM dev_mantidas)
  ),
  'dev_produto_repetido', (SELECT to_jsonb(x) FROM dev_produto_repetido x),
  'creditos_expirando', (SELECT to_jsonb(c) FROM creditos c),
  'saldo', (SELECT to_jsonb(s) FROM saldo s)
);
$function$;

REVOKE ALL ON FUNCTION public.fn_seller_relatorio_semanal(uuid, uuid, timestamptz, timestamptz, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_seller_relatorio_semanal(uuid, uuid, timestamptz, timestamptz, timestamptz, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_org_relatorio_semanal_admin(
  p_org_id uuid,
  p_inicio timestamptz, p_fim timestamptz,
  p_prev_inicio timestamptz, p_prev_fim timestamptz
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
WITH vendas AS (
  SELECT p.seller_id, coalesce(p.valor_total, 0) AS valor_total, coalesce(p.valor_dropcore, 0) AS valor_dropcore
  FROM public.pedidos p
  WHERE p.org_id = p_org_id
    AND p.criado_em >= p_inicio AND p.criado_em < p_fim
    AND p.status NOT IN ('cancelado','erro_saldo','pendente_estoque','bloqueado')
    AND p.e_teste = false
),
vendas_prev AS (
  SELECT p.seller_id, coalesce(p.valor_total, 0) AS valor_total, coalesce(p.valor_dropcore, 0) AS valor_dropcore
  FROM public.pedidos p
  WHERE p.org_id = p_org_id
    AND p.criado_em >= p_prev_inicio AND p.criado_em < p_prev_fim
    AND p.status NOT IN ('cancelado','erro_saldo','pendente_estoque','bloqueado')
    AND p.e_teste = false
),
ranking AS (
  SELECT s.nome AS seller, count(*)::int AS qtd, sum(v.valor_total) AS volume,
         coalesce((SELECT sum(vp.valor_total) FROM vendas_prev vp WHERE vp.seller_id = v.seller_id), 0) AS volume_anterior
  FROM vendas v
  LEFT JOIN public.sellers s ON s.id = v.seller_id
  GROUP BY v.seller_id, s.nome
  ORDER BY sum(v.valor_total) DESC
  LIMIT 5
),
dev_novas AS (
  SELECT coalesce(f.valor_total, 0) AS valor
  FROM public.financial_ledger f
  WHERE f.org_id = p_org_id AND f.tipo IN ('BLOQUEIO','VENDA')
    AND f.em_devolucao_desde >= p_inicio AND f.em_devolucao_desde < p_fim
),
dev_novas_prev AS (
  SELECT count(*)::int AS qtd
  FROM public.financial_ledger f
  WHERE f.org_id = p_org_id AND f.tipo IN ('BLOQUEIO','VENDA')
    AND f.em_devolucao_desde >= p_prev_inicio AND f.em_devolucao_desde < p_prev_fim
),
dev_concluidas AS (
  SELECT coalesce(d.valor_total, 0) AS valor
  FROM public.financial_ledger d
  WHERE d.org_id = p_org_id AND d.tipo = 'DEVOLUCAO' AND d.valor_total > 0
    AND d.criado_em >= p_inicio AND d.criado_em < p_fim
),
dev_mantidas AS (
  SELECT coalesce(f.valor_total, 0) AS valor
  FROM public.financial_ledger f
  WHERE f.org_id = p_org_id AND f.tipo IN ('BLOQUEIO','VENDA')
    AND f.referencia ILIKE '%venda mantida%'
    AND f.atualizado_em >= p_inicio AND f.atualizado_em < p_fim
),
debitos AS (
  SELECT coalesce(db.valor_fornecedor, 0) AS valor
  FROM public.financial_debito_descontar db
  WHERE db.org_id = p_org_id AND db.criado_em >= p_inicio AND db.criado_em < p_fim
),
inad AS (
  SELECT count(DISTINCT (m.tipo, m.entidade_id))::int AS qtd, coalesce(sum(m.valor), 0) AS valor
  FROM public.financial_mensalidades m
  WHERE m.org_id = p_org_id AND m.status = 'inadimplente'
),
repasse AS (
  SELECT coalesce(sum(r.valor_total), 0) AS valor, max(r.pago_em) AS ultimo_pago_em
  FROM public.financial_repasse_fornecedor r
  WHERE r.org_id = p_org_id AND r.pago_em >= p_inicio AND r.pago_em < p_fim
),
auditor AS (
  SELECT count(DISTINCT (n.criado_em AT TIME ZONE 'America/Sao_Paulo')::date)::int AS dias_com_alerta
  FROM public.notifications n
  WHERE n.tipo = 'auditoria_financeira_alerta' AND n.criado_em >= p_inicio
)
SELECT jsonb_build_object(
  'atual', jsonb_build_object(
    'qtd', (SELECT count(*) FROM vendas),
    'volume', (SELECT coalesce(sum(valor_total), 0) FROM vendas),
    'dropcore', (SELECT coalesce(sum(valor_dropcore), 0) FROM vendas)
  ),
  'anterior', jsonb_build_object(
    'qtd', (SELECT count(*) FROM vendas_prev),
    'volume', (SELECT coalesce(sum(valor_total), 0) FROM vendas_prev),
    'dropcore', (SELECT coalesce(sum(valor_dropcore), 0) FROM vendas_prev)
  ),
  'ranking', (SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) FROM ranking x),
  'dev', jsonb_build_object(
    'novas_qtd', (SELECT count(*) FROM dev_novas),
    'novas_valor', (SELECT coalesce(sum(valor), 0) FROM dev_novas),
    'novas_prev_qtd', (SELECT qtd FROM dev_novas_prev),
    'concluidas_qtd', (SELECT count(*) FROM dev_concluidas),
    'concluidas_valor', (SELECT coalesce(sum(valor), 0) FROM dev_concluidas),
    'mantidas_qtd', (SELECT count(*) FROM dev_mantidas),
    'mantidas_valor', (SELECT coalesce(sum(valor), 0) FROM dev_mantidas),
    'debitos_qtd', (SELECT count(*) FROM debitos),
    'debitos_valor', (SELECT coalesce(sum(valor), 0) FROM debitos)
  ),
  'inadimplentes', (SELECT to_jsonb(i) FROM inad i),
  'repasse_semana', (SELECT to_jsonb(r) FROM repasse r),
  'auditor_dias_com_alerta_7d', (SELECT dias_com_alerta FROM auditor)
);
$function$;

REVOKE ALL ON FUNCTION public.fn_org_relatorio_semanal_admin(uuid, timestamptz, timestamptz, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_org_relatorio_semanal_admin(uuid, timestamptz, timestamptz, timestamptz, timestamptz) TO service_role;

-- Crons: diário 10:40 UTC (07:40 BRT, só dia com movimento decide no TS);
-- semanal segunda 10:40 UTC (07:40 BRT) cobrindo a semana anterior seg→dom.
SELECT cron.schedule(
  'dropcore-relatorio-diario-sellers',
  '40 10 * * *',
  $$SELECT public.dropcore_cron_http_post('/api/cron/relatorio-diario-sellers', 180000);$$
);
SELECT cron.schedule(
  'dropcore-relatorio-semanal-sellers',
  '40 10 * * 1',
  $$SELECT public.dropcore_cron_http_post('/api/cron/relatorio-semanal-sellers', 180000);$$
);
