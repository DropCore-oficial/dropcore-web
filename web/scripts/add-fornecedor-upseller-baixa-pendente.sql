-- Fecha o gap de estoque do fornecedor que usa sistema externo (ex.: UpSeller) que não tem
-- API de escrita de estoque. Decisão 2026-11-28 (caso DJULIOS): a UpSeller só oferece API de
-- LEITURA de estoque; escrita só existiria no plano Profissional (R$583/mês) via formulário de
-- liberação — fornecedor recusou o upgrade. Saída achada: a UpSeller aceita planilha de
-- "Saída Manual" (Estoque > Entrada/Saída > Saída Manual > Criar Saída > Importar SKU) com só
-- 2 colunas (SKU, Quantidade) como DELTA (baixa, não valor absoluto) — disponível em qualquer
-- plano, sem custo extra. O DropCore gera esse arquivo pronto a partir deste contador; o
-- fornecedor só sobe no UpSeller, sem fazer conta de cabeça nem esquecer pedido.
--
-- Contador soma só em venda real (rpc_debitar_estoque_sku, chamada em debitarEstoquePedido) e
-- desconta em cancelamento (rpc_reverter_estoque_sku) — nunca em edição/import manual de
-- estoque do fornecedor, que usa outras RPCs.

ALTER TABLE public.skus
  ADD COLUMN IF NOT EXISTS upseller_baixa_pendente integer NOT NULL DEFAULT 0;

-- Índice parcial casando exatamente o WHERE de fn_fornecedor_upseller_baixas_pendentes_lista
-- (regra "RPC índice" — conferir com EXPLAIN ANALYZE, não só supor).
CREATE INDEX IF NOT EXISTS idx_skus_fornecedor_upseller_baixa_pendente
  ON public.skus (org_id, fornecedor_id)
  WHERE upseller_baixa_pendente > 0;

-- 1) rpc_debitar_estoque_sku passa a somar também o contador de baixa pendente, na mesma
-- transação/UPDATE do débito de estoque.
CREATE OR REPLACE FUNCTION public.rpc_debitar_estoque_sku(p_sku_id uuid, p_quantidade integer)
 RETURNS TABLE(ok boolean, error_code text, error_message text, sku_id uuid, sku text, estoque_depois integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rowcount integer;
BEGIN
  -- 1) Quantidade inválida
  IF p_quantidade IS NULL OR p_quantidade <= 0 THEN
    RETURN QUERY SELECT
      false,
      'INVALID_QUANTITY'::text,
      'Quantidade deve ser um inteiro maior que zero.'::text,
      NULL::uuid,
      NULL::text,
      NULL::integer;
    RETURN;
  END IF;

  -- 2) Débito condicional (atômico por linha; evita estoque negativo) + soma no contador de
  -- baixa pendente pro UpSeller
  UPDATE public.skus AS s
  SET estoque_atual = s.estoque_atual - p_quantidade::numeric,
      upseller_baixa_pendente = s.upseller_baixa_pendente + p_quantidade
  WHERE s.id = p_sku_id
    AND s.estoque_atual >= p_quantidade::numeric;

  GET DIAGNOSTICS v_rowcount = ROW_COUNT;

  IF v_rowcount = 1 THEN
    RETURN QUERY
    SELECT
      true,
      NULL::text,
      NULL::text,
      s.id,
      s.sku::text,
      (s.estoque_atual)::integer
    FROM public.skus AS s
    WHERE s.id = p_sku_id;
    RETURN;
  END IF;

  -- 3) Nenhuma linha atualizada: SKU inexistente vs estoque insuficiente
  IF EXISTS (SELECT 1 FROM public.skus AS s WHERE s.id = p_sku_id) THEN
    RETURN QUERY SELECT
      false,
      'ESTOQUE_INSUFICIENTE'::text,
      'Estoque insuficiente para debitar a quantidade solicitada.'::text,
      NULL::uuid,
      NULL::text,
      NULL::integer;
  ELSE
    RETURN QUERY SELECT
      false,
      'SKU_NOT_FOUND'::text,
      'SKU não encontrado.'::text,
      NULL::uuid,
      NULL::text,
      NULL::integer;
  END IF;
