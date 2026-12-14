-- fix-saldo-devolucao-estorno-dobro.sql (2026-12-14)
--
-- AUDITORIA 2026-12-14 (suspeita do Sr Stark confirmada): toda devolução PRÉ-repasse
-- estornava o seller EM DOBRO. Os 3 caminhos de liberação (fn_devolucao_fornecedor_confirmar,
-- fn_devolucao_liberar_automatico e o PATCH manual do admin) marcam a linha original
-- BLOQUEIO/VENDA como DEVOLVIDO **e** inserem uma linha tipo DEVOLUCAO (+valor_total).
-- Só que fn_seller_saldo_from_ledger não subtraía linha DEVOLVIDO de nada — virar
-- DEVOLVIDO já devolvia o valor sozinho, e a linha DEVOLUCAO somava DE NOVO.
-- A linha DEVOLUCAO só era correta no pós-repasse (fonte fica PAGO e continua subtraindo).
--
-- Impacto medido em produção (11/11 → 14/12): 68 devoluções, R$ 2.615,80 a mais no saldo —
-- Coimbra Company R$ 1.689,05 (44), Felipão R$ 657,25 (17), Vinz Collection R$ 269,50 (7).
--
-- CORREÇÃO (muda só o leitor, nenhum escritor): linha BLOQUEIO/VENDA em DEVOLVIDO passa a
-- contar como saída (igual PAGO). Com isso cada par "fonte DEVOLVIDO (-V) + linha DEVOLUCAO
-- (+V)" vira estorno único (net 0 = dinheiro de volta 1x), uniforme com o pós-repasse.
-- Conferido antes de rodar: TODA linha DEVOLVIDO tem exatamente 1 linha DEVOLUCAO par
-- (68 ↔ 68, sem órfã, sem triplicata) — ninguém perde estorno legítimo com a mudança.
-- Simulação (saldo disponível hoje → depois): Coimbra 2.676,05 → 987,00;
-- Felipão 1.020,75 → 363,50; Vinz 4.357,25 → 4.087,75; demais sellers inalterados,
-- ninguém negativo.
--
-- Consumidores auditados e NÃO afetados: fn_org_dashboard_pro_30d e orgDashboardProLegacy.ts
-- (semântica própria de DEVOLVIDO, não usam esta função), fn_org_repasse_futuros_preview
-- (só ENTREGUE/AGUARDANDO_REPASSE), extrato do seller (/api/seller/me, só exibição),
-- fluxo de troca (fn_troca_pendente_fornecedor_confirmar: fonte PAGO + débito do
-- fornecedor + pedido de reposição cobrado — já era estorno único, continua certo).
-- Nenhum deploy de código necessário.

-- 1) Função de saldo: DEVOLVIDO entra no balde de saída.
CREATE OR REPLACE FUNCTION public.fn_seller_saldo_from_ledger(p_seller_id uuid)
RETURNS TABLE(saldo_disponivel numeric, saldo_bloqueado numeric, saldo_total numeric, saldo_bloqueado_devolucao numeric)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $function$
declare
  v_credito numeric;
  v_bloqueado numeric;
  v_bloqueado_devolucao numeric;
  v_saida numeric;
  v_devolucao numeric;
begin
  select coalesce(sum(valor_total), 0) into v_credito
  from public.financial_ledger
  where seller_id = p_seller_id and tipo = 'CREDITO';

  select coalesce(sum(valor_total), 0) into v_bloqueado
  from public.financial_ledger
  where seller_id = p_seller_id
    and tipo in ('BLOQUEIO', 'VENDA')
    and status in ('BLOQUEADO', 'ENTREGUE', 'AGUARDANDO_REPASSE', 'EM_DEVOLUCAO');

  select coalesce(sum(valor_total), 0) into v_bloqueado_devolucao
  from public.financial_ledger
  where seller_id = p_seller_id
    and tipo in ('BLOQUEIO', 'VENDA')
    and status = 'EM_DEVOLUCAO';

  -- PAGO = saiu pro fornecedor. DEVOLVIDO = venda desfeita cujo estorno é SEMPRE a linha
  -- tipo DEVOLUCAO par (criada por todos os caminhos de liberação) — contar a fonte como
  -- saída aqui é o que faz o par somar 1x, não 2x (correção 2026-12-14, ver cabeçalho).
  select coalesce(sum(valor_total), 0) into v_saida
  from public.financial_ledger
  where seller_id = p_seller_id
    and tipo in ('BLOQUEIO', 'VENDA')
    and status in ('PAGO', 'DEVOLVIDO');

  select coalesce(sum(valor_total), 0) into v_devolucao
  from public.financial_ledger
  where seller_id = p_seller_id and tipo = 'DEVOLUCAO' and valor_total > 0;

  saldo_bloqueado := v_bloqueado;
  saldo_bloqueado_devolucao := v_bloqueado_devolucao;
  saldo_disponivel := greatest(0, v_credito - v_bloqueado - v_saida + v_devolucao);
  saldo_total := saldo_disponivel + saldo_bloqueado;
  return next;
end;
$function$;

-- 2) Re-sincroniza as colunas espelho em sellers (a trigger fn_sync_seller_saldo_from_ledger
--    só dispara em escrita no ledger — a mudança de fórmula não re-dispara sozinha).
UPDATE public.sellers s
SET saldo_atual = r.saldo_disponivel,
    saldo_bloqueado = r.saldo_bloqueado,
    saldo_bloqueado_devolucao = r.saldo_bloqueado_devolucao,
    atualizado_em = now()
FROM (
  SELECT s2.id AS seller_id, f.saldo_disponivel, f.saldo_bloqueado, f.saldo_bloqueado_devolucao
  FROM public.sellers s2, LATERAL public.fn_seller_saldo_from_ledger(s2.id) f
) r
WHERE r.seller_id = s.id;

-- 3) Conferência pós-aplicação (rodar e comparar com a simulação do cabeçalho):
-- SELECT s.nome, s.saldo_atual, s.saldo_bloqueado, s.saldo_bloqueado_devolucao
-- FROM public.sellers s
-- WHERE s.nome IN ('Coimbra Company', 'Felipão', 'Vinz Collection', 'Athos')
-- ORDER BY s.nome;
