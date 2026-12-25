-- 2026-12-25 — Equivalência de tamanhos pro filtro do ML (coluna "Equivalências" da
-- guia de tamanhos), definida pelo fornecedor por tamanho (decisão do Sr Stark:
-- opção B — campo configurável em vez de automático).
--
-- Contexto: a guia do ML exige FILTRABLE_SIZE por linha e a lista de valores aceitos
-- só tem letras (P, M, G...) — tamanho "ÚNICO" não existe lá e caía num "M" fixo
-- (decisão provisória de 2026-11-25). A guia manual real da Consenso usava
-- "PP,P,M,G,GG" (multivalor). Agora o fornecedor digita a equivalência no cadastro
-- (ex.: "P-GG") e a publicação manda a lista no FILTRABLE_SIZE.
--
-- Formato: { "ÚNICO": "P-GG" } — chave = tamanho MAIÚSCULO, valor = texto cru digitado
-- (expansão "P-GG" → [P,M,G,GG] feita em lib/equivalenciaTamanhoMl.ts na publicação).

alter table public.produto_tabela_medidas
  add column if not exists equivalencias jsonb;
