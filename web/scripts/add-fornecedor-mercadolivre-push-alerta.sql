-- Fecha o gap de silêncio achado no incidente 2026-11-28 (fornecedor DJULIOS): o push de
-- estoque DropCore → anúncio ML do PRÓPRIO FORNECEDOR (pushEstoqueToFornecedorMercadoLivre,
-- diferente do push pro ML dos sellers, que já tem ml_sync_falhas/ml_sync_log) nunca
-- registrava nada em caso de falha — só console.error, que ninguém vê. Passou dias falhando
-- 100% (permissão do app Mercado Livre "Publicação e sincronização" virou só-Leitura) sem
-- ninguém saber, até o sync do UpSeller mascarar o sintoma.
--
-- Contador zera a cada rodada com pelo menos 1 sucesso; só soma quando a rodada inteira falha
-- (itens_atualizados = 0 e falhas > 0) — isso é o sinal de bloqueio sistêmico (conta/app),
-- diferente de falha pontual de 1 item (ex.: "not_modifiable", que convive com sucesso nos
-- outros itens da mesma rodada e não deve gerar alarme falso).

ALTER TABLE public.fornecedor_mercadolivre_integrations
  ADD COLUMN IF NOT EXISTS ml_push_falhas_consecutivas integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ml_push_ultimo_erro text,
  ADD COLUMN IF NOT EXISTS ml_push_ultimo_alerta_em timestamptz;

-- 1) Registra o resultado de uma rodada de push (sucesso zera, falha total soma). Devolve o
-- contador atualizado + quando foi o último alerta (pra quem chamou decidir, sem precisar de
-- uma 2ª consulta, se já passou do limite e da janela de dedup).
CREATE OR REPLACE FUNCTION public.fn_fornecedor_mercadolivre_push_falha_registrar(
  p_fornecedor_id uuid,
  p_org_id uuid,
  p_falhou boolean,
  p_erro text
)
RETURNS TABLE(falhas_consecutivas integer, ultimo_alerta_em timestamptz)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  UPDATE public.fornecedor_mercadolivre_integrations AS f
  SET ml_push_falhas_consecutivas = CASE WHEN p_falhou THEN f.ml_push_falhas_consecutivas + 1 ELSE 0 END,
      ml_push_ultimo_erro = CASE WHEN p_falhou THEN p_erro ELSE NULL END
  WHERE f.fornecedor_id = p_fornecedor_id
    AND f.org_id = p_org_id
  RETURNING f.ml_push_falhas_consecutivas, f.ml_push_ultimo_alerta_em;
$function$;

REVOKE ALL ON FUNCTION public.fn_fornecedor_mercadolivre_push_falha_registrar(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_fornecedor_mercadolivre_push_falha_registrar(uuid, uuid, boolean, text) TO service_role;

-- 2) Marca que o alerta já foi mandado agora — dedup por janela de tempo fica no código
-- chamador (mesmo padrão de mlSyncAlertaAdmin.ts), aqui só grava o carimbo.
CREATE OR REPLACE FUNCTION public.fn_fornecedor_mercadolivre_push_alerta_marcar(
  p_fornecedor_id uuid,
  p_org_id uuid
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  UPDATE public.fornecedor_mercadolivre_integrations AS f
  SET ml_push_ultimo_alerta_em = now()
  WHERE f.fornecedor_id = p_fornecedor_id
    AND f.org_id = p_org_id;
$function$;

REVOKE ALL ON FUNCTION public.fn_fornecedor_mercadolivre_push_alerta_marcar(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_fornecedor_mercadolivre_push_alerta_marcar(uuid, uuid) TO service_role;
