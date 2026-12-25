-- 2026-12-25 — Medidas CORPORAIS (de quem veste) na tabela de medidas, espelhando o
-- formato do guia de tamanhos do Mercado Livre (measure_type BODY_MEASURE).
--
-- O ML trabalha com 2 guias: medidas da PEÇA (CLOTHING_MEASURE, já coberto pela coluna
-- `medidas` — GARMENT_*_FROM, valor único por tamanho) e medidas CORPORAIS
-- (BODY_MEASURE — faixas de–até por tamanho: CHEST/WAIST/HIP_CIRCUMFERENCE_FROM/TO +
-- PERSON_HEIGHT_FROM/TO). Estrutura confirmada lendo guia corporal REAL em produção no
-- ML ("Vestidos Consenso Feminino", chart 20025581, 2026-12-25).
--
-- Formato da coluna (chaves de tamanho MAIÚSCULAS, igual `medidas`):
-- { "P": { "busto_de": 78, "busto_ate": 86, "cintura_de": 58, "cintura_ate": 66,
--          "quadril_de": 88, "quadril_ate": 96, "altura_de": 150, "altura_ate": 185 } }
--
-- Mapeamento pro ML na publicação:
--   busto_de/ate   → CHEST_CIRCUMFERENCE_FROM/TO
--   cintura_de/ate → WAIST_CIRCUMFERENCE_FROM/TO
--   quadril_de/ate → HIP_CIRCUMFERENCE_FROM/TO
--   altura_de/ate  → PERSON_HEIGHT_FROM/TO
--
-- Coluna jsonb na tabela existente (regra 6: dado derivado vira coluna/jsonb, não
-- tabela nova). RLS da tabela já cobre a coluna. Nada destrutivo.

alter table public.produto_tabela_medidas
  add column if not exists medidas_corporais jsonb;
