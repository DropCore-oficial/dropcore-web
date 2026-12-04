-- Cron de retry da etiqueta pra "Meus Pedidos" (fornecedor_pedidos_ml) — achado 2026-12-04
-- (Sr Stark): sem isso, pedido travado em buffer do ML só é rechecado quando o fornecedor
-- abre a tela e clica "Atualizar" — confirmado ao vivo um pedido real 6 dias parado sem
-- nenhuma tentativa nova. Mesmo teto de 1920 (~20 dias, 15 em 15min) já usado no retry de
-- `pedidos` (lib/etiquetaMlRetry.ts) — mesmo buffer do Mercado Envios por trás dos dois,
-- não tem motivo pra ser diferente.

alter table public.fornecedor_pedidos_ml
  add column if not exists etiqueta_tentativas integer not null default 0;

-- Incrementa a cada falha — usado pelo cron pra saber quando parar de tentar sozinho.
create or replace function public.fn_fornecedor_pedido_ml_etiqueta_erro_set(
  p_fornecedor_id uuid,
  p_marketplace_numero text,
  p_erro text
)
returns table(ok boolean)
language sql
security definer
set search_path to 'public'
as $function$
  update public.fornecedor_pedidos_ml
  set etiqueta_erro = p_erro, etiqueta_buscada_em = now(), etiqueta_tentativas = etiqueta_tentativas + 1
  where fornecedor_id = p_fornecedor_id and marketplace_numero = p_marketplace_numero
  returning true;
$function$;

revoke all on function public.fn_fornecedor_pedido_ml_etiqueta_erro_set(uuid, text, text) from public, anon, authenticated;
grant execute on function public.fn_fornecedor_pedido_ml_etiqueta_erro_set(uuid, text, text) to service_role;

-- Candidatos a retry, cross-org (chamada só pelo cron via service_role, sem auth.uid() —
-- mesmo padrão de "tabela nova" da regra 9, quem confere dono é a própria rota de cron com
-- CRON_SECRET). idx_fornecedor_pedidos_ml_status_envio já existe e cobre o filtro
-- (confirmado com EXPLAIN — Bitmap Index Scan, não Seq Scan).
create or replace function public.fn_fornecedor_pedido_ml_retry_candidatos(
  p_limit integer default 100
)
returns table(
  id uuid,
  org_id uuid,
  fornecedor_id uuid,
  fornecedor_nome text,
  marketplace_numero text,
  criado_em_ml timestamptz,
  etiqueta_tentativas integer
)
language sql
security definer
set search_path to 'public'
as $function$
  select p.id, p.org_id, p.fornecedor_id, f.nome as fornecedor_nome, p.marketplace_numero,
    p.criado_em_ml, p.etiqueta_tentativas
  from public.fornecedor_pedidos_ml p
  join public.fornecedores f on f.id = p.fornecedor_id
  where p.status_ml <> 'cancelled'
    and (p.status_envio_ml is null or p.status_envio_ml in ('pending', 'handling', 'ready_to_ship'))
    and p.etiqueta_pdf_base64 is null
    and p.etiqueta_tentativas < 1920
  order by p.criado_em_ml asc
  limit p_limit;
$function$;

revoke all on function public.fn_fornecedor_pedido_ml_retry_candidatos(integer) from public, anon, authenticated;
grant execute on function public.fn_fornecedor_pedido_ml_retry_candidatos(integer) to service_role;
