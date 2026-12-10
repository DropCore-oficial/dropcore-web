-- Correção de dados 2026-12-10: a mensalidade de dezembro da Smooth Modas (venc 10/12,
-- R$ 97,90) foi gerada em 02/12, ANTES do trial de 60 dias ser registrado no cadastro
-- (trial_valido_ate = 2027-02-08). O gerador não cancela retroativamente mensalidade já
-- criada quando um trial é concedido depois — a cobrança ficou órfã do combinado e ainda
-- disparou lembrete de WhatsApp em 09/12. Cancelada com aprovação do Sr Stark; a primeira
-- cobrança real nasce no ciclo de fevereiro com vencimento no fim do teste (regra de
-- 2026-12-02). Aplicado em produção em 2026-12-10: 1 linha.
--
-- Melhoria sugerida (não feita): ao conceder trial, cancelar automaticamente mensalidade
-- pendente com vencimento dentro da janela do teste.

UPDATE public.financial_mensalidades
SET status = 'cancelado'
WHERE entidade_id = '8d18d1e1-90e9-499d-b9e6-9e8dd03448c2' -- seller Smooth Modas
  AND tipo = 'seller'
  AND vencimento_em::date = '2026-12-10'
  AND status = 'pendente';
