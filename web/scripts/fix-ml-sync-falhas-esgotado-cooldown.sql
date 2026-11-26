-- Achado 2026-11-26: "esgotado" nunca era um estado terminal de verdade. O índice único de
-- dedup (`ml_sync_falhas_pendente_uniq`) só cobre status='pendente' — assim que uma falha
-- esgota (100 tentativas), ela fica invisível pro `ON CONFLICT` de `fn_ml_sync_falha_registrar`,
-- e a PRÓXIMA tentativa (toda venda, toda reconciliação, o cron de 1min que redescobre
-- anúncios direto na API do ML) cria uma linha NOVA do zero em vez de atualizar a esgotada.
-- Isso reinicia o ciclo de 0→100 pra sempre, mesmo quando o erro é permanente (confirmado ao
-- vivo: MLB8008986354/seller Felipão está "closed"/"deleted" no Mercado Livre desde 18/11 —
-- não existe retry que resolva isso). Resultado real: 1130 tentativas acumuladas e 30+5
-- notificações repetidas pro admin/seller em 36h, avisando a mesma coisa sem solução.
--
-- Fix: "esgotado" passa a ser dedup target também (não só "pendente"). Falha esgotada
-- recente (< 7 dias) fica CONGELADA — não soma tentativa, não atualiza atualizado_em — pra
-- sair sozinha da janela de 48h que o alerta admin (`fn_ml_sync_falhas_resumo_admin`) olha,
-- em vez de ficar sendo re-contada pra sempre. Esgotado com mais de 7 dias reabre um ciclo
-- novo (na MESMA linha, não cria outra), caso o problema tenha se resolvido sozinho do lado
-- do ML nesse meio tempo.

begin;

-- 1) Dedup dos dados existentes — só 1 grupo violava (seller Felipão, DJU003031, 4 linhas
-- "esgotado" da mesma falha recriada repetidas vezes). Mantém a mais recente, apaga as outras.
delete from public.ml_sync_falhas f
using (
  select id,
    row_number() over (
      partition by seller_id, tipo, coalesce(sku, ''), coalesce(referencia_externa, '')
      order by atualizado_em desc
    ) as rn
  from public.ml_sync_falhas
  where status in ('pendente', 'esgotado')
) dup
where f.id = dup.id
  and dup.rn > 1;

-- 2) Índice único cobre pendente + esgotado agora (mesmo padrão já usado pelos índices de
-- leitura ml_sync_falhas_resolver_idx/ml_sync_falhas_org_status_seller_idx).
drop index if exists public.ml_sync_falhas_pendente_uniq;
create unique index ml_sync_falhas_ativo_uniq
  on public.ml_sync_falhas (seller_id, tipo, coalesce(sku, ''), coalesce(referencia_externa, ''))
  where status in ('pendente', 'esgotado');

-- 3) fn_ml_sync_falha_registrar ganha a lógica de cooldown.
create or replace function public.fn_ml_sync_falha_registrar(
  p_org_id uuid,
  p_seller_id uuid,
  p_fornecedor_id uuid,
  p_tipo text,
  p_sku text,
  p_ml_item_id text,
  p_referencia_externa text,
  p_erro text,
  p_max_tentativas integer default 100
) returns uuid
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_id uuid;
  v_cooldown constant interval := interval '7 days';
begin
  insert into public.ml_sync_falhas (
    org_id, seller_id, fornecedor_id, tipo, sku, ml_item_id, referencia_externa, erro, max_tentativas
  )
  values (
    p_org_id, p_seller_id, p_fornecedor_id, p_tipo, p_sku, p_ml_item_id, p_referencia_externa, p_erro, p_max_tentativas
  )
  on conflict (seller_id, tipo, coalesce(sku, ''), coalesce(referencia_externa, ''))
  where status in ('pendente', 'esgotado')
  do update set
    -- Esgotado recente: congela tentativas/erro/atualizado_em (não soma, não reabre) — deixa
    -- sair da janela de 48h do alerta sozinho em vez de ficar "sempre recente".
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
$function$;

commit;
