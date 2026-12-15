-- add-erro-fn-whatsapp-mensagem-atualizar-status.sql (2026-12-15)
--
-- Incidente real 14-15/12: o canal WhatsApp inteiro ficou 2 dias fora (cartão recusou
-- R$ 7,02 na Meta -> conta restrita -> TODA entrega "failed") e ninguém soube o motivo
-- porque o webhook gravava só o status e DESCARTAVA o array `errors` que a Meta manda
-- junto (código + título, ex. "131042 - Business eligibility payment issue"). O motivo
-- só foi achado navegando o Business Manager na mão. Nunca mais: a RPC ganha p_erro
-- (default null — chamadas antigas seguem válidas) e o webhook passa a preencher.
-- DROP + CREATE porque muda a assinatura (senão viraria overload ambígua).

DROP FUNCTION IF EXISTS public.fn_whatsapp_mensagem_atualizar_status(text, text);

CREATE OR REPLACE FUNCTION public.fn_whatsapp_mensagem_atualizar_status(
  p_wa_message_id text,
  p_status text,
  p_erro text DEFAULT NULL
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  update public.whatsapp_mensagens
  set status = p_status,
      -- erro só é sobrescrito quando o webhook realmente mandou um (um "delivered"
      -- posterior não apaga o histórico da falha anterior).
      erro = coalesce(p_erro, erro),
      atualizado_em = now()
  where wa_message_id = p_wa_message_id;
$function$;

REVOKE ALL ON FUNCTION public.fn_whatsapp_mensagem_atualizar_status(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_whatsapp_mensagem_atualizar_status(text, text, text) TO service_role;
