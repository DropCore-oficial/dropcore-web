-- Data-fix APLICADO em produção 2026-12-27 (aprovado pelo Sr Stark na hora) — registro,
-- não re-rodar. Irmão invertido do caso Djulios de 2026-11-24 (fix-peso-embalagem-djulios):
-- lá o peso veio pequeno demais (0,0002 kg); aqui a CONSENSO cadastrou GRAMAS na coluna de
-- quilos (vestido "250", kits "500"). O ML engoliu o peso absurdo sem reclamar (anúncios
-- publicados com 250–500 kg); o TikTok recusou na criação (limite 30 kg) e entregou o bug
-- na 1ª publicação real do 1-clique (27/12). Guard de cadastro PESO_KG_MAX_PLAUSIVEL=30
-- (skuPesoPlausivel.ts) entrou no mesmo dia pros dois sentidos não voltarem.
--
-- 24 linhas afetadas: CON001000-005 (250→0.25), CONKIT001000-005 e CONKIT002000-011
-- (500→0.5).
--
-- PENDENTE após este fix: reenviar peso correto pros anúncios do ML JÁ publicados com o
-- dado antigo (Coimbra, Smooth, Noblesse — ~20 itens), mesmo procedimento do caso Djulios.

update public.skus set peso_kg = peso_kg / 1000.0
where fornecedor_id = (select id from public.fornecedores where nome = 'CONSENSO')
  and peso_kg > 30;
