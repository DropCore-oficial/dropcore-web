-- Fase 6 do TikTok Shop (2026-12-16): o log/retry de falha de sync (ml_sync_falhas)
-- passa a ser multi-canal — falha de push de estoque e de ingestão de pedido do TikTok
-- entra no MESMO trilho de registro/retry/alerta do ML, separada por `canal`.
--
-- Por que o canal entra nos índices e no resolver: sem ele, uma falha do TikTok no SKU X
-- "reincidiria" na linha pendente do ML do mesmo SKU (ON CONFLICT), e um push bem-
-- sucedido num canal resolveria a falha ainda viva do outro.
--
-- IMPORTANTE: as definições abaixo foram copiadas DA PRODUÇÃO em 2026-12-16 (não do
-- script original create-ml-sync-falhas-log-retry.sql) — preservam o cooldown de 7 dias
-- do esgotado e o backoff progressivo do listar, adicionando SÓ o canal. Parâmetros
-- novos têm DEFAULT 'mercado_livre': código deployado antigo continua funcionando.

ALTER TABLE public.ml_sync_falhas
  ADD COLUMN canal text NOT NULL DEFAULT 'mercado_livre';

-- Índice único do ON CONFLICT (nome real em produção: ml_sync_falhas_ativo_uniq).
DROP INDEX public.ml_sync_falhas_ativo_uniq;
CREATE UNIQUE INDEX ml_sync_falhas_ativo_uniq
  ON public.ml_sync_falhas (canal, seller_id, tipo, COALESCE(sku, ''), COALESCE(referencia_externa, ''))
  WHERE status IN ('pendente', 'esgotado');

-- Índice de apoio do resolver também ganha o canal.
DROP INDEX public.ml_sync_falhas_resolver_idx;
CREATE INDEX ml_sync_falhas_resolver_idx
  ON public.ml_sync_falhas (canal, seller_id, tipo, COALESCE(sku, ''), COALESCE(referencia_externa, ''))
  WHERE status IN ('pendente', 'esgotado');

DROP FUNCTION public.fn_ml_sync_falha_registrar(uuid, uuid, uuid, text, text, text, text, text, int);

CREATE FUNCTION public.fn_ml_sync_falha_registrar(
  p_org_id uuid,
  p_seller_id uuid,
  p_fornecedor_id uuid,
  p_tipo text,
  p_sku text,
  p_ml_item_id text,
  p_referencia_externa text,
  p_erro text,
  p_max_tentativas int DEFAULT 100,
  p_canal text DEFAULT 'mercado_livre'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
declare
  v_id uuid;
  v_cooldown constant interval := interval '7 days';
begin
  insert into public.ml_sync_falhas (
    org_id, seller_id, fornecedor_id, tipo, sku, ml_item_id, referencia_externa, erro, max_tentativas, canal
  )
  values (
    p_org_id, p_seller_id, p_fornecedor_id, p_tipo, p_sku, p_ml_item_id, p_referencia_externa, p_erro, p_max_tentativas, p_canal
  )
  on conflict (canal, seller_id, tipo, coalesce(sku, ''), coalesce(referencia_externa, ''))
  where status in ('pendente', 'esgotado')
  do update set
    tentativas = case
      when public.ml_sync_falhas.status = 'esgotado' and public.ml_sync_falhas.atualizado_em > now() - v_cooldown
        then public.ml_sync_falhas.tentativas
      when public.ml_sync_falhas.status = 'esgotado'
        then 1
      else public.ml_sync_falhas.tentativas + 1
    end,
    erro = case
      when public.ml_sync_falhas.status = 'esgotado' and public.ml_sync_falhas.atualizado_em > now() - v_cooldown
        then public.ml_sync_falhas.erro
      else excluded.erro
    end,
    ml_item_id = case
      when public.ml_sync_falhas.status = 'esgotado' and public.ml_sync_falhas.atualizado_em > now() - v_cooldown
        then public.ml_sync_falhas.ml_item_id
      else coalesce(excluded.ml_item_id, public.ml_sync_falhas.ml_item_id)
    end,
    atualizado_em = case
      when public.ml_sync_falhas.status = 'esgotado' and public.ml_sync_falhas.atualizado_em > now() - v_cooldown
        then public.ml_sync_falhas.atualizado_em
      else now()
    end,
    status = case
      when public.ml_sync_falhas.status = 'esgotado' and public.ml_sync_falhas.atualizado_em > now() - v_cooldown
        then 'esgotado'
      when public.ml_sync_falhas.status = 'esgotado'
        then 'pendente'
      when public.ml_sync_falhas.tentativas + 1 >= public.ml_sync_falhas.max_tentativas
        then 'esgotado'
      else public.ml_sync_falhas.status
    end
  returning id into v_id;

  return v_id;
end;
$$;

DROP FUNCTION public.fn_ml_sync_falha_listar_pendentes(int);

CREATE FUNCTION public.fn_ml_sync_falha_listar_pendentes(p_limit int DEFAULT 50)
RETURNS TABLE (
  id uuid,
  org_id uuid,
  seller_id uuid,
  fornecedor_id uuid,
  tipo text,
  sku text,
  ml_item_id text,
  referencia_externa text,
  tentativas int,
  max_tentativas int,
  canal text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT id, org_id, seller_id, fornecedor_id, tipo, sku, ml_item_id, referencia_externa, tentativas, max_tentativas, canal
  FROM public.ml_sync_falhas
  WHERE status = 'pendente'
    AND tentativas < max_tentativas
    AND atualizado_em <= now() - (
      CASE
        WHEN tentativas <= 3 THEN interval '1 minute'
        WHEN tentativas <= 6 THEN interval '5 minutes'
        WHEN tentativas <= 10 THEN interval '15 minutes'
        WHEN tentativas <= 20 THEN interval '1 hour'
        ELSE interval '4 hours'
      END
    )
  ORDER BY criado_em ASC
  LIMIT p_limit;
$$;

DROP FUNCTION public.fn_ml_sync_falha_resolver(uuid, text, text, text);

CREATE FUNCTION public.fn_ml_sync_falha_resolver(
  p_seller_id uuid,
  p_tipo text,
  p_sku text,
  p_referencia_externa text,
  p_canal text DEFAULT 'mercado_livre'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.ml_sync_falhas
  SET status = 'resolvido', resolvido_em = now(), atualizado_em = now()
  WHERE seller_id = p_seller_id
    AND tipo = p_tipo
    AND canal = p_canal
    AND COALESCE(sku, '') = COALESCE(p_sku, '')
    AND COALESCE(referencia_externa, '') = COALESCE(p_referencia_externa, '')
    AND status IN ('pendente', 'esgotado');
END;
$$;

REVOKE ALL ON FUNCTION public.fn_ml_sync_falha_registrar(uuid, uuid, uuid, text, text, text, text, text, int, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_ml_sync_falha_listar_pendentes(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_ml_sync_falha_resolver(uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_ml_sync_falha_registrar(uuid, uuid, uuid, text, text, text, text, text, int, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ml_sync_falha_listar_pendentes(int) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ml_sync_falha_resolver(uuid, text, text, text, text) TO service_role;