END;
$function$;

-- 2) rpc_reverter_estoque_sku desfaz os dois juntos (cancelamento de pedido). GREATEST(0, ...)
-- evita contador negativo se a baixa já tiver sido confirmada/exportada antes da reversão.
CREATE OR REPLACE FUNCTION public.rpc_reverter_estoque_sku(p_sku_id uuid, p_quantidade integer)
 RETURNS TABLE(ok boolean, error_code text, error_message text, sku_id uuid, sku text, estoque_depois integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_rowcount integer;
BEGIN
  -- 1) Validação de entrada
  IF p_quantidade IS NULL OR p_quantidade <= 0 THEN
    RETURN QUERY SELECT
      false,
      'INVALID_QUANTITY'::text,
      'Quantidade deve ser um inteiro maior que zero.'::text,
      NULL::uuid,
      NULL::text,
      NULL::integer;
    RETURN;
  END IF;

  -- 2) Reversão por incremento + desconto no contador de baixa pendente
  UPDATE public.skus AS s
  SET estoque_atual = s.estoque_atual + p_quantidade::numeric,
      upseller_baixa_pendente = GREATEST(0, s.upseller_baixa_pendente - p_quantidade)
  WHERE s.id = p_sku_id;

  GET DIAGNOSTICS v_rowcount = ROW_COUNT;

  -- 3) SKU inexistente
  IF v_rowcount = 0 THEN
    RETURN QUERY SELECT
      false,
      'SKU_NOT_FOUND'::text,
      'SKU não encontrado.'::text,
      NULL::uuid,
      NULL::text,
      NULL::integer;
    RETURN;
  END IF;

  -- 4) Sucesso
  RETURN QUERY
  SELECT
    true,
    NULL::text,
    NULL::text,
    s.id,
    s.sku::text,
    (s.estoque_atual)::integer
  FROM public.skus AS s
  WHERE s.id = p_sku_id;
END;
$function$;

-- 3) Lista o que está pendente de repassar pro UpSeller (alimenta a tela + o export).
CREATE OR REPLACE FUNCTION public.fn_fornecedor_upseller_baixas_pendentes_lista(
  p_org_id uuid,
  p_fornecedor_id uuid
)
RETURNS TABLE(sku_id uuid, sku text, quantidade_pendente integer)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT s.id, s.sku::text, s.upseller_baixa_pendente
  FROM public.skus s
  WHERE s.org_id = p_org_id
    AND s.fornecedor_id = p_fornecedor_id
    AND s.upseller_baixa_pendente > 0
  ORDER BY s.sku;
$function$;

REVOKE ALL ON FUNCTION public.fn_fornecedor_upseller_baixas_pendentes_lista(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_fornecedor_upseller_baixas_pendentes_lista(uuid, uuid) TO service_role;

-- 4) Confirma que o fornecedor já aplicou no UpSeller — desconta exatamente o que foi
-- exportado (não zera tudo: venda que entrou depois do export fica pendente pro próximo
-- round, evita perder baixa por causa da janela entre exportar e confirmar).
CREATE OR REPLACE FUNCTION public.fn_fornecedor_upseller_baixas_pendentes_confirmar(
  p_org_id uuid,
  p_fornecedor_id uuid,
  p_itens jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_count integer;
BEGIN
  WITH itens AS (
    SELECT (i->>'sku_id')::uuid AS sku_id, (i->>'quantidade')::integer AS quantidade
    FROM jsonb_array_elements(p_itens) AS i
  ),
  atualizados AS (
    UPDATE public.skus AS s
    SET upseller_baixa_pendente = GREATEST(0, s.upseller_baixa_pendente - itens.quantidade)
    FROM itens
    WHERE s.id = itens.sku_id
      AND s.org_id = p_org_id
      AND s.fornecedor_id = p_fornecedor_id
      AND itens.quantidade > 0
    RETURNING s.id
  )
  SELECT count(*) INTO v_count FROM atualizados;

  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_fornecedor_upseller_baixas_pendentes_confirmar(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_fornecedor_upseller_baixas_pendentes_confirmar(uuid, uuid, jsonb) TO service_role;
