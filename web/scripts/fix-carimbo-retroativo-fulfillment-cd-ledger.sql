-- Correção 2026-12-08: a captura de valor_fulfillment_dropcore na criação da linha do
-- ledger (documentada em 2026-11-21) nunca tinha sido implementada de verdade no código —
-- todas as linhas da história estavam com 0, então o repasse nunca descontou a taxa de CD
-- de nenhum fornecedor. O código foi corrigido em web/lib/blockSale.ts (executeBlockSale
-- agora captura fornecedores.cd_fulfillment_taxa_valor quando opera_no_cd = true).
--
-- Este script carimbou retroativamente as linhas de ciclos AINDA NÃO FECHADOS
-- (>= 2026-12-08; ciclos até 2026-12-01 já estavam pagos e não foram tocados), pra que o
-- fechamento do repasse de 08/12 já saísse com a cobrança de CD.
-- Aplicado em produção em 2026-12-08: 6 linhas (CONSENSO taxa R$3,50; DIEGO PEREIRA
-- taxa R$1,50 — ciclos 08/12 e 15/12). DJULIOS tem taxa 0 (isento), não afetado.
--
-- Pode ser rodado de novo com segurança (idempotente: só pega linha com fulfillment = 0)
-- — útil se entrarem vendas novas antes do deploy do código corrigido.

UPDATE public.financial_ledger l
SET valor_fulfillment_dropcore = f.cd_fulfillment_taxa_valor
FROM public.fornecedores f
WHERE f.id = l.fornecedor_id
  AND l.tipo IN ('BLOQUEIO', 'VENDA')
  AND l.ciclo_repasse >= '2026-12-08'
  AND COALESCE(l.valor_fulfillment_dropcore, 0) = 0
  AND f.opera_no_cd = true
  AND f.cd_fulfillment_taxa_valor > 0;
