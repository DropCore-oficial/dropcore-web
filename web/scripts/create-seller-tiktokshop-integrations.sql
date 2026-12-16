-- Conexão TikTok Shop do seller (Fase 1 do espelho do ML, 2026-12-16) — guarda os tokens
-- OAuth do app "DropCore" do Partner Center (app_key 6m8h8tpfidnk1) por seller, mesmo
-- cofre do ML: token cifrado com SELLER_ERP_CREDENTIALS_KEY (web/lib/sellerErpSecretBox.ts).
-- Diferente do trilho ML (pré-regra-9, .from() direto), aqui TODA leitura/escrita passa
-- por RPC SECURITY DEFINER service_role-only (regra inegociável 9) — chamadas via
-- supabaseAdmin.rpc(...) em web/lib/tiktokShopApiClient.ts e nas rotas de connect/oauth.
--
-- Particularidades do TikTok Shop vs ML:
--   - access_token dura ~7 dias e refresh_token ~30 dias (ambos com expiração em epoch
--     segundos na resposta) — guardamos as DUAS expirações; refresh vencido = seller
--     precisa reautorizar (no ML o refresh não expira).
--   - toda chamada de API de loja exige shop_cipher (vem de GET /authorization/202309/shops
--     após autorizar) — cacheado aqui pra não rebuscar a cada chamada.
--   - webhook identifica a loja por shop_id → índice único em tts_shop_id.

