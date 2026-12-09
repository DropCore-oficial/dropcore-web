-- RPC fn_devolucao_venda_mantida_liberar (2026-12-09): claim de devolução FECHADO no ML
-- sem retorno físico (`return_expired` = cliente nunca postou, prazo venceu; ou
-- `coverage_decision` = ML reembolsou o cliente do próprio bolso, peça ficou com ele) —
-- a venda fica mantida e o valor volta pro fluxo normal do fornecedor: linha sai de
-- EM_DEVOLUCAO pra AGUARDANDO_REPASSE no próximo ciclo. Chamada só pela varredura
-- (passo 4 em mlDevolucaoDeteccao.ts, `processarClaimsFechadosDevolucao`), via
-- supabaseAdmin — por isso sem checagem de auth.uid() e grant só pro service_role
-- (regra inegociável 9 / checklist de função do CLAUDE.md).
-- Linha contestada pelo fornecedor nunca chega aqui (filtro no TS), mas a função
-- reconfere o estado com FOR UPDATE mesmo assim (padrão fn_devolucao_liberar_automatico).

CREATE OR REPLACE FUNCTION public.fn_devolucao_venda_mantida_liberar(p_ledger_id uuid, p_motivo text)
RETURNS TABLE(ok boolean, motivo text, ciclo_repasse date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_row record;
  v_ciclo date;
BEGIN
  SELECT id, status, tipo, pedido_id
    INTO v_row
    FROM public.financial_ledger
   WHERE id = p_ledger_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'Registro não encontrado.', NULL::date;
    RETURN;
  END IF;
  IF v_row.status <> 'EM_DEVOLUCAO' THEN
    RETURN QUERY SELECT false, 'Registro não está mais em devolução.', NULL::date;
    RETURN;
  END IF;
  IF v_row.tipo NOT IN ('BLOQUEIO', 'VENDA') THEN
    RETURN QUERY SELECT false, 'Tipo de registro não permite esta transição.', NULL::date;
    RETURN;
  END IF;

  v_ciclo := public.fn_ciclo_repasse(now());

  UPDATE public.financial_ledger
     SET status = 'AGUARDANDO_REPASSE',
         ciclo_repasse = v_ciclo,
         referencia = coalesce(referencia, '')
           || ' | devolucao encerrada no ML sem retorno fisico (' || coalesce(p_motivo, 'desconhecido')
           || '), venda mantida em ' || to_char(now(), 'YYYY-MM-DD'),
         atualizado_em = now()
   WHERE id = p_ledger_id;

  IF v_row.pedido_id IS NOT NULL THEN
    UPDATE public.pedidos
       SET status = 'aguardando_repasse', atualizado_em = now()
     WHERE id = v_row.pedido_id
       AND status = 'em_devolucao';
  END IF;

  RETURN QUERY SELECT true, NULL::text, v_ciclo;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_devolucao_venda_mantida_liberar(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_devolucao_venda_mantida_liberar(uuid, text) FROM anon;
REVOKE ALL ON FUNCTION public.fn_devolucao_venda_mantida_liberar(uuid, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.fn_devolucao_venda_mantida_liberar(uuid, text) TO service_role;
