-- CRÍTICO (auditoria de segurança 2026-12-01): RLS controla LINHA, não COLUNA. As policies
-- de `pedidos`/`financial_ledger` liberam a linha pro fornecedor vinculado
-- (fn_user_can_access_fornecedor/_ledger), mas até aqui as colunas `valor_dropcore`/
-- `valor_total`/`valor_fulfillment_dropcore` (comissão da DropCore) vinham com GRANT de
-- tabela inteira pra `authenticated`/`anon` — ou seja, um fornecedor usando o próprio token
-- direto no Supabase (fora do app) conseguia `select valor_dropcore from pedidos where
-- fornecedor_id = ...` e calcular a comissão retida, violando a regra inegociável 2
-- (fornecedor nunca vê valor_dropcore/valor_total).
--
-- Postgres não permite "excluir 1 coluna" de um GRANT de tabela inteira via REVOKE de
-- coluna — o grant amplo sempre prevalece enquanto existir. A única forma correta é
-- REVOKE ALL na tabela e GRANT explícito só nas colunas seguras (sem nenhum GRANT de
-- tabela inteira pra SELECT/INSERT/UPDATE no meio do caminho). `service_role` (usado por
-- todo `supabaseAdmin` no backend) não é afetado — continua com acesso total, porque os
-- REVOKE abaixo miram só `authenticated`/`anon`.
--
-- Execute no SQL Editor do Supabase (ou via MCP). Idempotente — pode rodar de novo sem
-- problema (REVOKE ALL + GRANT explícito sempre chega no mesmo estado final).

revoke all on public.pedidos from authenticated, anon;
grant select (
  id, org_id, seller_id, fornecedor_id, valor_fornecedor, status, ledger_id, criado_em,
  atualizado_em, sku_id, nome_produto, preco_venda, referencia_externa, etiqueta_pdf_url,
  etiqueta_pdf_base64, tracking_codigo, metodo_envio, marketplace_numero, comprador_nome,
  comprador_cidade, comprador_uf, comprador_fone, motivo_bloqueio, motivo_bloqueio_responsavel,
  etiqueta_tentativas, etiqueta_ultima_tentativa_em, etiqueta_alerta_enviado_em, canal_venda,
  etiqueta_impressa_em, marketplace_pack_id, sla_prazo_despacho, sla_atraso_notificado_em,
  e_teste, cancelado_motivo, etiqueta_liberada_em, etiqueta_ml_ultimo_erro,
  pedido_origem_troca_id, pedido_reposicao_id
), insert (
  id, org_id, seller_id, fornecedor_id, valor_fornecedor, status, ledger_id, criado_em,
  atualizado_em, sku_id, nome_produto, preco_venda, referencia_externa, etiqueta_pdf_url,
  etiqueta_pdf_base64, tracking_codigo, metodo_envio, marketplace_numero, comprador_nome,
  comprador_cidade, comprador_uf, comprador_fone, motivo_bloqueio, motivo_bloqueio_responsavel,
  etiqueta_tentativas, etiqueta_ultima_tentativa_em, etiqueta_alerta_enviado_em, canal_venda,
  etiqueta_impressa_em, marketplace_pack_id, sla_prazo_despacho, sla_atraso_notificado_em,
  e_teste, cancelado_motivo, etiqueta_liberada_em, etiqueta_ml_ultimo_erro,
  pedido_origem_troca_id, pedido_reposicao_id
), update (
  id, org_id, seller_id, fornecedor_id, valor_fornecedor, status, ledger_id, criado_em,
  atualizado_em, sku_id, nome_produto, preco_venda, referencia_externa, etiqueta_pdf_url,
  etiqueta_pdf_base64, tracking_codigo, metodo_envio, marketplace_numero, comprador_nome,
  comprador_cidade, comprador_uf, comprador_fone, motivo_bloqueio, motivo_bloqueio_responsavel,
  etiqueta_tentativas, etiqueta_ultima_tentativa_em, etiqueta_alerta_enviado_em, canal_venda,
  etiqueta_impressa_em, marketplace_pack_id, sla_prazo_despacho, sla_atraso_notificado_em,
  e_teste, cancelado_motivo, etiqueta_liberada_em, etiqueta_ml_ultimo_erro,
  pedido_origem_troca_id, pedido_reposicao_id
) on public.pedidos to authenticated, anon;
grant delete on public.pedidos to authenticated, anon;

revoke all on public.financial_ledger from authenticated, anon;
grant select (
  id, org_id, seller_id, fornecedor_id, pedido_id, tipo, valor_fornecedor, status, data_evento,
  ciclo_repasse, referencia, criado_em, atualizado_em, em_devolucao_status_anterior,
  em_devolucao_desde, fornecedor_confirmou_recebimento_em, fornecedor_contestou_em,
  fornecedor_contestacao_texto, fornecedor_contestacao_evidencias_paths,
  em_devolucao_entrega_confirmada_ml_em
), insert (
  id, org_id, seller_id, fornecedor_id, pedido_id, tipo, valor_fornecedor, status, data_evento,
  ciclo_repasse, referencia, criado_em, atualizado_em, em_devolucao_status_anterior,
  em_devolucao_desde, fornecedor_confirmou_recebimento_em, fornecedor_contestou_em,
  fornecedor_contestacao_texto, fornecedor_contestacao_evidencias_paths,
  em_devolucao_entrega_confirmada_ml_em
), update (
  id, org_id, seller_id, fornecedor_id, pedido_id, tipo, valor_fornecedor, status, data_evento,
  ciclo_repasse, referencia, criado_em, atualizado_em, em_devolucao_status_anterior,
  em_devolucao_desde, fornecedor_confirmou_recebimento_em, fornecedor_contestou_em,
  fornecedor_contestacao_texto, fornecedor_contestacao_evidencias_paths,
  em_devolucao_entrega_confirmada_ml_em
) on public.financial_ledger to authenticated, anon;
grant delete on public.financial_ledger to authenticated, anon;

-- Tabela legada sem uso (0 linhas, 0 referência no código — substituída por
-- financial_repasse_fornecedor) com policy fraca (qualquer membro ativo da org lia repasse
-- de todos os fornecedores, não só o seu).
drop table if exists public.repasses_fornecedor;

-- 4 contas com role_base='admin' e fornecedor_id/seller_id null (admin irrestrito da org
-- inteira) sem nenhum rastro em admin_audit_log — inseridas direto no banco, fora da
-- aplicação. Confirmado com o dono da org que não são contas autorizadas.
delete from public.org_members where id in (
  '5da94cd0-98ca-4667-9cba-a0272835a19b',
  '5c44b231-39de-4dd8-902f-22c8204fee1a',
  '7410c9c1-ed8f-4ab9-9378-e0269f4fcac1',
  '75b902d7-193c-431b-b71a-4017fb89e8c5'
);