create table public.seller_tiktokshop_integrations (
  id uuid primary key default gen_random_uuid(),
  seller_id uuid not null unique references public.sellers(id) on delete cascade,
  org_id uuid not null,
  tts_open_id text,
  tts_seller_name text,
  tts_shop_id text,
  tts_shop_cipher text,
  tts_shop_region text,
  tts_access_token text,
  tts_refresh_token text,
  tts_access_token_expires_at timestamptz,
  tts_refresh_token_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.seller_tiktokshop_integrations enable row level security;
-- Sem policy: deny-all pra anon/authenticated. Acesso só via RPCs abaixo (service_role).

revoke all on public.seller_tiktokshop_integrations from public, anon, authenticated;

-- Webhook/ingest resolve o seller pela loja — único porque 1 loja TikTok = 1 seller.
create unique index seller_tiktokshop_integrations_shop_id_key
  on public.seller_tiktokshop_integrations (tts_shop_id)
  where tts_shop_id is not null;

-- ============================================================================
-- RPCs (regra 9): service_role only — a rota Next.js valida o dono ANTES de chamar,
-- por isso não conferem auth.uid() por dentro. NUNCA grant a authenticated.
-- ============================================================================

-- Leitura completa (tokens cifrados inclusos) — só pro servidor renovar/usar token.
create or replace function public.fn_seller_tiktokshop_integracao_get(p_seller_id uuid)
returns table (
  seller_id uuid,
  org_id uuid,
  tts_open_id text,
  tts_seller_name text,
  tts_shop_id text,
  tts_shop_cipher text,
  tts_shop_region text,
  tts_access_token text,
  tts_refresh_token text,
  tts_access_token_expires_at timestamptz,
  tts_refresh_token_expires_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  select i.seller_id, i.org_id, i.tts_open_id, i.tts_seller_name, i.tts_shop_id,
         i.tts_shop_cipher, i.tts_shop_region, i.tts_access_token, i.tts_refresh_token,
         i.tts_access_token_expires_at, i.tts_refresh_token_expires_at
  from public.seller_tiktokshop_integrations i
  where i.seller_id = p_seller_id
  limit 1;
$$;

-- Seller pelo shop_id — caminho do webhook (ordem nova chega com shop_id, não seller_id).
create or replace function public.fn_seller_tiktokshop_integracao_por_shop_id(p_shop_id text)
returns table (
  seller_id uuid,
  org_id uuid,
  tts_shop_cipher text
)
language sql
security definer
set search_path = public
as $$
  select i.seller_id, i.org_id, i.tts_shop_cipher
  from public.seller_tiktokshop_integrations i
  where i.tts_shop_id = p_shop_id
  limit 1;
$$;

-- Cria/atualiza a conexão inteira — chamada pelo callback OAuth depois de trocar o
-- auth_code e buscar a loja autorizada.
create or replace function public.fn_seller_tiktokshop_integracao_upsert(
  p_seller_id uuid,
  p_org_id uuid,
  p_open_id text,
  p_seller_name text,
  p_shop_id text,
  p_shop_cipher text,
  p_shop_region text,
  p_access_token text,
  p_refresh_token text,
  p_access_expires_at timestamptz,
  p_refresh_expires_at timestamptz
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.seller_tiktokshop_integrations (
    seller_id, org_id, tts_open_id, tts_seller_name, tts_shop_id, tts_shop_cipher,
    tts_shop_region, tts_access_token, tts_refresh_token,
    tts_access_token_expires_at, tts_refresh_token_expires_at
  ) values (
    p_seller_id, p_org_id, p_open_id, p_seller_name, p_shop_id, p_shop_cipher,
    p_shop_region, p_access_token, p_refresh_token, p_access_expires_at, p_refresh_expires_at
  )
  on conflict (seller_id) do update set
    org_id = excluded.org_id,
    tts_open_id = excluded.tts_open_id,
    tts_seller_name = excluded.tts_seller_name,
    tts_shop_id = excluded.tts_shop_id,
    tts_shop_cipher = excluded.tts_shop_cipher,
    tts_shop_region = excluded.tts_shop_region,
    tts_access_token = excluded.tts_access_token,
    tts_refresh_token = excluded.tts_refresh_token,
    tts_access_token_expires_at = excluded.tts_access_token_expires_at,
    tts_refresh_token_expires_at = excluded.tts_refresh_token_expires_at,
    updated_at = now();
$$;

-- Só os tokens — usada pelo refresh automático (getValidTiktokShopAccessToken).
create or replace function public.fn_seller_tiktokshop_integracao_tokens_update(
  p_seller_id uuid,
  p_access_token text,
  p_refresh_token text,
  p_access_expires_at timestamptz,
  p_refresh_expires_at timestamptz
)
returns void
language sql
security definer
set search_path = public
as $$
  update public.seller_tiktokshop_integrations set
    tts_access_token = p_access_token,
    tts_refresh_token = coalesce(p_refresh_token, tts_refresh_token),
    tts_access_token_expires_at = p_access_expires_at,
    tts_refresh_token_expires_at = coalesce(p_refresh_expires_at, tts_refresh_token_expires_at),
    updated_at = now()
  where seller_id = p_seller_id;
$$;

-- Desconectar (botão na tela de integrações).
create or replace function public.fn_seller_tiktokshop_integracao_delete(p_seller_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.seller_tiktokshop_integrations where seller_id = p_seller_id;
$$;

-- Status pra tela (SEM tokens) — card do TikTok Shop em integracoes-marketplace.
create or replace function public.fn_seller_tiktokshop_integracao_status(p_seller_id uuid)
returns table (
  conectado boolean,
  tts_seller_name text,
  tts_shop_id text,
  tts_shop_region text,
  access_token_expira_em timestamptz,
  refresh_token_expira_em timestamptz
)
language sql
security definer
set search_path = public
as $$
  select
    (i.tts_access_token is not null) as conectado,
    i.tts_seller_name,
    i.tts_shop_id,
    i.tts_shop_region,
    i.tts_access_token_expires_at,
    i.tts_refresh_token_expires_at
  from public.seller_tiktokshop_integrations i
  where i.seller_id = p_seller_id
  limit 1;
$$;

revoke all on function public.fn_seller_tiktokshop_integracao_get(uuid) from public, anon, authenticated;
revoke all on function public.fn_seller_tiktokshop_integracao_por_shop_id(text) from public, anon, authenticated;
revoke all on function public.fn_seller_tiktokshop_integracao_upsert(uuid, uuid, text, text, text, text, text, text, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.fn_seller_tiktokshop_integracao_tokens_update(uuid, text, text, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.fn_seller_tiktokshop_integracao_delete(uuid) from public, anon, authenticated;
revoke all on function public.fn_seller_tiktokshop_integracao_status(uuid) from public, anon, authenticated;

grant execute on function public.fn_seller_tiktokshop_integracao_get(uuid) to service_role;
grant execute on function public.fn_seller_tiktokshop_integracao_por_shop_id(text) to service_role;
grant execute on function public.fn_seller_tiktokshop_integracao_upsert(uuid, uuid, text, text, text, text, text, text, text, timestamptz, timestamptz) to service_role;
grant execute on function public.fn_seller_tiktokshop_integracao_tokens_update(uuid, text, text, timestamptz, timestamptz) to service_role;
grant execute on function public.fn_seller_tiktokshop_integracao_delete(uuid) to service_role;
grant execute on function public.fn_seller_tiktokshop_integracao_status(uuid) to service_role;
