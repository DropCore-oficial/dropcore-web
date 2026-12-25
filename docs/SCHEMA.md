# SCHEMA.md — fonte de verdade do schema técnico

> Este arquivo documenta tabelas/policies/funções à medida que são criadas ou alteradas.
> Não é um dump completo do schema — para o restante, ver `web/scripts/*.sql`.
> Última atualização: correção de segurança de 2026-07-08 (ver
> `web/scripts/fix-security-*.sql`).

## ⚠️ `revoke ... from public` NÃO revoga de `anon`/`authenticated` — achado 2026-09-30

O Supabase concede `EXECUTE` em função nova pra `anon`/`authenticated`/`service_role`
**direto** via ACL padrão do schema `public` (`pg_default_acl`), não por herança de
`public` (o role genérico do Postgres). Rodar só `revoke all on function X from public;`
deixa a função **continuar executável por qualquer usuário anônimo via REST**
(`/rest/v1/rpc/...`), mesmo com o `grant ... to authenticated` mais embaixo parecendo
"restringir". Confirmado com `has_function_privilege('anon', oid, 'EXECUTE')` — `fn_seller_ai_runs_list`
(já em produção) tem esse mesmo padrão (inofensivo ali porque a função checa
`auth.uid()` por dentro e nega sem sessão), mas uma função de **escrita** sem checagem
própria (ex: `fn_seller_ai_chat_gravar_mensagem`) ficaria aberta de verdade pra qualquer
um mandar `POST` sem login.

**Regra daqui pra frente:** toda função nova que não deva ser pública precisa de
`revoke all on function ... from public, anon;` no mínimo — e se for só pro backend
(service role), `revoke ... from public, anon, authenticated;` também, concedendo só a
`service_role`. Nunca confiar que "não dei grant pra anon" seja suficiente — sempre revogar
explícito.

## Bling removido por completo, Olist com sync automático pausado — 2026-11-15

Causa raiz do alerta de Disk IO Budget do Supabase: `dropcore-olist-sync` e
`dropcore-fornecedor-olist-sync-estoque` rodavam **a cada minuto**, 24/7, desde
sempre — mesmo com o ERP (Olist/Bling) tirado do menu do seller em 2026-11-04 (nav
escondida, código/cron deixados de propósito pra reativar rápido). Bling nunca
teve nenhuma conexão real (`seller_bling_integrations`/`bling_webhook_logs` com 0
linhas sempre) — decisão 2026-11-15: remover de vez, não só pausar.

Removido (`web/scripts/remove-bling-integration-completa.sql`):
- Tabelas `seller_bling_integrations`, `bling_webhook_logs` (DROP, 0 linhas, sem FK
  de nenhuma outra tabela apontando pra elas).
- Funções `dropcore_try_bling_sync_lock`/`dropcore_release_bling_sync_lock`.
- Cron `dropcore-bling-sync`.
- 16 arquivos de código exclusivos de Bling (rotas, lib, componentes) + menções em
  `lib/cronHealthCheck.ts`, `lib/landingContent.ts`, `components/legal/content.tsx`
  (termos de uso) e as 2 páginas de ERP (seller/admin).

Olist (diferente de Bling): código, tabelas (`seller_olist_integrations` com 3
linhas, `fornecedor_olist_integrations` com 1) e rotas de reconexão continuam
intactos — só os 4 crons de sync automático foram desligados
(`cron.unschedule`, reversível com um novo `cron.schedule` se precisar reativar):
`dropcore-olist-sync`, `dropcore-fornecedor-olist-sync-estoque`,
`dropcore-olist-sync-precos`, `dropcore-etiqueta-olist-retry`.

## Olist/ERP genérico removidos por completo (código + schema) — 2026-11-22

Decisão: tirar Olist/Tiny de vez (não só pausar como em 2026-11-15) — zero pedido real já
veio por esse caminho em produção (100% dos 1962 pedidos reais são `canal_venda =
mercado_livre`). O mecanismo genérico "seller conecta o próprio ERP via API key + webhook"
(`erp_api_key_hash`, `erp_estoque_webhook_url/secret`, `erp_event_logs`) também saiu — 0
linhas em `erp_event_logs` desde sempre, nunca usado de verdade.

Removido do schema (`web/scripts/drop-integracoes-erp-olist.sql`):
- Tabelas: `seller_olist_integrations`, `fornecedor_olist_integrations`,
  `olist_webhook_logs`, `fornecedor_olist_webhook_logs`, `erp_event_logs`,
  `api_rate_limits` (rate limit genérico por rota, mas 100% das linhas existentes eram de
  `/api/erp/pedidos`, já removida — confirmado zero código referenciando antes do DROP).
- Colunas: `sellers.erp_api_key_hash/erp_api_key_prefix/erp_estoque_webhook_url/
  erp_estoque_webhook_secret`, `orgs.erp_api_key_hash/erp_api_key_prefix`.
- Funções: `dropcore_try_olist_sync_lock`, `dropcore_release_olist_sync_lock`,
  `dropcore_try_fornecedor_olist_estoque_sync_lock`,
  `dropcore_release_fornecedor_olist_estoque_sync_lock` (os 4 agora listados como
  "órfãs" na rodada 2026-07-09 abaixo deixaram de existir — não são mais funções reais).
  `dropcore_cron_http_post` continua existindo (genérico, usado por todo cron).

Removido do código: todas as páginas/rotas/libs exclusivas de Olist/Tiny/Bling/ERP
genérico (telas de integração, export/sync de preço/imagem/estoque pra Olist, webhook de
pedido, etiqueta manual via link Olist). Funções genéricas que viviam por acidente dentro
de arquivos "Olist" foram extraídas antes de apagar o resto: `fetchUrlAsPdfBase64`
(`lib/fetchPdfFromUrl.ts`), `pesoKgPlausivel`/`PESO_KG_MIN_PLAUSIVEL`
(`lib/skuPesoPlausivel.ts`), `parseDataImageUrl`/`BUCKET_PRODUTO_IMAGENS`
(`lib/fornecedorImagemDataUrl.ts`), `estoqueDisponivelParaVenda`/`grupoKeyFromSkuString`
(`lib/skuGrupoEstoqueCalculo.ts`), disparo de sync de estoque pro Mercado Livre
(`lib/fornecedorEstoqueSyncOnChange.ts`, sucessor de `sellerOlistSyncEstoqueOnChange.ts`).
Mercado Livre nunca dependeu de Olist — removidos também 3 guards mortos que ignoravam
pedido/shipment ML quando o seller "tinha Olist ativo" (não pode mais acontecer).

**Não apagado de propósito** (dados reais, não é código morto): o label
`pedido_cancelado_erp` em `lib/notifySellerPedidoAtencao.ts` (142 notificações históricas
reais no banco usam esse tipo — apagar o label quebraria a exibição dessas notificações
antigas) e a constante `TIPO = "pedido_cancelado_erp"` em
`lib/notifyAdminsPedidoCancelado.ts` (mesma razão).

## `fn_fornecedor_pedidos_lista` — ordem sem prioridade de etiqueta — 2026-11-15

Removido um `case` no `ORDER BY` que fazia pedido "aguardando postagem" com etiqueta já
liberada pular pra frente de pedidos mais recentes sem etiqueta — bagunçava a ordem
cronológica que o fornecedor espera na aba "Todos" (`web/app/fornecedor/pedidos/page.tsx`).
Agora é só `order by criado_em desc`, sempre. Script:
`web/scripts/fix-fn-fornecedor-pedidos-lista-ordem-sem-prioridade-etiqueta.sql`. Testado com
`EXPLAIN ANALYZE` direto na query interna (o `EXPLAIN` na função em si não abre o plano,
é `LANGUAGE sql`) — usa `idx_pedidos_criado`, 2.7ms. **Pendência de índice, não bloqueante:**
esse índice é só em `criado_em` (global, não composto com `org_id`/`fornecedor_id`) — hoje
rápido porque o volume por fornecedor ainda é pequeno; se crescer muito, vale considerar
`(org_id, fornecedor_id, criado_em)` — não fiz agora porque não foi pedido e o ganho hoje é
zero.

## Seller publica anúncio no ML a partir do produto do fornecedor — 2026-11-15/16

Fluxo: o fornecedor escolhe categoria + preenche atributos obrigatórios do Mercado Livre no
cadastro de produto (`app/fornecedor/produtos/criar-variantes/page.tsx`, aba "Mercado Livre",
logo após o campo Nome do Produto — usa `mlSugerirCategoria`/`mlBuscarAtributosCategoria`,
`ctx` opcional em `lib/mercadoLivreApiClient.ts` porque são endpoints públicos do ML). Isso
fica salvo em `skus.detalhes_produto_json.mercadoLivre` (bloco novo em `BLOCOS_DETALHES`,
`lib/detalhesProdutoJson.ts`): `categoryId`, `categoryName`, `domainId` (sem prefixo do
site, ex. "SHIRTS" — vem de `domain_discovery/search`, necessário pra guia de medidas) e
`atributos` (Marca/Modelo/Material/Gênero — **nunca** Cor/Tamanho, que são por
variante/SKU, resolvidos só na publicação, ver `lib/mercadoLivreAtributoMatch.ts`).

O seller clica em "Publicar no Mercado Livre" no menu "⋮" de cada produto em
`/seller/produtos` (`components/seller/catalogo/v2/SellerListaGrupoArmazem.tsx`, ação
direta — 1 clique chama a API na hora, sem navegar pra outra tela; usa `grupo.paiKey` como
sku de referência) → `POST /api/seller/mercadolivre/publicar-anuncio`, que publica **o
grupo inteiro** (pai + todo filho com estoque+foto+custo, "exceto o que não tem") — um
anúncio por variante via
`mlCriarAnuncio` (`POST /items`), todos com o mesmo `family_name` (é assim que o ML agrupa
variações visualmente nesse modelo "User Product"; **não** usar `variations[]` dentro de 1
item — testado ao vivo 2026-11-15, o ML rejeita `variations`+`family_name` juntos, e
`title` custom também é rejeitado junto com `family_name`).

**Guia de medidas (categorias de roupa exigem `SIZE_GRID_ID`/`SIZE_GRID_ROW_ID`):**
confirmado ao vivo 2026-11-16 que não dá pra criar o anúncio sem isso quando a categoria
pede (ex. "Camisas", domínio `SHIRTS`) — não é o tamanho em si, é referência a uma guia de
medidas num sistema à parte do ML (`POST /catalog/charts`, `measure_type:
"CLOTHING_MEASURE"`). `mlCriarGuiaMedidas` cria 1 guia por grupo publicado, com 1 linha por
tamanho, usando `busto` de `detalhes_produto_json.medidas.linhas` (tabela que o fornecedor
já preenche) como `GARMENT_CHEST_WIDTH_FROM` — único atributo de medida confirmado
obrigatório pra essa categoria; outras medidas da tabela (manga/ombro/cintura/comprimento)
não têm IDs de atributo ML confirmados ainda, ficaram de fora por segurança. `GENDER` na
guia precisa do `id` numérico do valor (não só o nome) — `mlBuscarIdValorAtributo` resolve
isso. Nome da guia tem limite de 60 caracteres (ML recusa maior, truncado automaticamente).
Se a categoria não exigir guia (a maioria não exige), esse passo inteiro é pulado.

**Teste ao vivo confirmado 2026-11-16** (conta real Coimbra Company, fornecedor Djulios,
categoria Camisas): 28 anúncios publicados com sucesso num só clique, guia de medidas
criada automaticamente, todos pausados em seguida (eram só teste).

### Rodada 2 — qualidade do anúncio publicado (2026-11-16, mesmo dia)

Comparando um anúncio real publicado via DropCore com um anúncio real do próprio Djulios
(conta ML dele, vende de verdade — 4.187 visitas/55 vendas em 7 dias) achei vários gaps:
descrição não gravava, SKU não aparecia no painel, frete caía em "a combinar", só 1 foto,
preço 3x o custo (caro demais), atributos opcionais (manga/gola/ocasião) vazios. Corrigido:

- **Guia de medidas reaproveitada**: o ML rejeita criar 2 guias idênticas pro mesmo
  grupo+seller — 2º lote de publicação do mesmo produto falhava em "SIZE_GRID_ID is
  missing" em todo o lote. `seller_produtos_ml_publicados` ganhou `ml_chart_id`/
  `ml_chart_row_id`; nova RPC `fn_seller_produto_ml_guia_medidas_grupo_get(seller_id,
  grupo_key)` busca guia já usada antes de tentar criar outra (script
  `add-ml-chart-reuse-e-fotos-extra.sql`).
- **SKU sumindo**: `seller_custom_field` no `POST /items` não aparecia na coluna "SKU" do
  painel do vendedor pra essa categoria — `mlCriarAnuncio` agora também manda o atributo
  dedicado `SELLER_SKU` (confirmado existir no schema da categoria, oculto/por variação).
- **Frete "a combinar"**: a tabela `skus` já tem `peso_kg`/`comprimento_cm`/`largura_cm`/
  `altura_cm` preenchidos pelo fornecedor — só não eram enviados. Agora vão como
  `SELLER_PACKAGE_WEIGHT` (em **gramas**, não kg) e `SELLER_PACKAGE_LENGTH/WIDTH/HEIGHT`
  (em cm) — unidades confirmadas via `allowed_units`/`default_unit` do schema da categoria.
- **Descrição vazia**: `description` inline no `POST /items` não é confiável pra essa
  categoria (painel mostrava "você ainda não inseriu a descrição" mesmo com o campo
  preenchido no corpo) — `publicar-anuncio/route.ts` agora chama `mlAtualizarDescricao`
  (PUT separado, já existia no client, usado em outro fluxo) logo após criar o anúncio.
  Texto também ficou mais rico: junta `descricao` do SKU + `guiado.diferencial` +
  `guiado.indicacao` + `qualidade.observacoes` (blocos que o fornecedor já preenche e
  não eram usados em lugar nenhum).
- **Preço**: multiplicador de `calcularPrecoAncora` 200%→150% (3x→2,5x o custo) só na
  publicação do ML — valor validado comparando com o preço real (R$99,90) do anúncio do
  próprio Djulios que vende bem.
- **Atributos opcionais inferidos com segurança** (nunca forçados — sem match confiável,
  simplesmente não envia): `SLEEVE_TYPE`/`SHIRT_COLLAR` a partir do nome/modelo do produto
  (ex. "Manga Longa"/"Gola Italiana"), `WEDGE_SHAPE` a partir de
  `caracteristicas.caimento`, `OCCASIONS` a partir de `caracteristicas.ocasioes` (só os
  valores que batem exato com a lista fechada do ML — a maioria dos valores cadastrados
  pelo fornecedor não tem equivalente e fica de fora de propósito), `MAIN_COLOR` a partir
  da cor do SKU. Dois matchers novos em `mercadoLivreAtributoMatch.ts`:
  `melhorValorPermitidoMlPorConteudo` (valor do ML é substring do texto cadastrado, ex.
  "longa" dentro de "manga longa") e `melhorValorPermitidoMlPorRadical` (nenhum é substring
  do outro, mas compartilham radical de palavra — "Gola Italiana" vs "Colarinho italiano").
  `mlBuscarAtributosCategoria` também passou a popular `valoresPermitidos` pra qualquer
  atributo com `values` no schema do ML, não só `value_type==="list"` (OCCASIONS é
  `"string"` mas tem lista sugerida).
- **Fotos extras**: `skus.imagens_extra text[]` (mesma migration) — mínimo 3, máximo 7
  fotos por cor, bloqueado no cadastro (`criar-variantes`, upload múltiplo reaproveitando
  o mesmo pipeline de otimização/upload da foto de capa). Publicação manda
  `[imagem_url, ...imagens_extra]` pro ML. **Não coberto ainda**: edição de produto já
  existente (`[id]/route.ts`) e adicionar cor nova a um grupo existente
  (`grupo-adicionar-variantes/route.ts`) não têm UI de foto nenhuma hoje — só o fluxo de
  criação (`multivariante/route.ts`) aceita `imagens_extra_por_cor`.
- **Peso implausível bloqueia salvar**: `pesoKgPlausivel`/`PESO_KG_MIN_PLAUSIVEL` (10g em
  kg) já existia em `sellerCatalogOlistExport.ts` só pra filtrar na exportação Olist —
  exportado e reaproveitado nas 3 rotas que recebem peso cru do formulário (`produtos/
  route.ts`, `produtos/multivariante/route.ts`, `produtos/[id]/route.ts`) pra rejeitar o
  salvamento com erro claro, em vez de deixar entrar e só filtrar depois.
- **Pendente, não implementado**: "Prazo de disponibilidade do produto" (fixar em 7 dias)
  — não implementado ainda, não tenho certeza de qual campo real da API do ML seta isso
  sem testar ao vivo. GTIN: decidido não mandar o atributo (categoria não exige de
  verdade pra esse tipo de anúncio).

**Escopo conhecido, não é bug:** só `criar-variantes` (cobre criar E editar produto
multi-variante) tem a aba nova — `criar-unico` (cadastro rápido, sem categoria/marca) e
`editar/[grupoKey]` (tela de edição separada, mais simples) ainda não.

**Entrada do botão mudou 2x (histórico, não repetir):** 1ª tentativa foi na tela de detalhe
do catálogo do fornecedor (exigia navegar até lá); 2ª tentativa foi um link no menu "⋮" de
`/seller/produtos` (virava atalho pra outra tela em vez de publicar — rejeitado, quebrava
"1 clique sem revisar"). Versão final: ação direta no mesmo menu "⋮" (sem navegação), que
só ficou possível depois do pivot pra "pai com filhos" — antes disso o menu "⋮" era por
produto inteiro e publicar exigia saber qual variante específica, por isso não dava. Nesse
mesmo lote, o item "Exportar para Olist" desse menu foi removido (Olist sem uso real, ver
[[project_erp_desativado_temporariamente_2026_11_04]]) — não era deste recurso, mas o
Sr Stark pediu junto ao notar a inconsistência.

Tabela (`web/scripts/create-seller-produtos-ml-publicados.sql`):
`seller_produtos_ml_publicados` (seller_id, sku, grupo_key, ml_item_id, ml_permalink, preco)
— `unique (seller_id, sku)` evita publicar o mesmo SKU 2x (1 linha por variante publicada,
mesmo `ml_item_id` não se repete entre linhas do mesmo grupo já que cada variante é um item
próprio). RPCs (regra 9): `fn_seller_produto_ml_publicar_registrar` (escrita, chamada só
depois do ML confirmar sucesso, uma vez por variante) e `fn_seller_produto_ml_publicado_get`
(leitura, checa publicação existente antes de tentar de novo) — ambas `service_role` only,
índice conferido com `EXPLAIN` (Index Scan via o `unique` composto).

## Índices de FK faltando (pedido/troca/devolução) — 2026-11-15

Varredura de performance via Supabase Advisor achou `financial_troca_pendente`
(4 FKs: `org_id`, `pedido_original_id`, `pedido_reposicao_id`, `seller_id`) e
`seller_ml_devolucoes_detectadas` (`fornecedor_id`, `ledger_id`, `pedido_id`)
sem índice de cobertura nessas colunas de FK — qualquer `DELETE`/`UPDATE` na
tabela pai (cancelar pedido, apagar seller) varria a tabela filha inteira.
Corrigido em `web/scripts/add-indices-fk-troca-devolucao-pedido.sql`. A policy
`service_role_only` de `financial_troca_pendente` também reavaliava
`auth.role()` por linha — trocada por `(select auth.role())` no mesmo script.

Ainda pendentes (fora do escopo "pedido" deste lote, fazer depois): índice em
`org_members(user_id, org_id)` (hoje zero index scan apesar de rodar dentro de
toda checagem de permissão do sistema), mais 19 FKs sem índice em outras
tabelas, e policies RLS reavaliando `auth.uid()` por linha em `orgs`,
`org_members`, `notifications` e `repasses_fornecedor`.

## Ciclo de repasse ao fornecedor (`fn_ciclo_repasse`) — corrigido em 2026-07-13

Regra de negócio: tudo vendido/postado de segunda a sábado é pago na
**terça-feira** da semana seguinte (não segunda, como a função calculava antes
de `web/scripts/fix-fn-ciclo-repasse-terca.sql`). `ciclo_repasse` (colunas em
`financial_ledger`, `financial_repasse_fornecedor`, `financial_debito_descontar`)
sempre guarda essa terça-feira.

O ciclo é **recalculado no momento da postagem** (quando o fornecedor marca o
pedido como postado, o admin confirma o envio, ou o ERP/marketplace confirma
via webhook), não reaproveitado do valor gravado quando o seller registrou a
venda (`lib/blockSale.ts`). Ver `web/app/api/fornecedor/pedidos/[id]/marcar-
postado/route.ts`, `web/app/api/org/pedidos/[id]/entregar/route.ts` e
`web/app/api/erp/pedidos/route.ts` (`updatePedidoPostado`) — os três chamam a
RPC `fn_ciclo_repasse` de novo nesse momento, sobrescrevendo o valor da venda.

Toda lógica de "próximo ciclo" em JS (fallback local, sem round-trip ao
Postgres) usa `web/lib/cicloRepasse.ts` (`proximoCicloRepasse`,
`proximosCiclos`, `ciclosAnteriores`) — fonte única, não duplicar essa conta em
rotas novas.

A correção da função **não é retroativa**: lançamentos que já tinham virado
`AGUARDANDO_REPASSE`/`ENTREGUE` antes do fix ficaram com `ciclo_repasse` na
segunda-feira antiga. `web/scripts/fix-ciclo-repasse-backfill-terca.sql`
corrigiu esses lançamentos uma única vez (recalculando a partir de
`atualizado_em`, que é o momento da postagem) e já foi aplicado em produção
em 2026-07-13. Não precisa rodar de novo.

## Pedido `erro_saldo` — retry automático e expiração em 48h

Quando `executeBlockSale`/`blockSale` retorna `SALDO_INSUFICIENTE` (saldo do
seller não cobre `valor_fornecedor`/`valor_dropcore`), o pedido é marcado
`pedidos.status = "erro_saldo"` (pontos de entrada em
`web/lib/erp/submitSellerErpPedido.ts`, `web/app/api/org/pedidos/route.ts` e
`web/app/api/erp/pedidos/route.ts`) e um evento `erro_saldo` é gravado em
`pedido_eventos`. **O estoque já debitado não é revertido nesse momento** — é
tratado como venda confirmada aguardando resolução financeira, diferente do
status `bloqueado`/`pendente_estoque` (estoque ainda não debitado).

### `bloqueado`/`pendente_estoque` — TTL de 72h (adicionado 2026-11-06)

Até 2026-11-06 esses dois status não tinham expiração própria: ficavam em
retry indefinido a cada 15min via
`web/lib/pedidosBloqueadosRetry.ts`/`pedidosPendenteEstoqueRetry.ts` (cron
`web/app/api/cron/pedidos-bloqueados-retry/route.ts`), sem nunca cancelar
sozinhos. Corrigido com `SEM_ESTOQUE_TTL_MS = 72h` em
`web/lib/order/pedidoSemEstoqueExpira.ts` (`separarPedidosExpirados` +
`expirarPedidoSemEstoque`), chamado pelos dois arquivos de retry acima no
mesmo cron de 15min. Prazo de 72h escolhido por consistência com o TTL já
existente de `estoque_reservas` (`web/lib/order/estoqueReservaExpira.ts`,
`RESERVA_TTL_MS` — esse é um mecanismo **separado**, sobre a tabela
`estoque_reservas`/reserva Olist "em aberto", não toca `pedidos.status`).

Como o estoque nunca foi debitado nesses dois status, expirar é só cancelar:
`pedidos.status = "cancelado"`, evento
`pedido_cancelado_sem_estoque_expirado` em `pedido_eventos`, notificação
`pedido_sem_estoque_expirado` pro seller
(`web/lib/notifySellerPedidoAtencao.ts`) e `motivo: "bloqueado"` pro
fornecedor (`notifyFornecedorPedidoParaPostar`) — sem reversão de estoque
(diferente de `erro_saldo`, que debita e precisa reverter).

- **Retry pontual:** sempre que o saldo do seller pode ter mudado (recarga
  manual em `web/app/api/org/sellers/[id]/add-credit/route.ts`, ou depósito PIX
  aprovado em `web/lib/depositoPixProcessor.ts`), o sistema chama
  `runPedidosErroSaldoRetry({ seller_id })` na hora, sem esperar o cron.
- **Cron catch-all:** `web/app/api/cron/pedidos-erro-saldo-retry/route.ts`,
  agendado via `pg_cron` a cada 1 minuto
  (`web/scripts/add-pedidos-erro-saldo-retry-cron.sql`, `'* * * * *'`), com
  lock advisory Postgres (`dropcore_try_pedidos_erro_saldo_retry_lock`, id
  `913012`) pra não sobrepor execuções. Processa até 200 pedidos por rodada
  (`MAX_PEDIDOS_PER_RUN`) com concorrência 3 (`RETRY_CONCURRENCY`), ambos em
  `web/lib/pedidosErroSaldoRetry.ts`.
- **Expiração (TTL 48h):** `ERRO_SALDO_TTL_MS = 48 * 60 * 60 * 1000` em
  `web/lib/pedidosErroSaldoRetry.ts`. Pedido `erro_saldo` com `criado_em` mais
  antigo que 48h é cancelado automaticamente em `expirarPedidoErroSaldo`
  (mesmo arquivo): reverte o estoque de verdade (só agora, via
  `reverterEstoquePedido`), muda `pedidos.status` para `"cancelado"`, grava
  evento `pedido_cancelado_erro_saldo_expirado` e notifica seller
  (`erro_saldo_expirado`) e fornecedor (motivo "bloqueado"/seller não
  recarregou a tempo). 48h é mais curto que o TTL de 72h da reserva em aberto
  porque aqui já é venda confirmada com estoque debitado — não pode ficar
  preso indefinidamente.

## RLS — tabelas corrigidas em 2026-07-08

Estavam com RLS desligada (expostas por completo a `anon`/`authenticated` via API).
Ligadas em `web/scripts/fix-security-enable-rls-missing-tables.sql`.

| Tabela | Vínculo | Policy | Observação |
|---|---|---|---|
| `pedidos` | `org_id`, `seller_id` (FK `sellers`), `fornecedor_id` | `rls_pedidos_select` — `fn_user_can_access_seller` OR `fn_user_can_access_fornecedor` | |
| `pedido_itens` | via `pedido_id` → `pedidos` | `rls_pedido_itens_select` — join com `pedidos` | sem `org_id`/`seller_id` próprio |
| `pedido_eventos` | via `pedido_id` → `pedidos` | `rls_pedido_eventos_select` — join com `pedidos` | tem `org_id` próprio, mas a policy usa o join pra ser mais precisa |
| `erp_event_logs` | `org_id`, `seller_id` (FK `sellers`) | `rls_erp_event_logs_select` — `fn_user_can_access_seller` | |
| `sku_alteracoes_pendentes` | `org_id`, `fornecedor_id` | `rls_sku_alteracoes_pendentes_select` — `fn_user_can_access_org` OR `fn_user_can_access_fornecedor` | |
| `financial_mensalidades` | `org_id` (+ `entidade_id`/`tipo` polimórfico) | `rls_financial_mensalidades_select` — `fn_user_can_access_org` | owner/admin da org vê todas as mensalidades da org; já existe `UNIQUE (tipo, entidade_id, ciclo)` (`financial_mensalidades_tipo_entidade_id_ciclo_key`) — impede ciclo duplicado, usado pelo `onConflict` do upsert em `gerarMensalidadesCicloOrg.ts` |
| `seller_invites` | `org_id`, `seller_id` | **sem policy (deny-all)** | tem coluna `token`; leitura só via `supabaseAdmin` em `web/app/api/seller/invite/[token]/route.ts` |
| `fornecedor_invites` | `org_id`, `fornecedor_id` | **sem policy (deny-all)** | idem, `web/app/api/fornecedor/invite/[token]/route.ts` |
| `calculadora_invites` | — (sem org/seller/fornecedor) | **sem policy (deny-all)** | idem, `web/app/api/calculadora/invite/[token]/route.ts` |
| `api_rate_limits` | — (infra global) | **sem policy (deny-all)** | só service role |
| `financial_planos` | — (referência global, PK `plano`) | **sem policy (deny-all)** | se alguma tela precisar ler direto do client, adicionar `SELECT` em migration separada |
| `produto_tabela_medidas` | — (referência global, PK `grupo_key`) | `rls_produto_tabela_medidas_select` — `USING (true)` só para `authenticated` | dado não sensível (medidas P/M/G/GG), sem vitrine pública no DropCore |

## Funções — hardening de 2026-07-08

Corrigidas em `web/scripts/fix-security-function-hardening.sql`:

- **`search_path` fixado** (`SET search_path = public`): `fn_segunda_feira_semana`, `fn_ciclo_repasse`, `fn_seller_saldo_from_ledger`, `fn_sync_seller_saldo_from_ledger`, `is_active_org_member`, `is_org_member`, `is_org_privileged`, `can_view_finance`, `rpc_add_org_member`.
- **Execução travada para `anon`/`authenticated`** (só `service_role`/`postgres`): `rpc_get_emails_by_user_ids`, `rpc_get_user_id_by_email` (lookup de PII, uso exclusivo via `supabaseAdmin` em `web/app/api/org/membros/route.ts`), `dropcore_cron_http_post` (dispara HTTP POST, uso exclusivo via `pg_cron`), `rpc_add_org_member` (não usada em nenhum lugar do app hoje).

## Privilégios — hardening de 2026-07-08

`web/scripts/fix-security-revoke-truncate.sql`: revogado `TRUNCATE` de `anon`/`authenticated` em todas as tabelas de `public` (atuais e futuras, via `ALTER DEFAULT PRIVILEGES`). RLS não se aplica a `TRUNCATE` — sem isso, qualquer requisição com a anon key podia apagar qualquer tabela por completo.

## RLS e privilégios — rodada 2 (2026-07-09)

`web/scripts/fix-security-round2.sql`:

- **`repasses_fornecedor`** (tabela legada, sem `CREATE TABLE` em nenhum script do repo, mantida a pedido — tem atividade real via cascade delete de `web/app/api/org/sellers/[id]/route.ts`): consolidadas as 3 policies sobrepostas em 2 — `repasses_fornecedor_write_privileged` (FOR ALL, owner/admin/operacional) e `rls_repasses_fornecedor_select` (FOR SELECT, membro ativo da org OR `can_view_finance(org_id)`). Mesmo acesso de antes, sem duplicidade.
- **18 funções `SECURITY DEFINER`** travadas para `service_role` só (`anon`/`authenticated` revogados), confirmado via busca no código que nenhuma é chamada do client — todas passam por `supabaseAdmin` em rotas server-side, são triggers, ou são órfãs: `dropcore_release_fornecedor_olist_estoque_sync_lock`, `dropcore_release_olist_sync_lock`, `dropcore_try_fornecedor_olist_estoque_sync_lock`, `dropcore_try_olist_sync_lock`, `fn_calculadora_recebimentos_totais`, `fn_fornecedor_dashboard_stats`, `fn_org_dashboard_pro_30d`, `fn_org_dashboard_stats_agg`, `fn_org_repasse_futuros_preview`, `fn_sync_seller_saldo_from_ledger`, `rpc_debitar_estoque_sku`, `rpc_liberar_reserva_estoque_sku`, `rpc_reservar_estoque_sku`, `rpc_reverter_estoque_sku`, `rpc_delete_sku_pai_safe`, `rpc_delete_sku_safe`, `rpc_set_member_active`, `rpc_set_member_role`.
  - As últimas 4 (`rpc_delete_sku_pai_safe`, `rpc_delete_sku_safe`, `rpc_set_member_active`, `rpc_set_member_role`) não aparecem em nenhum lugar do código local — travadas por segurança; reversível via `GRANT` se alguma automação externa ao repo depender delas.
  - As helpers `fn_user_can_access_org/seller/fornecedor/ledger` **não** foram tocadas — precisam manter `EXECUTE` para `anon` porque são invocadas durante a avaliação das policies com `roles: public`.

## `estoque_reservas` — colunas de metadata (2026-07-25)

`web/scripts/add-metadata-estoque-reservas.sql`: adicionadas 3 colunas nullable
(`comprador_nome`, `marketplace_numero`, `canal_venda`) pra dar suporte à pré-visualização
"Aguardando pagamento" no `/seller/pedidos` (pedido Olist com situação "Em aberto"/"Dados
incompletos" — reserva estoque mas ainda não vira `pedidos`/`financial_ledger`). Gravadas
em `web/lib/order/pedidoReservaOlist.ts::processOlistPedidoReserva`, populadas a partir do
mesmo objeto `OlistPedidoDetalhe` que a importação real usa (`web/lib/sellerOlistPedidoImport.ts`).
Sem mudança de RLS — tabela já tinha policy própria, `SELECT`/`INSERT` seguem só via
`supabaseAdmin` (mesmo padrão de antes).

## `sellers.fornecedor_desvinculo_liberado_em` + janela de 5 dias pra trocar de fornecedor (2026-08-03)

`web/scripts/seller-fornecedor-desvinculo-liberado-expira.sql`: coluna nullable `timestamptz`
em `sellers`. Grava o instante em que `fornecedor_desvinculo_liberado` virou `true` (admin
concedeu liberação antecipada em `/admin/sellers`); volta a `null` quando a liberação fecha
(seller troca/desvincula, admin desliga o toggle, ou o cron expira sozinho). Escrita em
`web/app/api/org/sellers/[id]/route.ts` (PATCH), junto com qualquer mudança em
`fornecedor_desvinculo_liberado`.

Regra de negócio: quando o seller fica livre pra trocar de fornecedor — natural (venceram os
`MESES_MINIMOS_COM_FORNECEDOR`) ou por liberação antecipada do admin — ele tem
`DIAS_JANELA_ESCOLHA_FORNECEDOR` (5, `web/lib/sellerFornecedorVinculo.ts`) dias pra escolher
(trocar ou desvincular). Se não agir, o sistema tranca de novo sozinho com o **mesmo**
fornecedor, reiniciando os `MESES_MINIMOS_COM_FORNECEDOR` a partir dali — não fica aberto pra
sempre em nenhum dos dois casos.

Cron `dropcore-fornecedor-troca-janela-expira` (12:00 UTC, `web/scripts/supabase-cron-jobs.sql`)
chama `/api/cron/fornecedor-troca-janela-expira` → `web/lib/sellerFornecedorTrocaJanelaExpira.ts`,
que busca os dois casos separadamente (mesmo update nos dois): liberação antecipada com
`fornecedor_desvinculo_liberado_em` mais velho que a janela, e vínculo com
`fornecedor_vinculado_em` mais velho que `MESES_MINIMOS_COM_FORNECEDOR + DIAS_JANELA_ESCOLHA_FORNECEDOR`
sem liberação antecipada ativa. Sem mudança de RLS — leitura/escrita só via `supabaseAdmin`
(mesmo padrão das outras colunas de vínculo de fornecedor).

## `seller_ai_preferences` — Gestores de IA, preferência cacheada (2026-08-18)

`web/scripts/create-seller-ai-preferences.sql`: 1 linha por seller (`seller_id unique`),
guarda `nicho`, `momento_operacao`, `capital_disponivel`, `objetivo` (`CHECK` em
`margem`/`volume`/`reputacao`) e `tom_comunicacao`. Perguntado ao seller uma vez só;
os Gestores de IA reusam esse cache em vez de reperguntar a cada rodada.

RLS: **deny-all** (sem policy pra `anon`/`authenticated`, mesmo padrão de `seller_invites`).
Acesso só via duas funções `SECURITY DEFINER` (`search_path = public`, `REVOKE ALL FROM
PUBLIC`, `EXECUTE` só pra `authenticated`), cada uma checando `fn_user_can_access_seller`
por dentro antes de tocar na tabela:
- `fn_seller_ai_preferences_get(p_seller_id uuid)` — leitura.
- `fn_seller_ai_preferences_upsert(p_seller_id, p_nicho, p_momento_operacao,
  p_capital_disponivel, p_objetivo, p_tom_comunicacao)` — `INSERT ... ON CONFLICT
  (seller_id) DO UPDATE`, serve tanto pro primeiro cadastro quanto pra edição depois.

Front deve chamar sempre via `supabase.rpc(...)`, nunca `.from('seller_ai_preferences')`
(a tabela não libera acesso direto de propósito). Ver memória de projeto "Briefing Gestores
de IA" pro contexto completo da feature (planos, BYOK, roadmap).

## `seller_ulisses_preferencias` — Ulisses (Ads/Preço/Promoção), preferência do seller (2026-08-29)

`web/scripts/create-seller-ulisses-preferencias.sql`: 1 linha por seller (`seller_id
unique`), guarda `margem_minima_pct` (`> 0`, nunca zero/negativo), `margem_maxima_pct`
(opcional, `CHECK >= margem_minima_pct` quando preenchida), `imposto_pct`, `perda_pct`, e
3 blocos liga/desliga+parâmetro: `ads_ativo`/`ads_tacos_pct`/`ads_teto_valor`/
`ads_teto_periodo` (`CHECK` em `dia`/`mes`), `afiliado_ativo`/`afiliado_pct`,
`cupom_ativo`/`cupom_pct`. Perguntado ao seller na primeira vez que ele abre
`/seller/gestores-ia/ulisses` (wizard, tabela ainda sem linha); editável por ele depois a
qualquer momento — não é "configurou uma vez e travou" (diferente do
`seller_ai_preferences` genérico, esse aqui é só do Ulisses).

RLS: **deny-all**, mesmo padrão RPC-only de `seller_ai_preferences`:
- `fn_seller_ulisses_preferencias_get(p_seller_id uuid)` — leitura.
- `fn_seller_ulisses_preferencias_upsert(p_seller_id, p_margem_minima_pct,
  p_margem_maxima_pct, p_imposto_pct, p_perda_pct, p_ads_ativo, p_ads_tacos_pct,
  p_ads_teto_valor, p_ads_teto_periodo, p_afiliado_ativo, p_afiliado_pct, p_cupom_ativo,
  p_cupom_pct)` — `INSERT ... ON CONFLICT (seller_id) DO UPDATE`.

O motor de cálculo de margem/preço em si (`calcularMargem`, extraído da calculadora) fica
em `web/lib/margemCalculo.ts` — não é dado de banco, é lib compartilhada entre a
calculadora, o Andrey (preço-âncora de anúncio novo) e o Ulisses (margem real/promoção).
Ver memória de projeto "Briefing Gestores de IA" pro desenho completo (margem
mínima/máxima como faixa, não só piso; teto de gasto de ads como trava de segurança;
cupom/afiliado sempre com valor definido pelo seller, nunca decisão autônoma do gestor).

## `seller_ai_runs` — Gestores de IA, resultado por rodada (2026-08-18)

`web/scripts/create-seller-ai-runs.sql`: 1 linha por rodada de gestor (`gestor` travado por
`CHECK` nos 6 valores fechados no briefing: `preco_concorrencia`, `anuncios_seo`,
`estoque_fulfillment`, `reputacao`, `ads`, `atendimento`; `marketplace` travado em
`mercado_livre`/`shopee`/`tiktok_shop`). `resultado jsonb` guarda o output estruturado
(veredito/top 3/etc, pra virar componente no front, não texto solto). `origem_chave`
(`casa`/`byok`) registra se aquela rodada saiu da chave da DropCore ou da do próprio seller
(BYOK) — auditoria, nunca cobra duas vezes. `creditos_debitados` é coluna de um modelo de
cobrança por rodada que nunca foi pra frente — ver nota em "Billing" mais abaixo.

RLS: **deny-all**, mesmo padrão de `seller_ai_preferences`. Única porta de entrada do client
é `fn_seller_ai_runs_list(p_seller_id, p_limit default 20, p_before default null)` —
paginada por cursor (`executado_em`), `limit` travado entre 1 e 50 mesmo se pedirem mais.
Escrita **não** passa por RPC: só o cron do backend grava, via `supabaseAdmin` (service role
já ignora RLS). Índice em `(seller_id, executado_em desc)` pra sustentar a paginação.

**Batch tracking (2026-08-18):** `web/scripts/add-batch-tracking-seller-ai-runs.sql` — a
Anthropic Batch API (usada pro desconto de 50%) é assíncrona e pode levar até 24h, então
submissão e processamento de resultado são **dois crons separados**, não cabe numa função
Vercel só. `status` ganhou o valor `'pendente'` (agora é o default) além de `'ok'`/`'erro'`,
e `batch_id text` guarda o ID do batch da Anthropic enquanto a linha está pendente. Índice
parcial `idx_seller_ai_runs_batch_pendente` em `(batch_id) WHERE status = 'pendente'` — o
cron de verificação varre só linhas pendentes agrupadas por batch. Fluxo: cron A insere a
linha com `status='pendente'` + `batch_id` na submissão; cron B (roda a cada ~10-15min)
confere `batches.retrieve(batch_id).processing_status === 'ended'`, busca resultado via
`batches.results(batch_id)` (sem ordem garantida, casar por `custom_id`) e faz `UPDATE` pra
`status='ok'`/`'erro'` + `resultado` + `creditos_debitados`.

## Gestores de IA — piloto "Risco de Ruptura & Fulfillment" implementado (2026-08-18)

`marketplace` em `seller_ai_runs` virou nullable (`ALTER COLUMN ... DROP NOT NULL`, aplicado direto via migration, sem script em `web/scripts/` — mudança de 1 linha) — esse gestor não é específico de um marketplace, o estoque é compartilhado entre os canais que o seller vende.

Código (`web/lib/ai/`):
- `gestorPrompts.ts` — `PROMPT_RISCO_RUPTURA_FULFILLMENT` (reformulado do "Estoque & Fulfillment" original do briefing: seller não repõe estoque, então a ação nunca é "compre mais", sempre algo que ele controla — pausar/despriorizar anúncio, redirecionar ads) + `SCHEMA_RISCO_RUPTURA_FULFILLMENT` (JSON Schema do output estruturado).
- `gestorRupturaFulfillmentDados.ts` — busca real: `skus.estoque_atual`/`estoque_minimo` (todo SKU ativo do fornecedor vinculado ao seller, ver seção "Fim do toggle `seller_skus_habilitados`" abaixo) cruzado com venda dos últimos 30 dias de `pedido_itens` (fonte de verdade de item vendido — não `pedidos.sku_id`, que é campo legado de single-item), excluindo pedido `cancelado`.
- `gestorBatchSubmit.ts` / `gestorBatchResultado.ts` — dois jobs separados porque a Anthropic Batch API é assíncrona (até 24h): um monta e submete o batch (1 request por seller `Pro`/`Elite` elegível, `isPro()` de `@/lib/planos`), outro confere `processing_status === "ended"` e grava resultado real em `seller_ai_runs` (ou erro).
- Rotas: `/api/cron/gestores-ia-submeter` e `/api/cron/gestores-ia-resultado`, mesmo padrão de auth (`CRON_SECRET`) dos outros crons.
- **`@anthropic-ai/sdk` instalado** (`^0.117.1`) — usado direto, **não** via Vercel AI Gateway/pacote `ai`: a Batch API não é exposta pelo Gateway (que só cobre chamada síncrona/streaming), então essa parte específica precisa do SDK oficial da Anthropic com a chave configurada direto.

## Gestores de IA — 2º gestor (Anúncios & SEO), vínculo SKU↔ML, correções (2026-08-21/22)

`gestor = 'preco_concorrencia'` foi **removido do código** (não é mais valor válido na
prática, embora o `CHECK` do banco ainda liste — sem migration só por isso, nenhum código
insere essa linha): testado ao vivo, a API do Mercado Livre não abre preço de concorrente
pra catálogo não catalogado (`price_to_win` exige `catalog_product_id`, moda/marca própria
não tem; `/sites/{site}/search` devolve 403 pra app de terceiro).

**`custom_id` da Batch API corrigido:** era só `seller_id` (colidia assim que um seller
tinha 2 gestores pendentes no mesmo batch — `Map` sobrescrevia a primeira linha). Agora
`${seller_id}__${gestor}` (`customIdGestorSeller()` em `gestorBatchSubmit.ts`) — `__` como
separador porque a Batch API só aceita `[a-zA-Z0-9_-]` no `custom_id` (sem `:`).

**`web/lib/mercadoLivreApiClient.ts`** — cliente autenticado da API do ML pro lado
servidor: `getValidMercadoLivreAccessToken(sellerId)` decripta/renova o token salvo (5min
de folga antes de expirar), + wrappers `mlBuscarItensAtivos`, `mlBuscarItensDetalhe`
(multiget, lotes de 20), `mlBuscarDescricao`, `mlBuscarVisitas30d`. Reutilizável por
qualquer gestor futuro que precise da API do ML.

**Gestor "Anúncios & SEO"** (`gestorAnunciosSeoDados.ts`) — amostra de até 20 anúncios
ativos com pior venda histórica (só os com 30+ dias no ar, evita julgar anúncio novo),
diagnostica título/descrição/fotos fracos e sugere título melhorado. Catálogo pode ter
centenas de anúncios (563 na conta de teste) — só faz as chamadas caras (descrição +
visitas, 1 por item) nos 20 selecionados, não no catálogo inteiro.

**Gestor "Risco de Ruptura & Fulfillment" ganhou enriquecimento pós-IA** (código puro, não
gasta token — `enriquecerResultadoRuptura()` em `gestorRupturaFulfillmentDados.ts`,
chamado em `gestorBatchResultado.ts` só quando `gestor === 'estoque_fulfillment'`):
`dias_ate_ruptura` (estoque ÷ velocidade diária), `pedidos_aguardando_estoque` (cruza com
`pedidos.status = 'pendente_estoque'`), `fornecedor_nome` (via `skus.fornecedor_id`), e
`piorou_desde_ontem` (compara `risco` com a rodada `status='ok'` anterior do mesmo
seller+gestor). Dado recalculado **fresco** no momento do resultado, não usa o que foi
mandado no submit (batch pode levar horas).

**`web/lib/ai/gestorRequestBuilders.ts`** — `montarRequestEstoqueFulfillment(sellerId)` /
`montarRequestAnunciosSeo(sellerId)` centralizam os params da Anthropic (model/thinking/
schema/prompt) por gestor, usados tanto pelo cron em lote (`gestorBatchSubmit.ts`, Batch
API) quanto pelo botão "Rodar de novo agora" do seller (`POST
/api/seller/gestores-ia/rodar`, chamada síncrona `messages.create`, sem Batch — o seller
espera na hora, cooldown de 6h por seller+gestor pra evitar spam/custo).
`gestorParseResposta.ts` extrai o JSON estruturado (ou erro) da resposta da Anthropic —
mesma lógica pro resultado de Batch e pra chamada síncrona.

**Notificação in-app** (`gestorNotificacao.ts`, tabela `notifications` já existente) quando
uma rodada termina (ok ou erro). **Bug real corrigido:** `lib/notificationContextFilter.ts`
tem lista fechada de `tipo` permitido por portal (evita misturar alerta de admin com
seller/fornecedor) — faltava `gestor_ia_concluido` na lista do `seller`, então a
notificação existia no banco mas o sino filtrava em silêncio. Sempre que um `tipo` novo de
notificação for criado, conferir esse allowlist.

## `seller_mercadolivre_sku_map` — vínculo SKU (DropCore) ↔ anúncio ML (2026-08-22)

**Correção 2026-09-16** (`fix-seller-mercadolivre-sku-map-permite-sku-repetido.sql`):
o unique original `(seller_id, sku)` assumia 1 produto = 1 anúncio — errado, seller
republica anúncio do mesmo produto normalmente, com o mesmo SKU, e o sync silenciosamente
ignorava o 2º anúncio em diante (achado investigando itens sem custo numa oferta relâmpago
da Galileus). Trocado pra `(seller_id, ml_item_id, ml_variation_id)` — agora SKU pode
repetir entre anúncios, cada anúncio+variação é a linha única. `ml_variation_id` passou a
ser `0` (não `null`) quando não há variação — `null` não conflita com `null` no Postgres,
geraria linha duplicada a cada sync. `sincronizarSkuMercadoLivre` (`lib/ai/mercadoLivreSkuSync.ts`)
ajustado no mesmo espírito: chave por `ml_item_id:ml_variation_id`, não mais por `sku`.

`web/scripts/create-seller-mercadolivre-sku-map.sql`: `(seller_id, sku)` único →
`ml_item_id` (+ `ml_variation_id` opcional, guardado mesmo sem uso ainda). Resolve o
handoff Gestor1→Gestor2 e a futura ação semiautomática (pausar anúncio), que precisam saber
qual anúncio corresponde a qual SKU — SKU interno e `item_id` do ML não tinham nenhum elo
antes disso.

**Achado real (testado, não assumido):** o Mercado Livre tem um atributo `SELLER_SKU`
(`id: "SELLER_SKU"` dentro de `attributes` no nível do item, ou de `attribute_combinations`
por variação) onde o seller guarda o próprio código — **não** é `seller_custom_field`
(testado primeiro nesse campo, veio `null` em 100% da amostra, conclusão errada descartada
depois). Cobertura real numa amostra de 100 anúncios ativos: **92 já tinham `SELLER_SKU`
preenchido batendo com o padrão `DJU...`** do DropCore — vínculo é majoritariamente
automático, não precisou virar tela de "vincular manualmente" como caminho principal.

RLS: deny-all, sem RPC de leitura ainda (só `supabaseAdmin` lê/escreve — nenhuma tela do
seller expõe isso diretamente por enquanto). Job de sync que popula a tabela: **escrito e no
ar** (`/api/cron/gestores-ia-sync-sku-ml`).

**Billing por crédito por rodada: decisão fechada, não é mais o modelo (2026-10-02).**
`creditos_debitados` fica sempre `null` de propósito — a cobrança virou add-on flat mensal
(R$600/700) com teto diário compartilhado de R$4 (gestores + chat do Tiago) e recarga via
PIX quando estoura, não débito de crédito por rodada individual. Ver
`gestorTiagoChatOrcamentoDia.ts` e `tiago/credito-extra-pix/route.ts`. Não preencher essa
coluna.

**Cron dos Gestores de IA: ligado em produção** (`dropcore-gestores-ia-submeter` 07:00 UTC,
`dropcore-gestores-ia-resultado` a cada 15min) — `ANTHROPIC_API_KEY` configurada, custo real
protegido pelo teto diário acima.

## Conexão OAuth Mercado Livre (2026-08-19/20)

`web/scripts/create-seller-mercadolivre-integrations.sql` — tabela
`seller_mercadolivre_integrations` (`seller_id unique`, `org_id`, `ml_user_id unique`,
`ml_access_token`/`ml_refresh_token` cifrados com `SELLER_ERP_CREDENTIALS_KEY`, mesma chave
já usada pro Olist/Bling — não criou chave nova). RLS deny-all, mesmo padrão de
`seller_bling_integrations`/`seller_olist_integrations` — acesso só via `supabaseAdmin`.

App único no Mercado Livre DevCenter ("DropCore Marketplace", 1 client_id/secret) serve
**todos os gestores de IA e a futura ingestão de pedido** — não cria app novo por
feature, o seller autoriza uma vez só. Escopo inicial: só leitura (Usuários, Comunicações
pré/pós-venda, Publicação e sincronização); zero tópico de webhook marcado (isso só entra
quando a fase 2 — ingestão de pedido direto do ML, substituindo Olist pra quem não tem ERP —
for construída; ver memória de projeto "Briefing Gestores de IA").

Código: `web/lib/mercadoLivreOAuth.ts` (espelho de `blingOAuth.ts` — troca/renova token),
`POST /api/seller/mercadolivre/oauth` (troca código por token), `GET
/api/seller/mercadolivre` (status), `GET /api/seller/mercadolivre/connect` (redirect pra
autorização), `web/components/seller/SellerMercadoLivreIntegrationPanel.tsx` +
`web/app/seller/integracoes-marketplace/page.tsx` (tela nova, linkada a partir de
`/seller/integracoes-erp`). `redirect_uri` cadastrado no app do ML:
`https://www.dropcore.com.br/seller/integracoes-marketplace` (tem que bater exato).

Env vars novas: `MERCADOLIVRE_CLIENT_ID`, `MERCADOLIVRE_CLIENT_SECRET` (já configuradas na
Vercel, Production+Preview). **Nada disso foi commitado/deployado ainda** — só existe no
working directory local até aprovação explícita de deploy.

## `seller_ai_acoes` — auditoria de ação executada pelos gestores de IA (2026-08-23)

`web/scripts/create-seller-ai-acoes.sql`: registra toda tentativa de ação que um gestor
executa de fato num sistema externo (não é o resultado da análise — isso já mora em
`seller_ai_runs.resultado` — é "isso foi escrito de verdade, por quem, quando, deu certo?").
Colunas: `org_id`, `seller_id`, `run_id` (nullable, FK `seller_ai_runs`), `gestor` (mesmo
check de `seller_ai_runs`, sem `preco_concorrencia`), `alvo_tipo`/`alvo_id`/`acao` (texto
livre, não `CHECK` fechado — serve qualquer gestor futuro sem migration nova), `status`
(`confirmado`/`executado`/`erro`), `detalhes jsonb`, `actor_user_id`, `ip_address`,
`user_agent`, `criado_em`, `executado_em`.

RLS: deny-all, mesmo padrão RPC-only de `seller_ai_runs` — leitura só via
`fn_seller_ai_acoes_list(p_seller_id, p_limit default 20, p_before default null)`
(`SECURITY DEFINER`, reaproveita `fn_user_can_access_seller`); escrita só via
`supabaseAdmin` dentro da API route que executa a ação (não RPC de insert exposta).

**Primeiro uso: "aplicar título sugerido" do Gestor 2 (Andrey)** —
`POST /api/seller/gestores-ia/aplicar-titulo`. Antes de escrever, consulta
`GET /items/{id}` no Mercado Livre (`mlBuscarItemTituloEstado` em
`mercadoLivreApiClient.ts`) e recusa (409, grava `erro` em `seller_ai_acoes`) se
`family_name` estiver preenchido OU `sold_quantity > 0` — **achado real testando ao vivo**:
o ML bloqueia `PUT title` nos dois casos, não só família (mensagem de erro do ML é
`"Cannot update title when item has bids"`, herança de nomenclatura de leilão, mas dispara
pra qualquer venda já registrada). Numa amostra de 100 anúncios ativos da conta real, só 1
estava livre pra edição — a maioria dos anúncios que o Andrey sinaliza (pior venda, não
necessariamente zero venda) vai cair no bloqueio; UI mostra "Copiar sugestão" como
alternativa sempre disponível.

Checagem de dono do anúncio usa `estado.seller_id` (devolvido pela própria API do ML,
comparado com `ctx.mlUserId` da conexão OAuth do seller) — **não** usa
`seller_mercadolivre_sku_map` pra isso (cobertura parcial, ~59%, rejeitaria anúncio
legítimo que o Andrey já analisou direto pela API).

**Mais 2 ações do Andrey (2026-08-23, mesmo dia): `aplicar_descricao` e
`aplicar_caracteristicas`.** Diferente de título, `PUT /items/{id}/description` e `PUT
/items/{id}` com `attributes` **não têm** a trava de família nem de venda (testado ao
vivo) — por isso essas duas rotas escrevem em **todos os `item_ids` do grupo de uma vez**,
não só no representante:
- `POST /api/seller/gestores-ia/aplicar-descricao` (`{item_ids, descricao_nova}`) —
  `mlAtualizarDescricao`.
- `POST /api/seller/gestores-ia/aplicar-caracteristicas` (`{item_ids, caracteristicas}`) —
  `mlAtualizarAtributos`. Revalida cada valor contra o schema real da categoria do item
  antes de escrever (não confia só no `valorValido` calculado no enriquecimento) — atributo
  tipo `list` só escreve se o valor bater exato com uma opção real de
  `mlBuscarAtributosCategoria`; tipo texto livre sempre passa.

Ambas fazem 1 linha de auditoria por `item_id` (não 1 linha por chamada) — dá pra ver na
`seller_ai_acoes` exatamente quais variações de uma família pegaram a escrita e quais não.

## `seller_ai_disputas_fornecedor` — disputa fornecedor x seller detectada pela Amanda (2026-08-25)

`web/scripts/create-seller-ai-disputas-fornecedor.sql`: quando a Amanda (Gestor 6,
Reputação & Atendimento) detecta uma reclamação/devolução real do Mercado Livre com
evidência (foto) anexada pelo comprador, monta um "caso" nessa tabela — evidência
coletada, comparação da IA (anúncio vs. foto), resposta do fornecedor (se contestar) e
decisão final do admin. **Admin-only, nunca visível pro seller.**

Colunas: `org_id`, `seller_id`, `fornecedor_id`/`pedido_id`/`ledger_id` (nullable até
resolvidos — `pedido_id` casado via `pedidos.marketplace_numero = claim.resource_id`),
`ml_claim_id` (unique), `ml_item_id`, `ml_order_id`, `evidencia jsonb`, `analise_ia jsonb`,
`veredito_ia` (`fornecedor_provavel`/`seller_provavel`/`indeterminado`), `status`
(`aberto`/`aguardando_fornecedor`/`decidido`), `fornecedor_resposta`,
`fornecedor_respondeu_em`, `decisao_admin`
(`reverter_repasse`/`manter_repasse`/`sem_acao`), `decisao_detalhes`, `decidido_por`,
`decidido_em`, `criado_em`.

**Sem função financeira nova de propósito.** Quando o admin decide reverter, ele usa o
fluxo de devolução que já existe em produção (`/admin/devolucoes`,
`PATCH /api/org/financial/ledger/[id]` status `EM_DEVOLUCAO`→`DEVOLVIDO`, e
`POST /api/org/financial/devolucao-pos-repasse` pra ledger já `PAGO`) — `ledger_id` nessa
tabela só registra qual linha do ledger o admin de fato mexeu, é rastro/auditoria, não
gatilho de movimentação.

RLS: deny-all, **não** é RPC-only (padrão diferente de `seller_ai_acoes`) — segue o mesmo
modelo de `financial_ledger`: acesso só via `supabaseAdmin` (service role) dentro de rotas
admin (`requireAdmin`) e da rota do fornecedor (`getFornecedorContextFromBearer`, valida
que o `fornecedor_id` do caso bate com o fornecedor autenticado antes de aceitar resposta).

**Origem do dado — API de reclamação do Mercado Livre, testada ao vivo 2026-08-25 (mesma
conexão OAuth já usada pelos outros gestores, sem escopo novo):**
- `GET /post-purchase/v1/claims/search?player_role=respondent&player_user_id={id}` — lista
  reclamações (parâmetro é `player_role`/`player_user_id`, **com underscore**, não
  `player.role`/`player.user_id` como a doc sugere à primeira vista). Filtro
  `status=opened` pra só as ativas.
- `GET /post-purchase/v1/claims/{id}` — detalhe, inclui `available_actions` do lado
  `respondent` (seller): `send_message_to_complainant`, `refund`, `open_dispute`.
- `GET /post-purchase/v1/claims/{id}/evidences` — lista de evidência anexada (testado: foto
  real de um comprador). **Endpoint de download do arquivo em si ainda não resolvido**
  (`/attachments/{filename}` devolveu 404 num teste rápido — pendência, não bloqueia o
  resto).
- `GET /post-purchase/v1/claims/{id}/messages` — chat da reclamação (endpoint existe,
  testado retornando vazio no caso de teste).

## `fn_cron_job_status()` + healthcheck de crons (2026-09-14)

Função `SECURITY DEFINER` (só `service_role`, `REVOKE ALL FROM PUBLIC`) que expõe status
de `cron.job`/`cron.job_run_details` (schema não acessível via API normal) — usada pelo
cron novo `dropcore-cron-healthcheck` (`web/app/api/cron/cron-healthcheck/route.ts` +
`web/lib/cronHealthCheck.ts`) pra conferir diariamente se todo cron esperado
(`CRONS_ESPERADOS` em `cronHealthCheck.ts`) existe, rodou recentemente e com sucesso —
avisa owner/admin (notificação interna, tipo `cron_saude`) se achar problema. Existe pra
não repetir o que aconteceu com `dropcore-gestores-ia-sync-sku-ml` (12 dias sem rodar) e
`dropcore-mensalidades-mp-sync` (nunca chegou a ser aplicado, apesar de estar no script
como se estivesse ativo) sem ninguém perceber.

**Achado no caminho**: `cron.job_run_details` tem 415k linhas, sem índice em
`(jobid, start_time)` e sem limpeza nenhuma — mesma classe de bloat do
`net._http_response` (incidente 2026-08-17). Não deu pra criar índice (tabela é do
pg_cron, `must be owner of table job_run_details` até pra `service_role`) — contornado
reescrevendo a função pra 1 scan (`DISTINCT ON`) em vez de N subqueries correlacionadas
(ver `web/scripts/fix-fn-cron-job-status-single-pass.sql`). Fica ~5s por chamada (aceitável
pra cron 1x/dia, não é rota user-facing).

**Limpeza resolvida em 2026-10-03** (`web/scripts/cleanup-cron-job-run-details.sql`):
`cron.job_run_details` tinha chegado a 519.951 linhas / 197 MB (banco todo em 339 MB).
Rodado `DELETE` (mantém só 7 dias) + `VACUUM FULL` nela e em `net._http_response` (que já
tinha `DELETE` diário mas nunca `VACUUM`, por isso voltava a acumular bloat — mesma classe
do incidente 2026-08-17). Banco caiu pra 181 MB. Dois crons novos de manutenção permanente:
`dropcore-cleanup-cron-job-run-details` (03:10 UTC, mantém 7 dias) e
`dropcore-vacuum-cron-logs` (03:20 UTC, `VACUUM FULL` nas duas tabelas — trava a tabela por
poucos segundos, ACCESS EXCLUSIVE, só atrasa o registro de um cron que termine nesse
instante exato, não afeta a execução do cron em si).

## `fn_seller_dashboard_analytics_30d` — analytics do dashboard do seller sem cap de linha (2026-09-22)

Função `SECURITY DEFINER` (só `service_role`, `REVOKE ALL FROM PUBLIC`,
`web/scripts/add-seller-dashboard-analytics-rpc.sql`) que agrega direto em `pedidos`
(`SUM`/`COUNT`/`GROUP BY`, sem limite de linha) pra alimentar o card "Lucro"/"Receita"/
"Margem" e os KPIs de mês calendário do dashboard do seller (`GET /api/seller/me`).

**Achado ao vivo**: o extrato (`financial_ledger`) que alimentava `GET /api/seller/me` é
buscado com `.limit(200)` (linha 108) — cap correto pra lista visual "Extrato recente",
mas o cálculo antigo de analytics (`analytics30d`, `pedidosMes`/`totalMes`,
`custoMedioPedidosRecentes`) reduzia esse MESMO array de 200 linhas em JavaScript no
front. Qualquer seller com mais de 200 lançamentos no período (ex.: import em lote, ou
seller de alto volume de verdade) tinha Lucro/Receita/Pedidos(mês) subcontados
silenciosamente, sem erro nenhum. Confirmado testando com 683 pedidos importados (seller
de teste): dashboard mostrava R$4.352,38 de lucro quando o real era R$13.444,56.

`GET /api/seller/me` agora chama a RPC (`analytics_30d` na resposta) e usa o resultado
pra: analytics de 30 dias corridos, KPIs de mês calendário (`kpis.pedidos_mes`/
`kpis.total_mes`) e a média de custo por pedido usada em `saldo_alerta` (quantos pedidos
o saldo ainda cobre). O extrato capado em 200 linhas continua existindo só pra lista
visual — não alimenta mais nenhuma conta agregada. Fallback pro cálculo antigo em JS
existe só pro caso raro da RPC falhar (rede/erro), não é o caminho normal.

## `pedidos.marketplace_pack_id` — agrupar pack do Mercado Livre (2026-09-23)

`web/scripts/add-marketplace-pack-id-to-pedidos.sql`: coluna nullable (`text`) + índice
parcial em `(org_id, seller_id, marketplace_pack_id)`. Comprador que leva >1 unidade num
único checkout às vezes gera vários `order_id` separados no ML, todos com o mesmo
`pack_id` e o mesmo `shipping_id` (1 pacote, 1 etiqueta só — confirmado ao vivo com pedido
real da LINA1745173: 3 `order_id`, mesmo `pack_id` **e** mesmo `shipping_id`). Cada
`order_id` continua virando seu próprio `pedidos` (sem merge, sem tocar `pedido_itens`,
sem recálculo de `valor_fornecedor`/`valor_dropcore`/`valor_total`) — a coluna só permite
`web/app/api/seller/pedidos/route.ts` e `web/app/api/fornecedor/pedidos/route.ts`
agruparem na resposta pra tela mostrar 1 card e o fornecedor imprimir/postar 1 vez só, não
3. Gravada em `web/lib/erp/submitSellerErpPedido.ts` (ambos os caminhos de insert),
populada a partir do `pack_id` que `web/lib/mercadoLivrePedidoIngest.ts` já lê do
`/orders/{orderId}` do ML. Escopo só ML direto (`canal_venda = 'mercado_livre'`) — Olist/
Bling não mostraram esse padrão.

## `seller_olist_integrations.olist_sync_locked_until`/`olist_sync_locked_by` — lock de concorrência por seller (2026-09-24)

`web/scripts/add-olist-sync-lock-to-seller-integrations.sql`: 2 colunas nullable
(`timestamptz`, `text`). Evita `olist-sync` (1min), `etiqueta-olist-retry` (15min) e
`olist-sync-precos` (10min) baterem no token Olist do MESMO seller ao mesmo tempo (a Tiny
tem um erro específico pra "excesso de requisições concorrentes", diferente do rate limit
de volume já coberto por `olist_rate_limited_until`/`olistRateLimitCooldown.ts`).
`fornecedor-olist-sync-estoque` fica de fora de propósito — usa token do FORNECEDOR
(`fornecedor_olist_integrations`), bucket diferente. Lock via coluna com TTL, não advisory
lock do Postgres: `supabaseAdmin` fala com o banco via PostgREST (HTTP), então "pegar" e
"soltar" em chamadas separadas não garante a mesma conexão/sessão — premissa que o
`pg_try_advisory_lock`/`pg_advisory_unlock` exige. Lib única:
`web/lib/olistSyncSellerLock.ts` (`tryLockSellerOlistSync`/`releaseSellerOlistSync`),
self-healing (TTL expira sozinho se o release não rodar, ex.: crash no meio do cron).

## `pedidos.sla_prazo_despacho`/`sla_atraso_notificado_em` — SLA de postagem por marketplace (2026-09-24)

`web/scripts/add-sla-despacho-to-pedidos.sql`: 2 colunas nullable (`timestamptz`) + índice
parcial em `(status, sla_prazo_despacho)`. Fase 2 da frente de etiqueta/SLA (pausada em
2026-09-22, retomada depois da ingestão direta do ML existir) — **v1 só notifica, sem
penalidade financeira**. Regra de desenho: o relógio conta a partir da ETIQUETA
DISPONÍVEL (`etiqueta_impressa_em`), nunca da criação do pedido — atraso causado pela
etiqueta demorar (buffer do próprio ML, fila da Olist) não pode virar "culpa do
fornecedor". Fórmulas por `canal_venda` (valores canônicos de `normalizeCanalVenda()`,
`olistTinyApi.ts`) em `web/lib/pedidoSlaDespacho.ts`, confirmadas com o Sr Stark em
2026-09-24 e validadas com casos de teste antes de commitar:
- `mercado_livre`: usa o prazo real que a própria API do ML devolve
  (`estimated_handling_limit`, via `mlBuscarPrevisaoLiberacaoEtiqueta`) — independe de
  etiqueta impressa, busca de novo a cada rodada do `etiqueta-ml-retry` (a data pode mudar
  até a véspera do despacho).
- `shopee`: etiqueta impressa até 13h → despachar no mesmo dia até 23:59 (vale sábado
  também); depois das 13h → dia seguinte até 23:59, pulando domingo (nunca é dia de
  despacho válido).
- `shein`: 24h em dias úteis — equivale a "1 dia útil depois, mesma hora" (sábado, domingo
  e feriado nacional não contam).
- `tiktok_shop`: 2 dias úteis a partir do dia da etiqueta (esse dia não conta como um dos
  2), prazo final 23:59:59 do 2º dia útil seguinte.
- Feriados nacionais calculados programaticamente (fixos + móveis via algoritmo de Páscoa
  de Meeus/Jones/Butcher) — não precisa de lista atualizada ano a ano; cobre só feriados
  NACIONAIS (não estaduais/municipais), limitação conhecida e aceita pra v1.

Gravada em dois pontos: `web/app/api/fornecedor/pedidos/etiquetas-combinadas/route.ts`
(Shopee/Shein/TikTok, no momento em que `etiqueta_impressa_em` é setado) e
`web/lib/etiquetaMlRetry.ts` (ML, a cada rodada do retry). Checada pelo cron
`web/app/api/cron/pedidos-sla-despacho-check/route.ts` (a cada 30 min,
`web/scripts/add-pedidos-sla-despacho-check-cron.sql`) — pedido "enviado" com prazo
vencido e ainda não notificado (`sla_atraso_notificado_em IS NULL`) notifica fornecedor
(`notifyFornecedorSlaAtraso.ts`) + admin (`notifyAdminsSlaAtraso.ts`) e marca
`sla_atraso_notificado_em` (nunca notifica o mesmo pedido 2x). Novos tipos de notificação:
`pedido_sla_atrasado` (fornecedor) e `sla_atraso_admin` (admin) — registrados em
`web/lib/notificationContextFilter.ts` e `web/components/NotificationBell.tsx`.

## `sellers.mensalidade_valor_travado`/`gestores_ia_addon_ativo`/`gestores_ia_addon_ativado_em` — reprecificação Pro + add-on Gestores de IA (2026-09-30)

`web/scripts/add-gestores-ia-addon-e-preco-pro.sql`. Pro sobe de R$147,90 pra R$197,90
(`financial_planos.Pro.valor_seller`); os 5 sellers que já pagavam Pro antes da mudança
ficaram com `mensalidade_valor_travado = 147.90` (grandfathering — `gerarMensalidadesCicloOrg.ts`
usa esse valor no lugar do preço da tabela quando não for `null`). Start não muda
(R$97,90).

`gestores_ia_addon_ativo` é o add-on "Gestores de IA" (Diogo/Andrey/Amanda + futuros
gestores — Ulisses já é liberado de graça só pro Pro, sem precisar do add-on). Preço do
add-on depende do plano base: **+R$700/mês no Start, +R$600/mês no Pro** — os dois casos
chegam no mesmo total (R$797,90), Pro só chega lá com 1 gestor a menos pra pagar porque o
Ulisses já vem incluso. `gestores_ia_addon_ativado_em` é só auditoria/histórico, não entra
em cálculo nenhum.

Start deixou de ter cap de 15 pares produto+cor e ganhou o bloco Desempenho
(receita/custo/margem) que antes era exclusivo do Pro — a única diferença real entre Start
e Pro hoje é o Ulisses de graça.

**Correção 2026-11-08:** o cap de 15 pares produto+cor acima é sobre `web/lib/planos.ts`
(ativação de SKU na org, já neutralizado desde 2026-09-30). Existia um **segundo** teto de
15, paralelo e esquecido na mudança de setembro, em `web/lib/sellerSkuHabilitado.ts`
(`MAX_CORES_HABILITADAS_STARTER`) — controlava quantas cores o **seller** podia ligar pra
venda na API (`seller_skus_habilitados`), e ainda bloqueava sellers Start reais em produção
(ex.: Djulios) com a mensagem "No plano Start você já tem 15 cores habilitadas...". Removido
nesse commit: `assertPodeRegistrarHabilitacao` não checa mais teto, `habilitados_max` das
APIs (`/api/seller/catalogo`, `/api/seller/catalogo/habilitados`) sempre devolve `null`. O
mecanismo de habilitar/desabilitar SKU por cor continua existindo (é seleção do seller do
que sincroniza com o marketplace, não um limite).

**Fim do toggle `seller_skus_habilitados` (2026-11-08, mesmo dia, correção seguinte):**
decisão do Sr Stark — tirar de vez a exigência de habilitar SKU manualmente pra vender,
não só o teto. Toda a trava foi removida:
- `web/lib/sellerSkuHabilitado.ts` **apagado** (`assertSellerPodeVenderSkus`,
  `assertPodeRegistrarHabilitacao`, `isSellerPlanoPro` como gate). `web/app/api/seller/
  catalogo/habilitados/route.ts` **apagado** (POST/DELETE de habilitação não existem mais).
- Pedido não bloqueia mais por "SKU não habilitado" em nenhum dos 5 pontos que checavam
  isso: `createOrderCore.ts`, `/api/org/pedidos`, `/api/org/financial/block-sale`,
  `/api/erp/pedidos`, `submitSellerErpPedido.ts` (2 pontos, criação + reprocessamento de
  bloqueado). Motivo: quando o pedido chega, a venda **já aconteceu** no Mercado Livre —
  essa trave nunca impediu venda nenhuma, só prendia o pedido dentro do DropCore depois do
  dinheiro já estar em jogo.
- As 3 fontes de dado que liam `seller_skus_habilitados` pra saber "o que o seller vende"
  passaram a ler direto `skus` (status `ativo`, filtrado por `org_id`+`fornecedor_id` do
  seller) — todo SKU ativo do fornecedor conta, sem precisar de opt-in:
  `gestorAnunciosSeoDados.buscarSkusSemAnuncio`, `gestorRupturaFulfillmentDados.
  buscarDadosRupturaFulfillment`, `sellerCatalogOlistLoad.loadCatalogSkusForOlistExport`
  (e `/api/seller/catalogo` passou a computar `habilitados_count` como contagem de cores
  distintas entre os SKUs ativos, não mais via join na tabela).
- UI: `CatalogoV2VariacaoRow.tsx` perdeu o switch "Venda na API" (virou pílula estática
  "Ativo"/"—"); `SellerListaGrupoArmazem.tsx` perdeu os itens de menu "Habilitar válidas" /
  "Desabilitar todas"; `seller/produtos/page.tsx` perdeu todo o fluxo de toggle (POST/DELETE,
  estado de loading, hint "sem estoque pra ligar").
- `paiKeySkuHabilitacao` virou `paiKeyDoSku` em `web/lib/skuPaiKey.ts` (só a função de
  agrupar SKU por "pai" sobrou — usada pelo deep-link `/seller/pedidos` → `/seller/produtos`).
- A tabela `seller_skus_habilitados` foi dropada (`web/scripts/drop-seller-skus-habilitados.sql`,
  1.013 linhas, sem FK de nenhuma outra tabela apontando pra ela — confirmado antes de rodar).

**`mensalidade_valor_travado` é o TOTAL final (2026-10-01):** quando preenchido,
`gerarMensalidadesCicloOrg.ts` usa esse valor como a mensalidade inteira do seller — o
add-on (se `gestores_ia_addon_ativo`) **não** soma em cima. Só soma em cima do preço de
tabela do plano quando `mensalidade_valor_travado` é `null`. Motivo: Galileus (conta de
teste do Sr Stark) e Segatto (`e_teste = true`) precisavam do add-on ativo com mensalidade
R$0 — `mensalidade_valor_travado = 0` nos dois. Sem essa mudança, qualquer seller com valor
travado e add-on ativo pagaria base travada + R$600/700 do add-on em cima, mesmo quando o
valor travado já deveria ser o preço final combinado.

**Exceção da exceção — fornecedor extra do CD soma em cima da trava (2026-12-04):** o
"TOTAL final" acima vale pro plano + add-on de IA, mas **não** absorve o adicional de
fornecedor extra do CD (R$49,90 por vínculo além do 1º, `cdFornecedorExtraAddonPrecos.ts`)
— esse é cobrança por volume de operação, não preço de plano. Bug achado 2026-12-04:
Vinz (2 vínculos CD) e Coimbra (3 vínculos) com trava de R$147,90 pagavam só a trava, sem
o extra. Regra desde então em `gerarMensalidadesCicloOrg.ts`: trava > 0 → `valor = trava +
cdExtraValor`; trava = 0 → isenção TOTAL, não soma nem o extra do CD (senão a linha
`pendente` do extra faria o cron de inadimplência bloquear o portal do isento). As 2
mensalidades de 2026-12 já geradas foram corrigidas direto no banco (Vinz R$197,80,
Coimbra R$247,70). A tela `/seller/plano` também passou a exibir a trava (> 0) como preço
do plano do seller, com o breakdown do CD somando em cima dela (`GET /api/seller/me`
devolve `mensalidade_valor_travado`).

## `sellers.plano_ciclo`/`plano_ciclo_carencia_fim`/`plano_desconto_tipo`/`plano_desconto_valor` — ciclo de compromisso + desconto do plano principal (2026-11-02)

`web/scripts/add-seller-plano-ciclo-desconto.sql`. Plano Start/Pro ganha ciclo de
compromisso (`plano_ciclo`: `mensal` | `semestral` | `anual`, default `mensal`) + desconto
manual, definidos só pelo **admin** em `/admin/sellers` (botão "Plano, ciclo e desconto" na
tela de detalhe do seller) — não há escolha self-service de ciclo/desconto pelo seller, só
de plano no onboarding (`PATCH /api/seller/plano`, inalterado).

Ciclo **não muda o valor da parcela** — só define a carência (dias sem cobrança) antes da
1ª mensalidade, mesmo racional do contrato anual do pacote Gestores de IA avulso
(`GESTORES_IA_AVULSO_CONTRATO_ANUAL_CARENCIA_DIAS`): semestral = 30 dias, anual = 60 dias
(`SELLER_PLANO_CICLO_CARENCIA_DIAS` em `web/lib/sellerPlanoCicloDesconto.ts`).
`plano_ciclo_carencia_fim` é a data resolvida (`data_entrada + dias`), calculada uma vez
pela RPC `fn_seller_plano_ciclo_desconto_set` — `gerarMensalidadesCicloOrg.ts` pula a
geração de mensalidade enquanto `hoje <= plano_ciclo_carencia_fim` (seller em ciclo
`mensal`, que é o padrão/legado, nunca é afetado: `carencia_fim` fica sempre `null`).

`plano_desconto_tipo` (`valor` | `percentual`) + `plano_desconto_valor` são ortogonais ao
ciclo — desconto manual do admin sobre `financial_planos.valor_seller`, mesmo cálculo do
pacote Gestores de IA avulso (`calcularValorMensalSellerPlano`, arredonda a 2 casas).
`mensalidade_valor_travado` (grandfathering, acima) continua tendo prioridade quando
preenchido — ignora ciclo e desconto, é o total final travado.

**Upgrade Start→Pro no meio de um ciclo semestral/anual não reinicia a carência** — a RPC
`fn_seller_plano_upgrade_pro_set` só muda `plano` para `Pro`; `plano_ciclo`/
`plano_ciclo_carencia_fim` ficam intocados de propósito, as parcelas restantes do
compromisso passam a cobrar o valor do Pro a partir do próximo ciclo
(`recalcularMensalidadeCicloAtualParaPro`, já existia). Pra isso, o seller em ciclo
semestral/anual precisa confirmar um aceite leve (`plano_ciclo_upgrade_termos_versao`/
`_aceite_em`) antes do upgrade — checkbox em `/seller/plano`, igual padrão de
`credito_termos_versao`/`credito_aceite_em` em `seller_depositos_pix`. O texto aceito
trafega em `seller_depositos_pix.upgrade_termos_versao` (coluna nova, mesma tabela do PIX
de upgrade) até a confirmação do pagamento, quando `upgradeProPixProcessor.ts` grava o
aceite junto com a troca de plano.

**Contrato jurídico fica fora do DropCore** (decisão do Sr Stark, 2026-11-02): o aceite em
tela é só rastro interno de que o seller confirmou a consequência do upgrade — o contrato
formal (PDF/assinatura) é feito por fora, sem integração no sistema.

**Preço travado durante o compromisso (`web/scripts/add-seller-plano-ciclo-valor-travado.sql`,
corretivo do script acima, 2026-11-02):** colunas `plano_ciclo_valor_travado` (numeric) e
`plano_ciclo_compromisso_fim` (date). Decisão do Sr Stark: quem assina semestral/anual não
pode ser pego de surpresa por reajuste de `financial_planos` no meio do compromisso — a RPC
`fn_seller_plano_ciclo_desconto_set` agora também calcula e grava o valor final (tabela +
desconto) no momento em que o admin define/edita o ciclo, travado até
`plano_ciclo_carencia_fim + 6 meses` (semestral) ou `+ 12 meses` (anual)
(`SELLER_PLANO_CICLO_COMPROMISSO_MESES` em `web/lib/sellerPlanoCicloDesconto.ts`, só
referência/documentação — o cálculo real roda em SQL). `gerarMensalidadesCicloOrg.ts` usa
esse valor travado em vez do cálculo ao vivo (tabela + desconto) enquanto
`plano_ciclo_compromisso_fim >= hoje`; depois disso volta a acompanhar `financial_planos`
normalmente, como antes. Precedência final: `mensalidade_valor_travado` (grandfathering
legado, sempre vence) > `plano_ciclo_valor_travado` (dentro do compromisso) > tabela ao vivo
+ desconto. Ciclo mensal nunca grava essas duas colunas (ficam `null`).

Ambas as RPCs são `SECURITY DEFINER`, só `grant execute` pra `service_role` (regra 9 do
CLAUDE.md) — chamadas por `POST /api/org/sellers/[id]/plano-ciclo` (admin) e por
`upgradeProPixProcessor.ts` (confirmação de PIX), nunca `.from("sellers").update(...)`
direto nesses dois fluxos.

## `seller_ai_chat_sessions`/`seller_ai_chat_mensagens` — chat com o Tiago Silva (Gestor Mestre, 2026-09-30)

`web/scripts/create-seller-ai-chat-tiago.sql`. Chat síncrono (Messages API, não Batch) onde o Tiago Silva orquestra os outros gestores via
tool-calling, lendo só `seller_ai_runs` (nunca dispara rodada nova de gestor no meio da
conversa, por custo/latência). Parte do add-on "Gestores de IA" (mesmo gate de
Diogo/Andrey/Amanda — `gestores_ia_addon_ativo`).

**Streaming token-a-token real desde 2026-10-02**
(`app/api/seller/gestores-ia/tiago/chat/route.ts`): cada iteração do loop de tool-calling
usa `client.messages.stream(...)` da SDK oficial, repassando cada delta de texto pro
cliente em tempo real. Corpo da resposta é **NDJSON** (1 evento JSON por linha), não
SSE/`EventSource` — o endpoint é POST com `Authorization` no header, que `EventSource` não
suporta; o client (`SellerGestorTiagoChatPanel.tsx`) lê via `fetch` + `ReadableStream`
manualmente. Eventos: `delta` (texto), `tool_status` (rótulo tipo "Consultando o
Andrey…" enquanto uma tool roda, limpo no próximo delta), `error`, `done` (fecha a rodada,
dispara a gravação da mensagem/orçamento no banco). Texto que o modelo solta antes de
decidir chamar uma tool já estream normal (não é tudo-ou-nada por iteração).

- `seller_ai_chat_sessions` (id, seller_id, org_id, titulo, criado_em, atualizado_em) e
  `seller_ai_chat_mensagens` (id, session_id, role, content, tokens_input, tokens_output,
  criado_em) — deny-all, RPC-only, mesmo padrão de `seller_ai_runs`.
- Orçamento mensal (reserva-e-concilia) **não usa `api_rate_limits`** — essa tabela tem
  `CHECK` travando `key_type` em `'ip'/'api_key'` e nenhum índice único pra upsert, não serve
  pra isso. Em vez de criar tabela nova, 2 colunas direto em `sellers`:
  `gestor_mestre_chat_custo_mes` (numeric, R$ gasto no mês corrente) e
  `gestor_mestre_chat_mes_ref` (date, zera o contador quando o mês muda). Controlado em
  **reais**, não tokens brutos (input/output da Anthropic têm preço bem diferente).
- RPCs: `fn_seller_ai_chat_historico` (1 função só pra tela: sessões + mensagens da ativa),
  `fn_seller_ai_chat_criar_sessao`, `fn_seller_ai_chat_gravar_mensagem`,
  `fn_seller_ai_chat_orcamento_reservar`/`_conciliar`/`_status` — **as 6 são
  `service_role`-only** (só o backend chama, já autenticou o seller via
  `getSellerFromToken` antes). Nenhuma checa `auth.uid()` por dentro — diferente de
  `fn_seller_ai_runs_list` (pensada pro browser chamar direto), aqui é sempre o servidor,
  e `auth.uid()` vem sempre `null` em chamada por `service_role` (achado real no mesmo dia,
  quebrava a checagem se deixasse).
- **Achado de segurança no mesmo dia** (ver seção "`revoke from public` não basta" no topo
  deste arquivo): todas as 6 estavam executáveis por `anon`/`authenticated` até eu revogar
  explícito desses 2 roles — não só de `public`.
- Teto: R$120/mês por seller (custo real, banco pela margem do add-on R$600/700) — decisão
  confirmada 2026-09-30, ver [[project_gestores_ia_chat_elite_pendente]].
- **Bloqueio DIÁRIO real (2026-09-30, mesmo dia, sessão seguinte):** além do teto mensal
  acima (rede de segurança), o chat bloqueia de verdade quando o gasto de hoje atinge
  `TETO_CHAT_TIAGO_REAIS_DIA` (R$4 = R$120/30) — calculado por agregação read-only em cima
  de `seller_ai_chat_mensagens` (`gestorTiagoChatOrcamentoDia.ts`), sem coluna/contador novo
  (o corte por data BRT já é o reset). Tela mostra % + tokens equivalentes (não R$), com
  "Redefine às 00:00" — nunca mostra o valor em dinheiro gasto (só o teto mensal antigo
  mostrava R$, isso foi removido da UI por pedido explícito, a trava em si continua real).
- **Crédito extra do chat via PIX** (`web/scripts/add-credito-extra-chat-tiago.sql`):
  2 colunas novas em `sellers` — `gestor_mestre_chat_credito_extra_reais` (numeric, R$ de
  uso liberado) e `gestor_mestre_chat_credito_extra_dia_ref` (date, expira se não for hoje
  em BRT — não acumula pro dia seguinte). Reaproveita `seller_depositos_pix` (mesmo padrão
  do add-on "Gestores de IA", sem tabela nova): `referencia = CREDITO_CHAT_IA`,
  `external_reference = chatia-{id}`. 2 pacotes fixos com margem de 100%: pago R$10 →
  libera R$5; pago R$20 → libera R$10 (`web/lib/creditoChatIaPixProcessor.ts`,
  `PACOTES_CREDITO_CHAT_IA`). Processor plugado em 2 lugares — esquecer um dos dois quebra
  o fluxo local/produção silenciosamente:
  1. Webhook do Mercado Pago (`app/api/webhooks/mercadopago/route.ts`), branch do prefixo
     `chatia-`.
  2. **`lib/depositoPixMercadoPagoSync.ts`** (fallback de sync manual/local, usado pelo botão
     de polling quando o webhook não alcança `localhost`) — tem um `if/else` explícito por
     tipo de depósito; sem branch próprio pro `CREDITO_CHAT_IA` ele caía no `else` genérico
     e creditava **saldo de pedido** em vez do crédito do chat (bug real encontrado e
     corrigido na mesma sessão, antes de qualquer teste ao vivo).

## `seller_mercadolivre_integrations.linked_seller_id` — 2 sellers compartilhando 1 conexão ML (2026-10-01)

`web/scripts/add-linked-seller-mercadolivre-integrations.sql`. Caso de uso: Galileus e
Segatto são as 2 contas de demonstração internas do Sr Stark — Galileus já estava
conectada na conta ML real "Djulios"; a Segatto precisava ver dado da mesma conta sem ter
uma conexão OAuth própria.

`ml_user_id` é `UNIQUE` e o `refresh_token` do Mercado Livre é de uso único (renovar
invalida o anterior) — duplicar o token em 2 linhas quebraria uma das duas assim que a
outra renovasse. Em vez disso, a linha "secundária" (Segatto) fica com
`ml_user_id`/tokens **sempre `null`** e só preenche `linked_seller_id` apontando pra linha
"dona" de verdade (Galileus). `getValidMercadoLivreAccessToken` (`mercadoLivreApiClient.ts`)
segue esse link antes de ler/renovar — nunca duplica token, 1 nível só (sem encadear
link→link). `GET /api/seller/mercadolivre` também resolve o link pra mostrar o status real
(ml_user_id/validade) da linha dona, não da própria linha vazia.

Efeito colateral aceito de propósito: ação "aplicar" disparada do painel da Segatto escreve
na mesma conta ML real que o Galileus usa — não é espelho isolado, as duas são contas de
teste internas, sem seller de verdade nos dois lados. Webhook em tempo real (pergunta/
reclamação) só dispara pelo `ml_user_id` de verdade (Galileus) — a Segatto recebe a mesma
atualização via cron diário/botão manual, não instantânea.

**Pedido novo NÃO ingere pra Segatto** — `lib/mercadoLivrePedidosReconciliacao.ts` pula
toda linha de `seller_mercadolivre_integrations` com `ml_user_id` nulo (`if
(!integ.ml_user_id) continue`), e a da Segatto é exatamente essa. Pedido real da conta
"Djulios" só é importado pelo Galileus (que já tinha 32 pedidos reais via fornecedor
**Consenso** antes dessa mudança — inverter a posse do `ml_user_id` pra Segatto quebraria
esse fluxo real e ativo; por isso não foi essa a escolha). Ver próxima seção pra como a
Segatto ganha pedido novo sem depender do ML real.

## `cron/segatto-pedido-demo` — pedido fictício novo periódico pra conta demo (2026-10-01)

`web/lib/segattoPedidoDemo.ts` + job `dropcore-segatto-pedido-demo` em
`web/scripts/supabase-cron-jobs.sql`. A Segatto
é a conta usada pra mostrar pra possíveis sellers como o DropCore funciona — precisava
continuar parecendo "viva" (pedido novo chegando) sem depender de venda real nenhuma e sem
duplicar o pedido real que já entra pelo Galileus (ver seção anterior).

Cron a cada 3h (`dropcore-segatto-pedido-demo`) chama `gerarPedidoDemoSegatto()`: sorteia 1
SKU ativo real do fornecedor Djulios, monta 1 pedido com comprador fictício (nome/cidade
aleatórios de uma lista curta) e `status: "enviado"`, sempre `e_teste = true`. De propósito
**não** reusa `submitSellerErpPedido` (lib/erp/submitSellerErpPedido.ts) — aquele fluxo
debitaria estoque real do catálogo da Djulios e dispararia webhook/notificação real pro
fornecedor, o que não pode acontecer aqui. Também não grava `financial_ledger` — o pedido
fica visível pro fornecedor sem mexer no saldo fictício da Segatto.

## Gestores de IA avulso (standalone, fora do hub) — reaberto 2026-10-04

Produto novo: pacote "Calculadora + Gestores de IA" (R$797,90/mês, só por convite, mesmo
fluxo de `calculadora_invites`) pra qualquer seller do Mercado Livre, **sem precisar virar
seller/fornecedor do hub**. Calculadora sozinha continua existindo à parte (R$14,99/mês,
`calculadora_assinantes.inclui_gestores_ia = false`).

**Decisão de arquitetura (2026-10-04): isolamento total de `sellers`/`skus`/`pedidos`** —
descartada a alternativa de dar um `sellers` row "fake" pro assinante avulso (seria mais
rápido, reaproveitaria os gestores do hub quase sem mexer, mas o Sr Stark rejeitou
explicitamente por risco de contaminar relatório/MRR do hub). Lógica de julgamento de cada
gestor (prompt, scoring) é compartilhada com o hub; só a camada de busca/gravação de dado é
100% separada, batendo direto na API do Mercado Livre (nunca em dado sincronizado do hub).

**Gestores inclusos:** Andrey (Anúncios & SEO), Amanda (Reputação & Atendimento), Ulisses
(Ads — assinante digita o próprio custo/taxa, sem `skus.custo_base`) e Tiago Silva (Gestor
Mestre/chat). **Diogo fica de fora por enquanto** — depende de estoque/venda interna
(Olist/Bling/fornecedor) que o assinante avulso não tem; entraria só com uma fonte
alternativa via `available_quantity` do ML + agregação de `/orders/search`, mais trabalho e
menos preciso — adiado de propósito, não esquecido.

**Schema aplicado em 2026-10-04**
(`web/scripts/create-calculadora-assinante-gestores-ia-avulso.sql`):
- `calculadora_assinantes` ganhou `inclui_gestores_ia`, `gestores_custo_mes`,
  `gestores_limite_mes` (começa em 120), `gestores_mes_ref`, `anthropic_api_key_encriptada`,
  `anthropic_api_key_configurada_em`.
- `calculadora_assinante_mercadolivre_integrations` (nova, deny-all) — conexão OAuth do ML
  presa em `assinante_id`, nunca em `seller_id`.
- `calculadora_assinante_ai_runs` (nova, deny-all) — resultado de cada rodada, `gestor in
  ('anuncios_seo', 'reputacao_atendimento', 'ads', 'gestor_mestre')`.
- `calculadora_recebimentos` ganhou `tipo` (`'renovacao'` | `'credito_extra_gestores'`) —
  reaproveitada pro histórico de crédito extra em vez de criar tabela nova.

**Orçamento de IA — corrigido 2026-10-06 pra bater 1:1 com o padrão do chat do Tiago Silva
do hub:** teto é **diário** (R$4 = R$120/30, `TETO_AVULSO_REAIS_DIA` em
`lib/ai/gestorAvulsoOrcamento.ts`, reaproveita `TETO_CHAT_TIAGO_REAIS_DIA` do hub como fonte
única do número), não mensal acumulado — bloqueia quando o gasto real de hoje atinge o teto,
libera de novo à meia-noite (BRT). Calculado por **agregação read-only** a partir de
`calculadora_assinante_ai_runs.tokens_input`/`tokens_output` (colunas adicionadas em
`web/scripts/add-tokens-calculadora-assinante-ai-runs.sql`) desde a meia-noite BRT — sem
acumulador separado, sem risco de drift. Compartilhado entre **todos** os gestores avulso
(hoje só o Andrey; Amanda/Ulisses/Tiago entram no mesmo pote quando forem construídos),
igual o hub compartilha entre chat + os 4 gestores diários. Primeira versão (mensal, via
`gestores_custo_mes`/`gestores_limite_mes`) ficou sem uso — colunas continuam na tabela
(sem necessidade de dropar), mas o código não escreve mais nelas.

**BYOK opcional**: se o assinante configurar a própria chave Anthropic
(`anthropic_api_key_encriptada`, criptografia AES-256-GCM própria — replicar
`lib/sellerErpSecretBox.ts`, mas com chave de ambiente separada da do ERP, não reaproveitar a
mesma por isolamento), o teto diário não vale e a rodada não grava tokens (não é custo do
DropCore) — gasto sai 100% da chave dele, sem limite.

**`web_search_requests` (2026-10-07, `web/scripts/add-web-search-requests-calculadora-assinante-ai-runs.sql`)**:
coluna nova em `calculadora_assinante_ai_runs` — "Ideias pra anúncio novo" (Andrey avulso)
ganhou a ferramenta `web_search` nativa da Anthropic (pesquisa real antes de sugerir
título/modelo/ocasiões/estilos, em vez de só vocabulário técnico do ML/conhecimento de
treino). Busca web é cobrada **separado** dos tokens (US$10/1.000 buscas,
`calcularCustoReaisWebSearch` em `lib/ai/gestorTiagoChatCusto.ts`) — `gastoAvulsoHojeReais`
soma esse custo junto com tokens pra bater o orçamento diário real. Contagem real vem de
`message.usage.server_tool_use.web_search_requests` (nunca estimada). BYOK grava `null`
igual tokens (gasto não é do DropCore).

**Ainda não construído:** Tiago avulso, fluxo de compra de crédito extra (o diário que
estourou só libera de novo à meia-noite, sem opção de pagar pra liberar mais cedo ainda). Ver
memória de projeto "Gestores de IA avulso (standalone)" pro estado mais atualizado da
decisão/construção.

### Ulisses avulso (Ads & Preço) construído — 2026-10-07, v1 enxuto (RPC, 1º uso real no projeto)

Escopo v1 combinado com o Sr Stark — bem menor que o hub (`gestorAdsDados.ts`, 950+ linhas
com gasto real de Ads, afiliado, cupom, classificação de campanha): **só margem** (preço −
custo digitado − frete real − comissão − imposto − perda). Sem Ads/afiliado/cupom/campanha —
fica pra v2, depois de validar o core. 100% código, zero chamada à Anthropic (mesma decisão
do hub 2026-09-07: margem atual vs. mínima/máxima é comparação de número).

**Diferença estrutural vs. hub:** avulso não tem `skus.custo_base` (sem catálogo de
fornecedor) — o assinante digita o custo manualmente por anúncio/família, tela própria
(`/seller/gestores-ia-avulso/ulisses/custos`).

**Primeiro uso real de RPC (`security definer`) no produto avulso** — decisão explícita do Sr
Stark depois de uma conversa longa sobre RLS/RPC/organização (não é consistência técnica
forçada: confirmado que nenhum lugar do sistema, nem o hub, chama RPC direto do navegador —
`fn_seller_ulisses_preferencias_get/upsert` do hub existe mas nunca é usada, o wizard do hub
usa `.from()` via rota igual o resto. RPC aqui é só a ROTA chamando `supabaseAdmin.rpc(...)`
em vez de `.from()`, pelo motivo "fica organizado" do Sr Stark, não por ganho de
segurança/performance — os dois são igualmente seguros, RLS sempre ligada nos dois). Não
confere `auth.uid()` por dentro da função (confia em quem chamou, que já validou via
`getAssinanteFromToken`) — por isso as funções são `revoke all from public` + `grant execute
to service_role` só, mesmo padrão de `rpc_debitar_estoque_sku` (nunca `grant ... to
authenticated`, isso abriria a função pra qualquer usuário logado chamar com `assinante_id`
de outra pessoa).

- `calculadora_assinante_ulisses_preferencias` (margem mínima/máxima, imposto, perda) e
  `calculadora_assinante_ulisses_custos` (chave = item_id/family_id do ML → custo) — ambas
  deny-all, acesso só via RPC:
  `fn_gestores_ia_avulso_ulisses_preferencias_get/upsert`,
  `fn_gestores_ia_avulso_ulisses_custos_list`, `_custo_upsert`, `_custo_delete`.
- `lib/ai/gestorAdsDadosAvulso.ts` — reaproveita `calcularMargemRealizada`
  (`lib/margemCalculo.ts`) e `calcularPrecoMinimoSeguro` (exportada de `gestorAdsDados.ts`
  pro hub) — mesmas fórmulas, zero duplicação. Catálogo agrupado por família (mesma
  convenção do Andrey), diagnóstico `sem_custo | margem_abaixo_minima | margem_saudavel |
  margem_acima_maxima`.
- `lib/ai/gestorAvulsoUlissesRodar.ts` — cooldown 6h, sem orçamento/BYOK (zero custo de IA).
- Rotas: `GET /api/gestores-ia-avulso/ulisses` (status), `POST .../rodar`, `GET/POST
  .../preferencias` (wizard), `GET/POST/DELETE .../custos` (catálogo + custo por item).
- Cron `gestores-ia-avulso-ulisses` (`30 8 * * *`, síncrono, mesmo padrão do cron do
  Andrey/Amanda antes do batch).
- Telas: `/seller/gestores-ia-avulso/ulisses` (wizard + resultado, reaproveita
  `SellerGestorRunShell`) e `/seller/gestores-ia-avulso/ulisses/custos` (digitar custo por
  anúncio, separa "sem custo" de "já cadastrados"). Portal (`/seller/gestores-ia-avulso`)
  ganhou o card de link + status real no escritório 3D.

**Aplicar promoção de verdade — porte do hub, 2026-10-16.** O hub já tinha essa feature
inteira testada contra conta real (ago/set 2026); o avulso só tinha o diagnóstico (detectar
desconto ativo), sem a ação de aplicar, decisão deliberada de v1 ("fica pra v2" no comentário
original). Entrega:
- `app/api/gestores-ia-avulso/ulisses/aplicar-promocao-lote/route.ts` — réplica do
  `.../seller/gestores-ia/ulisses-aplicar-promocao-lote`, mesmas funções do ML
  (`mlBuscarLimitesPromocaoPrecoDesconto`/`mlCriarPromocaoPrecoDesconto`), token avulso
  (`getValidMercadoLivreAvulsoAccessToken`), sem auditoria em tabela (avulso não tem
  `seller_ai_acoes`).
- `SkuResultadoAdsAvulso` ganhou `membros: {item_id, titulo}[]` (todos os anúncios da
  família, não só o representante — aplica a promoção em todos, mesmo cuidado do botão de
  pausar do Estoque) e `risco_ruptura_estoque` (lido da última rodada do Estoque avulso via
  `fn_gestores_ia_avulso_ai_runs_recentes` com `p_gestor: "estoque"`, mesma chave de
  família — avisa sem bloquear quando o SKU está em risco alto de ruptura).
- Tela: nova seção "Sem promoção ativa — pode entrar sem furar a margem" na aba Promoções,
  com botão que cria a promoção (preço editável, trava de confirmação se furar o piso —
  mesma UX do hub).
- **Fora de escopo de propósito (v2 futuro)**: estimar lucro "mais unidades × menos margem"
  (o hub nunca modelou isso, só margem vs. piso) e calendário de datas fortes com
  antecedência (sem dado de calendário real).

**Retrofit da leitura do resto do avulso pra RPC (mesmo dia, pedido explícito do Sr Stark de
"organizar" o avulso em partes):** 3 funções novas —
`fn_gestores_ia_avulso_ai_runs_recentes(p_assinante_id, p_gestor, p_limit)` (genérica,
substitui o `.from("calculadora_assinante_ai_runs").select()...` que cada rota de status
fazia), `fn_gestores_ia_avulso_ml_status_get(p_assinante_id)` (devolve a linha inteira de
`...mercadolivre_integrations`, inclusive token — só roda no servidor, nunca serializado pro
front) e `fn_gestores_ia_avulso_byok_anthropic_configurado(p_assinante_id)` (boolean puro, sem
decriptar nada). Aplicadas em `andrey/route.ts`, `amanda/route.ts`, `ulisses/route.ts`,
`mercadolivre/route.ts` (GET), `byok/route.ts` (GET) **e também a checagem "ML conectado?"
nos 3 `rodar/route.ts`** (Andrey/Amanda/Ulisses — mesma leitura simples de `ml_user_id` antes
de rodar, achada numa auditoria pedida pelo Sr Stark depois do retrofit inicial, confirmada
com grep que não sobrou nenhuma ocorrência igual no resto do código). **Escopo deliberadamente só leitura
de status pra UI** — gravação de rodada nova (`rodarAndreyAvulsoParaAssinante` etc.), conectar/
desconectar ML, salvar/testar chave BYOK, cooldown check interno e `gastoAvulsoHojeReais`
continuam em `.from()`, não entraram nesse retrofit (mexem com token real/criptografia ou são
cálculo de agregação, risco maior pra reescrever sem necessidade concreta).

### Margem — piso de preço formal no Ulisses avulso, 2026-10-16 (último item do roadmap do doc de 13 gestores)

Fórmula do doc externo: `piso = (custo + embalagem + custo Full + devolução esperada) ÷
(1 − comissão% − imposto% − margem mínima% − ACOS alvo%)`, substituindo o
`calcularPrecoMinimoSeguro` antigo (que só considerava custo+frete real, sem embalagem/Full/
devolução/ACOS).

**Achado importante antes de codar**: `embalagem_brl`/`custo_full_brl` já existiam em
`calculadora_assinante_ulisses_preferencias` desde `add-embalagem-custo-full-ulisses-
preferencias.sql` (2026-10-11) — mas **nenhum código lia ou escrevia esses 2 campos**, ficaram
órfãos (banco pronto, UI/lógica nunca ligada). Esta entrega termina isso, em vez de criar
campo novo duplicado.

- `web/scripts/add-devolucao-acos-ulisses-preferencias-avulso.sql` — 3 colunas novas na mesma
  tabela (`devolucao_taxa_pct`, `devolucao_custo_brl`, `acos_alvo_pct`, todas `numeric not
  null default 0`) + `fn_gestores_ia_avulso_ulisses_preferencias_upsert` recriada com os 3
  parâmetros novos (drop+create, mudança de assinatura). `_get` não precisou de alteração
  (`RETURNS calculadora_assinante_ulisses_preferencias` + `select *` acompanha coluna nova da
  tabela automaticamente). `revoke all from public/anon/authenticated` + `grant execute to
  service_role`, conferido via `information_schema.routine_privileges` depois de aplicar.
- `web/lib/margemCalculo.ts` — `calcularPrecoPisoFormal()` nova, convergindo por ponto fixo
  (`custoOperacionalPorPreco(precoCandidato)` como função injetada, até 20 iterações ou
  `null`) — existe pra suportar uma tabela real de faixa de custo operacional do ML no
  futuro, mas hoje `gestorAdsDadosAvulso.ts` passa uma função constante (frete real já
  buscado da API, igual sempre foi) porque a API do ML **não simula custo/frete pra um preço
  candidato hipotético** — só devolve o custo real do preço publicado hoje. Documentado como
  aproximação, não precisão inventada (mesma régua do resto do roadmap).
- `web/lib/ai/gestorAdsDadosAvulso.ts` — `UlissesPreferenciasAvulso` ganhou os 5 campos
  (embalagemBrl/custoFullBrl/devolucaoTaxaPct/devolucaoCustoBrl/acosAlvoPct); troca
  `calcularPrecoMinimoSeguro` (import do hub) por `calcularPrecoPisoFormal`.
- `components/seller/SellerGestorUlissesWizard.tsx` — **compartilhado com o hub**
  (`endpoint` prop já diferenciava tabela); ganhou prop nova `avulso?: boolean` (default
  `false`) pra só mostrar/enviar os 5 campos novos no avulso, sem mudar nada do hub (hub não
  passa essa prop, zero campo novo no body, comportamento idêntico a antes). Seção "Piso de
  preço avançado" fica atrás de um toggle fechado por padrão, pra não poluir o wizard simples.
- **Bug pré-existente achado e corrigido no caminho** (não causado por esta entrega, mas no
  mesmo arquivo): `app/api/gestores-ia-avulso/ulisses/preferencias/route.ts` devolvia o
  objeto de preferências em camelCase (saída de `buscarPreferenciasUlissesAvulso`) enquanto
  o wizard sempre esperou snake_case (`UlissesPreferenciasForm`) — ao editar preferência já
  salva, os campos apareciam em branco. Corrigido com um mapper `paraFormSnakeCase()` na
  borda da rota (GET e POST), sem mudar a representação interna (camelCase) do resto do lib.
- `app/seller/gestores-ia-avulso/ulisses/page.tsx` — texto do "preço mínimo seguro" atualizado
  pra deixar claro que já conta embalagem/Full/devolução/ACOS quando configurados.

**Fecha o roadmap completo de absorção do doc "13 Gestores de IA pra Mercado Livre"** — ver
também a memória `project_doc_13_gestores_absorcao_avulso` (Estoque, SAC, ADS, Anúncio, Gestor
já fechados antes deste item).

### Amanda avulsa (Reputação & Atendimento) construída — 2026-10-07

Mesmo princípio dos outros: lógica de julgamento compartilhada com o hub
(`lib/ai/gestorReputacaoAtendimentoDados.ts`, que ganhou `export` em `buscarPerguntasContexto`,
`classificarReputacao`, `responderPerguntasComIA` e no tipo `PerguntaRespostaIA` pra virar
reaproveitável), busca de dado 100% isolada via API do ML.

- `lib/ai/gestorReputacaoAtendimentoDadosAvulso.ts` — `buscarDadosReputacaoAtendimentoAvulso`
  (reputação + perguntas pendentes via `getValidMercadoLivreAvulsoAccessToken`) e
  `montarResultadoReputacaoAtendimentoAvulso`. **Sem cruzamento com atraso de postagem do
  fornecedor** (`fornecedoresAtraso` sempre `[]`) — essa sinergia depende de
  `pedido_eventos`/`fornecedores`, exclusivos do hub; o avulso não tem fornecedor vinculado.
- **Sem Batch API**, igual a decisão do hub de 2026-09-07 pra esse gestor: diagnóstico de
  reputação é código puro (zero custo), só chama a Anthropic quando há pergunta pendente de
  verdade — não compensa a complexidade de batch assíncrono (até 24h) pra uma chamada rara.
  `lib/ai/gestorAvulsoAmandaRodar.ts` (cooldown 6h, reaproveitado pelo botão manual e pelo
  cron) busca os dados primeiro (grátis) e só decide gastar com IA (chave da casa, respeitando
  orçamento diário, ou BYOK) se `perguntas.length > 0` — erro na resposta a pergunta nunca
  derruba o diagnóstico (try/catch isolado).
- Rotas: `GET /api/gestores-ia-avulso/amanda` (status + uso diário), `POST
  .../amanda/rodar` (clique manual), `POST .../amanda/aplicar-resposta-pergunta` (responde de
  verdade no ML via `mlResponderPergunta` — mesmo padrão do hub
  `app/api/seller/gestores-ia/aplicar-resposta-pergunta`, sem a auditoria em
  `seller_ai_acoes`, que é tabela só do hub).
- Cron `app/api/cron/gestores-ia-avulso-amanda/route.ts` (síncrono, itera assinantes, mesmo
  padrão do cron do Andrey antes do batch) — schedule em
  `web/scripts/add-cron-gestores-ia-avulso-amanda.sql` (`15 8 * * *`, não competir com os
  outros crons de gestores), **ainda não aplicado** (aguardando aprovação, é infra).
- **Termômetro previsto de reputação (2026-10-16)** — item do doc externo "13 Gestores de IA
  pra ML" absorvido (ver [[project_doc_13_gestores_absorcao_avulso]]). A API do ML só devolve
  reputação agregada por conta inteira (sem mediação separada, sem SKU, sem limite de cor) —
  por isso o que entrou foi só o que tem dado real: `calcularTendenciaReputacaoAvulso`
  (`gestorReputacaoAtendimentoDadosAvulso.ts`) extrapola linearmente (mínimos quadrados) as 3
  taxas a partir do histórico de rodadas já salvo em `calculadora_assinante_ai_runs` (RPC
  genérica `fn_gestores_ia_avulso_ai_runs_recentes` com `p_limit=30`, zero banco novo, zero
  chamada nova à API do ML), projetando 7/30 dias. `null` com menos de 2 rodadas com resultado
  válido — nunca inventa número. Campo novo e opcional `tendencia?` em
  `ResultadoReputacaoAtendimentoEnriquecido` (`gestorReputacaoAtendimentoDados.ts`, tipo
  compartilhado com o hub) — hub nunca preenche, não afetado. Exibido em
  `SellerGestorReputacaoAtendimentoPanel.tsx` como linha de texto simples (sem caixa), igual o
  SKILL `dropcore-gestores-ia` pede pra sinal secundário. **Ficou de fora de propósito**:
  ranking de SKU que mais prejudica reputação e "quantos eventos faltam pra sair do verde" —
  exigiriam API do ML não testada / hardcodar limite de cor que não vem da API.
- Tela `app/seller/gestores-ia-avulso/amanda/page.tsx` — reaproveita `SellerGestorRunShell`
  (mesmo componente do Andrey/hub) e os mesmos badges/cards do painel do hub
  (`SellerGestorReputacaoAtendimentoPanel.tsx`), sem o bloco de fornecedor-atraso e sem
  `DisputasParaFoto` (feature de disputa com foto depende de `seller_ai_disputas_fornecedor`,
  tabela do hub). Portal (`/seller/gestores-ia-avulso`) ganhou o card de link + status real no
  escritório 3D (`statusAmanda`), substituindo o placeholder "Em breve".
- **Gate de maturidade/aplicar automático não existe** — mesma régua do Andrey, só sugestão;
  o assinante revisa (pode editar o texto) e confirma antes de enviar pro comprador de
  verdade.

**Cron diário do Andrey avulso (2026-10-07, `web/scripts/add-cron-gestores-ia-avulso-andrey.sql`)**:
antes dessa data o diagnóstico principal do Andrey avulso só rodava via clique manual
("Rodar de novo agora") — nenhum cron cobria `calculadora_assinantes` (os crons
`gestores-ia-submeter`/`gestores-ia-resultado` existentes são só do hub, filtrados "por
seller"). Job `gestores-ia-avulso-andrey` (`cron.schedule`, `0 8 * * *` = 05:00 BRT) chama
`/api/cron/gestores-ia-avulso-andrey`. **Substituído no mesmo dia pelo caminho em batch** —
ver seção seguinte; o botão manual continua usando `rodarAndreyAvulsoParaAssinante` direto.

### Batch API (desconto 50%) no cron do Andrey avulso, inclusive BYOK — 2026-10-07

Bug achado pelo Sr Stark testando o botão "Rodar de novo agora": `foraDoCooldownAndreyAvulso`
(cooldown de 6h) não pulava as linhas de "Ideias pra anúncio novo" (`resultado.tipo ===
"ideias_produto_novo"`, grava no mesmo `gestor: "anuncios_seo"` só pra contar orçamento) —
testar essa feature bloqueava o botão do diagnóstico de verdade mesmo sem nenhuma rodada real
ter rodado ("ainda não processamos sua loja" + "aguarde pra rodar de novo" ao mesmo tempo).
Corrigido em `lib/ai/gestorAvulsoAndreyRodar.ts` (`foraDoCooldownAndreyAvulso`, extraída da
função de rodar, reaproveitada pelo batch submit também).

Investigando o custo (~R$0,59/rodada no caminho síncrono vs. ~R$0,27/rodada do hub via
Batch API), achado que **o cron do Andrey avulso nunca usou Batch API** — só o botão manual
precisa de resposta síncrona, mas o cron (que ninguém está esperando na tela) também rodava
síncrono, pagando preço cheio à toa. Corrigido:

- `calculadora_assinante_ai_runs` ganhou `batch_id text`
  (`web/scripts/add-batch-id-calculadora-assinante-ai-runs.sql`, aplicada).
- `lib/ai/gestorAnunciosSeoDadosAvulso.ts` ganhou `montarRequestAnunciosSeoAvulso` (monta os
  params da Anthropic, mesmo formato do `montarRequestAnunciosSeo` do hub).
- `lib/ai/gestorAvulsoBatchSubmit.ts` (cron A) — assinante **com a chave da casa**: entra
  num batch único (`client.messages.batches.create`), grava `status: "pendente"` +
  `batch_id`. Assinante **BYOK**: ganha os 50% também, só que num **batch próprio** (1
  request, criado com a `Anthropic` client da chave dele) — Batch API é por client/chave, não
  dá pra misturar a chave da casa com a de um assinante na mesma submissão.
- `lib/ai/gestorAvulsoBatchResultado.ts` (cron B) — confere os `batch_id` pendentes; resolve
  por `assinante_id` se o batch é da casa ou de uma chave BYOK (consulta
  `calculadora_assinantes.anthropic_api_key_encriptada`) e usa o client certo pra
  `retrieve`/`results` (a Anthropic só deixa ler um batch com a mesma chave que criou).
  BYOK não grava `tokens_input`/`tokens_output` (mesmo princípio do caminho síncrono).
- `app/api/cron/gestores-ia-avulso-andrey/route.ts` agora só chama `submeterAndreyAvulsoDiario`
  (não lê resultado). Rota nova `app/api/cron/gestores-ia-avulso-andrey-resultado/route.ts`
  chama `processarAndreyAvulsoBatchesPendentes` — cron novo
  (`gestores-ia-avulso-andrey-resultado`, `*/15 * * * *`,
  `web/scripts/add-cron-gestores-ia-avulso-andrey-resultado.sql`, aplicada), mesmo padrão do
  cron B do hub (`dropcore-gestores-ia-resultado`).

**Conexão BYOK agora funciona de ponta a ponta (2026-10-07)**: antes só existia a coluna
(`anthropic_api_key_encriptada`) e a leitura — nenhuma tela deixava o assinante cadastrar a
própria chave. `app/api/gestores-ia-avulso/byok/route.ts` (GET status / POST salva / DELETE
remove) — no POST, a chave é **testada de verdade** (1 chamada mínima, `max_tokens: 1`) antes
de criptografar (`encryptCalculadoraAssinanteSecret`) e gravar, pra nunca salvar chave
inválida/revogada em silêncio. Card novo em
`app/seller/gestores-ia-avulso/integracoes/page.tsx` (input + salvar/remover). Nunca devolve
a chave em texto puro pro front, nem na GET.

**Andrey construído 2026-10-06** — `lib/ai/gestorAnunciosSeoDadosAvulso.ts` (dado via API do
ML, mesma lógica de julgamento do hub, `tabelaMedidasFaltando` sempre `false` por não ter
`produto_tabela_medidas`), rota síncrona `app/api/gestores-ia-avulso/andrey/rodar` (cooldown
6h, sem Batch API), tela `/seller/gestores-ia-avulso/andrey`. V1 é só diagnóstico — sem botão
de aplicar título/descrição/característica direto no Mercado Livre (assinante copia e cola
manual), fora de escopo por enquanto.

### Conexão Mercado Livre do assinante avulso — construído 2026-10-05, app próprio

**App do Mercado Livre PRÓPRIO do avulso, não reaproveita o app do hub** (decisão explícita
de segurança 2026-10-05: vazamento/abuso de um não afeta o outro, rate limit separado,
escopo mínimo — esse app só pede leitura, o do hub tem leitura e escrita). Credenciais em
`GESTORES_IA_AVULSO_MERCADOLIVRE_CLIENT_ID`/`GESTORES_IA_AVULSO_MERCADOLIVRE_CLIENT_SECRET`
(ainda não configuradas no ambiente — aguardando o Sr Stark cadastrar o app no DevCenter).
`redirect_uri` fixo: `/seller/gestores-ia-avulso/conectar-ml`.

- `lib/mercadoLivreOAuthAvulso.ts` — cópia isolada de `mercadoLivreOAuth.ts` (não reaproveita
  o arquivo do hub, mesmo princípio de isolamento), só muda as env vars e o redirect_uri.
- `lib/calculadoraAssinanteSecretBox.ts` — criptografia AES-256-GCM do token ML (e, no
  futuro, da chave BYOK Anthropic) do assinante avulso, com chave de ambiente PRÓPRIA
  (`CALCULADORA_ASSINANTE_CREDENTIALS_KEY`, ainda não configurada) — nunca reaproveita
  `SELLER_ERP_CREDENTIALS_KEY` do hub, nem a chave de criptografia é compartilhada.
- `lib/calculadoraAssinanteSessionAuth.ts` (`getAssinanteFromToken`) — mesmo padrão de
  `sellerSessionAuth.ts`, mas pra `calculadora_assinantes`.
- `lib/mercadoLivreAvulsoToken.ts` (`getValidMercadoLivreAvulsoAccessToken`) — getter com
  renovação automática, espelho de `getValidMercadoLivreAccessToken` do hub, lendo/gravando
  só em `calculadora_assinante_mercadolivre_integrations`.
- Rotas: `GET/POST /api/gestores-ia-avulso/mercadolivre/connect|oauth`,
  `GET/DELETE /api/gestores-ia-avulso/mercadolivre` — espelho das rotas do hub
  (`/api/seller/mercadolivre/*`), sempre na tabela do avulso.
- `app/seller/gestores-ia-avulso/conectar-ml/page.tsx` — página de callback do OAuth (o
  `redirect_uri` em si), troca o `code` e volta pro portal.
- Portal (`/seller/gestores-ia-avulso`) já mostra o card real de "Conectar Mercado Livre" /
  "Conectado, conta #id" + desconectar, no lugar do placeholder estático.

**Bloqueado até o Sr Stark cadastrar o app no DevCenter e configurar as 2 env vars
novas** (`GESTORES_IA_AVULSO_MERCADOLIVRE_CLIENT_ID/SECRET`) **+ uma 3ª
(`CALCULADORA_ASSINANTE_CREDENTIALS_KEY`, qualquer string aleatória longa, igual o padrão da
`SELLER_ERP_CREDENTIALS_KEY` do hub)** — sem isso o botão "Conectar" quebra com erro 503.
Próximo passo real depois disso: o Andrey em si (lógica de análise, reaproveitando o prompt
`PROMPT_ANUNCIOS_SEO`/`SCHEMA_ANUNCIOS_SEO` de `gestorAnunciosSeoDados.ts` — mesmo
"julgamento", só a busca de dado muda pra ir direto na API do ML sem nenhuma tabela do hub).

### Login/portal/convite — construído 2026-10-04

**Login próprio, separado do da Calculadora** (decisão explícita: "não vamos usar o
calculadora vamos criar GESTORES IA", mas mantendo a marca "DropCore" no cabeçalho, igual
ao resto do sistema — confirmado visualmente):
- `app/gestores-ia/login/page.tsx` — mesma lógica de auth de `app/calculadora/login/page.tsx`
  (mesmo Supabase Auth, mesma checagem via `/api/calculadora/me`), só muda o título
  ("Gestores de IA") e o destino pós-login (`/seller/gestores-ia-avulso`, não
  `/seller/calculadora`). A `/calculadora/login` original continua 100% intocada.
- `app/seller/gestores-ia-avulso/page.tsx` — portal do assinante do pacote. Hoje só
  placeholder ("em construção") — nenhum gestor real ainda. Se `inclui_gestores_ia=false`
  (assinante só da calculadora tentando entrar aqui), mostra aviso em vez do conteúdo.
- `SellerNav.tsx` (`calcOnly` + novo prop `temGestoresIa`) ganhou a aba "Gestor de IA" ao
  lado de "Calculadora" — reaproveita o mesmo nav mínimo que a calculadora avulsa já usava,
  só acrescenta o link quando o assinante tem o pacote.
- `middleware.ts`/`lib/portalPublicPaths.ts`: `/seller/gestores-ia-avulso` e
  `/gestores-ia/login` seguem o mesmo padrão de exceção que `/seller/calculadora` e
  `/calculadora/login` já tinham (controlado por `/api/calculadora/me`, não por cookie de
  sessão no middleware).
- `GET /api/calculadora/me` agora devolve `inclui_gestores_ia` também no `access: "calc_only"`.

**Convite com o pacote completo, pelo admin — página PRÓPRIA, não dentro da calculadora:**
`calculadora_invites` ganhou `inclui_gestores_ia boolean` (migration
`calculadora_invites_inclui_gestores_ia`, 2026-10-04). Primeira versão colocou um checkbox
dentro de `/admin/calculadora-convites` — Sr Stark pediu pra tirar de lá ("não quero que
fique dentro de calculadora-convites, tem que ter uma própria"). Corrigido:
`/admin/gestores-ia-convites` é uma página nova e separada (sempre manda
`inclui_gestores_ia: true`, sem checkbox) — `/admin/calculadora-convites` voltou a ser só
calculadora, sem nenhuma referência ao pacote. `GET /api/org/calculadora/assinantes` ganhou
`?inclui_gestores_ia=true` pra cada página listar só os assinantes dela. O cadastro via
convite grava em `calculadora_assinantes.inclui_gestores_ia` (nunca desliga se a conta já
tinha — só liga) e redireciona pro portal certo (`/seller/gestores-ia-avulso` vs
`/seller/calculadora`) conforme o pacote.

### Tiago Silva avulso (Gestor Mestre/chat) construído — 2026-10-07, 4º gestor avulso

Mesmo princípio dos outros: lógica compartilhada com o hub, dado isolado. Chat com streaming
NDJSON (mesmo padrão de `app/api/seller/gestores-ia/tiago/chat/route.ts`), tool-calling que só
lê `calculadora_assinante_ai_runs` (nunca dispara rodada nova).

- `calculadora_assinante_ai_chat_sessions`/`calculadora_assinante_ai_chat_mensagens` — deny-
  all, nascem já em RPC (`fn_gestores_ia_avulso_ai_chat_historico/criar_sessao/
  gravar_mensagem`, `revoke all` + `grant` só pra `service_role`, mesmo padrão do hub e das
  RPC do Ulisses).
- `lib/ai/gestorTiagoChatToolsAvulso.ts` — reaproveita `resumirResultado`/
  `criarOrcamentoResultadoChat` do hub (`gestorTiagoChatTools.ts`, que ganhou `export` em
  `resumirResultado`), só troca a busca de dado (`calculadora_assinante_ai_runs`) e a lista de
  gestores.
- `lib/ai/gestorTiagoChatPromptAvulso.ts` — system prompt adaptado (sem menção a
  hub/org/fornecedor).

**Resumo diário de 3 ações (2026-10-16) — último item do roadmap de absorção do doc dos 13
gestores de ML.** Formato padrão de proposta do doc (Gestor/SKU/Ação/Motivo/Severidade/
Confiança/Esforço), adaptado ao que os 4 gestores avulso realmente expõem — "impacto em R$"
não é comparável entre eles (só o ADS tem margem real; Estoque e Anúncio só têm severidade de
risco/gap), então a pontuação usa severidade (0-3, da escala de risco que cada gestor já
calcula) em vez de inventar valor monetário universal.

- **Bug achado e corrigido no caminho**: `GESTORES_CONSULTAVEIS_AVULSO`
  (`gestorTiagoChatToolsAvulso.ts`) e o roster "Sua equipe" do prompt nunca tinham ganhado o
  Estoque, apesar dele já estar em produção desde 2026-10-15/16 — o comentário antigo dizia
  "avulso não tem esse gestor" (verdade só até o Estoque avulso existir). Corrigido: Tiago
  agora consulta os 4 (Andrey/Amanda/Ulisses/Estoque).
- `lib/ai/gestorTiagoResumoDiarioAvulso.ts` (novo) — lê a última rodada dos 4 gestores via
  `fn_gestores_ia_avulso_ai_runs_recentes` (zero banco novo), extrai candidatos a proposta
  de cada um (Estoque: SKU com risco alto/médio; ADS: margem abaixo do mínimo; Anúncio:
  diagnóstico com problema, cruzado com pergunta/reclamação já existentes; SAC: pergunta
  pendente + diagnóstico crítico da conta), pontua por `severidade × confiança ÷ esforço` e
  devolve as 3 maiores. Esforço é escala fixa documentada no código (1 = já existe botão de 1
  clique no painel pra resolver — pausar anúncio, aplicar promoção, responder pergunta,
  aplicar título/descrição; 2 = exige decisão manual fora de botão existente; 3 = depende de
  dado externo). Confiança reaproveita sinal que cada gestor já calcula (`piorou_desde_ontem`,
  tendência do SAC, resposta já rascunhada pela IA) — nunca percentual inventado.
- Tool nova `resumo_diario_acoes` em `gestorTiagoChatToolsAvulso.ts` — chat usa quando o
  assinante pergunta "como está hoje"/"resumo do dia", avisando quando algum gestor ainda não
  rodou (`gestores_sem_rodada`).
- `GET /api/gestores-ia-avulso/tiago/resumo-diario` (novo) — mesma função, servindo um card no
  painel do Tiago (`app/seller/gestores-ia-avulso/tiago/page.tsx`) sem precisar perguntar no
  chat; cada ação linka direto pra tela do gestor responsável (nunca executa nada ali — regra
  3 do prompt do Tiago, só o assinante clica).
- **Achado importante de orçamento, corrigido antes de implementar**: o pote diário
  compartilhado do avulso (`gastoAvulsoHojeReais`) sempre assumia preço **Sonnet 5** — mas o
  chat do Tiago usa **Haiku 4.5** (igual o hub, 2026-09-30, ~2-3x mais barato). Gravar tokens
  do chat na mesma tabela que Andrey/Amanda teria cobrado errado do orçamento. Corrigido
  separando as duas fontes dentro de `gestorAvulsoOrcamento.ts` (mesma arquitetura do hub:
  `gastoHojeReais` = `gastoChatHojeReais` + `gastoGestoresHojeReais`):
  - `gastoGestoresAvulsoHojeReais` (nova, renomeada da função antiga) — Sonnet, lê
    `calculadora_assinante_ai_runs`.
  - `gastoChatAvulsoHojeReais` (nova) — Haiku, lê `calculadora_assinante_ai_chat_mensagens`.
  - `gastoAvulsoHojeReais` (assinatura pública mantida) — soma os dois. Andrey/Amanda/Ulisses
    não precisaram de nenhuma mudança de código, continuam chamando a mesma função.
- **Sem reserva-e-concilia atômica** (diferente do hub, que usa lock de linha em `sellers` pra
  evitar corrida de 2 mensagens simultâneas) — avulso faz checagem simples antes de chamar
  (`temOrcamentoDisponivelHoje`), mesmo padrão síncrono do Andrey/Amanda/Ulisses avulso. Risco
  de corrida aceito conscientemente (produto de baixo tráfego, 1 assinante por vez numa janela
  de chat, mesmo risco que já existe nos outros 3 gestores).
- BYOK funciona igual aos outros — chave própria não grava tokens (não é custo do DropCore).
- Rotas: `GET /api/gestores-ia-avulso/tiago/historico`, `POST .../nova-sessao`, `POST .../chat`
  (streaming). Tela `/seller/gestores-ia-avulso/tiago` — mesmo layout do painel do hub
  (`SellerGestorTiagoChatPanel.tsx`), sem o modal de compra de crédito extra via PIX (ainda não
  existe pro avulso). Portal ganhou o card de link; sem slot na maquete 3D (Tiago não é um
  "bonequinho" de mesa, o componente só visualiza Diogo/Andrey/Amanda/Ulisses).

### Desconectar ML avulso agora revoga de verdade no Mercado Livre — 2026-10-08

**Achado real construindo o frete do Ulisses**: mudar permissão de um app no DevCenter
**não expande** o consentimento que um usuário já deu antes — reconectar sem revogar
primeiro reaproveita o grant antigo, com o escopo velho (confirmado ao vivo: trocamos
"Venda e envios" pra Leitura no DevCenter, reconectamos, e `GET /users/{id}/applications`
continuava sem `urn:ml:mktp:orders-shipments` até revogar de propósito). Doc oficial
confirma `DELETE https://api.mercadolibre.com/users/{user_id}/applications/{app_id}`
(usando o access token do próprio usuário) pra revogar programaticamente.

`app/api/gestores-ia-avulso/mercadolivre/route.ts` (`DELETE`) agora chama esse endpoint
**antes** de apagar a linha local — best-effort (se falhar, desconecta local mesmo assim).
Resultado: o assinante nunca mais precisa ir manualmente nas configurações da própria conta
do Mercado Livre pra "resetar" a autorização — Desconectar + Conectar aqui dentro já basta,
mesmo depois de expandir permissão no DevCenter. Vale considerar o mesmo fix pro ML do hub
(`app/api/seller/mercadolivre`) se o mesmo problema aparecer lá — não aplicado ainda, fora
de escopo dessa sessão (só mexemos no avulso).

**Com isso, os 4 gestores avulso planejados estão completos** (Andrey, Amanda, Ulisses, Tiago
Silva) — Diogo segue de fora por decisão de escopo (depende de estoque interno que o avulso
não tem). Próximas pendências reais: descartar rascunho de teste na conta Djulios, replicar
"Ideias pra anúncio novo" pro hub, fluxo de crédito extra via PIX pro avulso.

## `fn_pedido_cancelar_estorno_ml` — cancelamento no ML sem sync (achado 2026-10-09)

**Achado real** (seller Vinz Collection, pedido `91b6f93b-3992-4e51-a666-16dd16c17ac2`): o
ML cancela a venda quando a nota fiscal não é emitida a tempo (etiqueta nunca liberada), mas
o DropCore nunca ficava sabendo — o pedido travava em `status = "enviado"` pra sempre e o
`financial_ledger` continuava `BLOQUEADO`, sem estornar o saldo do seller nem avisar ele.

**Causa raiz:** o webhook do ML só assinava `questions`/`claims`; o tópico de pedido era
ignorado de propósito, e não existia nenhum reconciliador que casasse "pedido cancelado no
ML" com "pedido já importado como venda real" — o único mecanismo de estorno existente
(`PATCH /api/org/financial/ledger/[id]`, EM_DEVOLUCAO→DEVOLVIDO) é pra devolução física de
produto, não pra "nunca chegou a ser postado".

**Correção (abordagem híbrida):**
1. Webhook `app/api/webhooks/mercadolivre/route.ts` passou a assinar também o tópico
   `orders_v2` (registrar no DevCenter: aba Tópicos → marcar também "Pedidos"). Ao notificar,
   rebusca o status real do pedido na API do ML (nunca confia no payload) e, se
   `status: "cancelled"`, aciona a reconciliação.
2. `web/lib/etiquetaMlRetry.ts` (cron de retry de etiqueta) ganhou uma rede de segurança: a
   cada tentativa sem etiqueta, confere o status real do pedido no ML antes de só contar mais
   uma tentativa — se já cancelado, reconcilia em vez de alertar "etiqueta pendente".
3. `web/lib/cancelamentoMlReconciliacao.ts` orquestra os dois gatilhos: acha o pedido pelo
   `marketplace_numero` + `seller_id`, confirma o cancelamento na API do ML, chama a RPC.

**RPC nova** (`web/scripts/fn-pedido-cancelar-estorno-ml.sql`), regra 9 do CLAUDE.md:
```sql
fn_pedido_cancelar_estorno_ml(p_pedido_id uuid, p_org_id uuid)
  RETURNS TABLE(ok boolean, already_cancelled boolean, seller_id uuid, valor_estornado numeric)
```
- `SECURITY DEFINER`, `SET search_path = public`; `revoke all from public` + `grant execute
  to service_role` (nunca `authenticated` — só chamada por `supabaseAdmin.rpc(...)` depois do
  TS já ter confirmado o cancelamento de verdade na API do ML).
- Idempotente: trava o pedido (`FOR UPDATE`) e só age se `status = 'enviado'` e
  `canal_venda = 'mercado_livre'`; senão retorna `already_cancelled = true` sem tocar em nada
  (webhook e cron podem concorrer na mesma rodada).
- `pedidos.status = 'cancelado'`; `financial_ledger.status = 'CANCELADO'` nas linhas
  `tipo IN ('BLOQUEIO','VENDA')` com `status = 'BLOQUEADO'` desse pedido.
- **Não insere linha nova tipo `DEVOLUCAO`** — `CANCELADO` já existe no enum
  `financial_ledger_status` desde `financial-module-v2.sql` e `fn_seller_saldo_from_ledger`
  já exclui esse status tanto do saldo bloqueado quanto do pago, então só mudar o status já
  libera o saldo. O trigger `tr_financial_ledger_sync_seller` (mesmo arquivo) já resincroniza
  `sellers.saldo_atual`/`saldo_bloqueado` sozinho em qualquer `UPDATE` no ledger — nenhuma
  função de saldo precisou mudar.

**Escopo deliberadamente restrito:** só aciona o estorno automático quando o pedido ainda
está intacto do lado DropCore (`status = 'enviado'`, ledger ainda `BLOQUEADO`, nunca chegou a
`ENTREGUE`/`AGUARDANDO_REPASSE`). Cancelamento do ML depois de já `ENTREGUE` é mais raro e
mais delicado (fornecedor pode já ter trabalhado) — fica de fora do automático, cai pro fluxo
manual de devolução que já existe.

**Correção aplicada em produção** (`web/scripts/fix-fn-pedido-cancelar-estorno-ml-ambiguidade-e-motivo.sql`
— não reescreveu o script original, regra de migrations do CLAUDE.md): a 1ª versão dava
`column reference "seller_id" is ambiguous` (`SELECT id, seller_id, status, canal_venda` sem
alias colidia com a coluna de saída `seller_id` do `RETURNS TABLE`) — corrigido qualificando
com `p.` antes das colunas da tabela.

**`pedidos.cancelado_motivo`** (mesma correção, achado 2026-10-09): a tela de Pedidos mostrava
"Cancelado" genérico igual a qualquer outro cancelamento (admin manual, erro de saldo) — Sr
Stark pediu mais ênfase visual e que admin/fornecedor também vissem, não só o seller. Coluna
`text` com `CHECK (... IN ('ml_sem_sync'))`, só preenchida por `fn_pedido_cancelar_estorno_ml`
(`null` em todo outro cancelamento). Nas 3 telas de pedidos (`fornecedor`, `seller`, `admin`):
badge "Cancelado" passou de cinza neutro pra vermelho (`bg-red-100 text-red-800
dark:bg-red-950/40 dark:text-red-300`, mesma família de `bloqueado`/`erro_saldo`); fornecedor
e seller ganharam um banner vermelho no card explicando o cancelamento (mesmo padrão visual
do banner "Sem etiqueta" já existente); admin (tela em tabela, sem espaço pra banner) mostra
label "Cancelado (ML)" + tooltip (`title`) com o texto completo.

Três avisos disparados (todos em `web/lib/cancelamentoMlReconciliacao.ts`, best-effort em
paralelo): `notifySellerPedidoAtencao` (tipo `pedido_cancelado_ml`, com o valor estornado),
`notifyAdminsPedidoCanceladoMl` (novo arquivo, owners/admins da org, mesmo padrão de
`notifyAdminsEtiquetaMlFalha`) e `notifyFornecedorPedidoCanceladoMl` (novo arquivo, mesmo
padrão de `notifyFornecedorPedidoParaPostar`, nunca menciona valor — é só aviso de status).

## `fn_pedido_cancelar_estorno` — generalização ML → Olist/Bling (2026-10-12)

**Achado:** o mesmo buraco do achado 2026-10-09 (acima) existia igual no Olist e no Bling —
cada canal pode cancelar um pedido depois de já importado/postado no DropCore, e o hub nunca
ficava sabendo (pedido travado em `enviado`, ledger travado `BLOQUEADO` pra sempre). A RPC e
os `notify*` helpers eram hardcoded pro ML (`canal_venda = 'mercado_livre'`, nome de arquivo
`...Ml.ts`); generalizados em vez de duplicados por canal.

**RPC** `fn_pedido_cancelar_estorno_ml(uuid,uuid)` → `fn_pedido_cancelar_estorno(p_pedido_id
uuid, p_org_id uuid, p_motivo text)` (`web/scripts/generalize-fn-pedido-cancelar-estorno.sql`,
drop+create por mudança de assinatura): removida a restrição `canal_venda = 'mercado_livre'`
(só confere `status = 'enviado'`, válido pra qualquer canal); `p_motivo` passou a ser
parâmetro em vez de fixo `'ml_sem_sync'`. Mesmas garantias de antes (`SECURITY DEFINER`,
`revoke all from public` + `grant execute to service_role`, idempotente via `FOR UPDATE`).

**Core de execução compartilhado:** `web/lib/pedidoCancelarEstorno.ts` (`cancelarPedidoEEstornar`)
— chama a RPC e dispara os 3 avisos (seller/admin/fornecedor). Cada canal só implementa a
parte de **detectar** o cancelamento e chama essa função compartilhada:
- ML: `web/lib/cancelamentoMlReconciliacao.ts` (rebusca status real na API do ML).
- Olist: `web/lib/sellerOlistPedidoImport.ts`, branch `isSituacaoTextoCancelada` — além de
  liberar a reserva de estoque já existente, agora busca `pedidos` com `referencia_externa`
  igual + `status = 'enviado'` e estorna se achar.
- Bling: `web/lib/sellerBlingPedidoImport.ts`, `is_delete_event` — `aguardando_repasse`/
  `entregue`/`devolvido` continuam manual-only (sem ledger a liberar ou já liquidado);
  `enviado` agora estorna via RPC; status anteriores a `enviado` (`bloqueado`,
  `pendente_estoque` etc.) seguem com cancelamento simples **sem** estorno — confirmado em
  `submitSellerErpPedido.ts` que `executeBlockSale` (quem cria a linha `BLOQUEADO` no ledger)
  só roda na promoção pra `enviado`, nunca antes, então não há saldo bloqueado a liberar
  nesses status iniciais.

`notifyAdminsPedidoCanceladoMl`/`notifyFornecedorPedidoCanceladoMl` → `notifyAdminsPedidoCancelado`/
`notifyFornecedorPedidoCancelado` (arquivos renomeados, ganharam `canal_label: string` em vez
de texto fixo "Mercado Livre"). `notifySellerPedidoAtencao` ganhou o tipo genérico
`pedido_cancelado_erp` (mantém `pedido_cancelado_ml` pra granularidade de quem já filtra por
esse tipo).

**Constraint corrigida no mesmo achado** (`web/scripts/allow-olist-bling-cancelado-motivo.sql`):
`pedidos_cancelado_motivo_check` só permitia `'ml_sem_sync'` — sem ajustar, qualquer
cancelamento via Olist/Bling batia na constraint, a RPC dava erro, e `cancelarPedidoEEstornar`
engolia o erro no catch e retornava `cancelado: false` sem avisar ninguém (falha silenciosa
descoberta antes do deploy). Ampliada pra `IN ('ml_sem_sync', 'olist_sem_sync', 'bling_sem_sync')`.

## `fn_org_repasse_fornecedor_desfazer_pago` — desfazer "marcar como pago" (2026-10-12)

**Achado:** `/admin/a-pagar-fornecedores` tinha "Marcar como pago" sem nenhuma confirmação e
sem forma de reverter se o admin clicasse na linha errada. RPC nova
(`web/scripts/add-fn-org-repasse-fornecedor-desfazer-pago.sql`): só sai de `status = 'pago'`
pra `'pendente'` (limpa `pago_em`), nunca mexe em outro status — `SECURITY DEFINER`,
`revoke all from public` + `grant execute to service_role`. Chamada por
`web/app/api/org/financial/repasse-fornecedor/[id]/desfazer-pago/route.ts`. UI: modal de
confirmação (`ModalOverlay`) antes de marcar pago + botão "Desfazer" novo em
`web/app/admin/a-pagar-fornecedores/page.tsx`.

## `ux_skus_org_sku` + `financial_mensalidades.cobranca_pix_iniciada_em` — race conditions do fornecedor (2026-10-13)

**Achado** (auditoria de lógica de backend das rotas `/api/fornecedor/*`): três rotas de
criação de SKU (`produtos/route.ts`, `produtos/multivariante/route.ts`,
`produtos/grupo-adicionar-variantes/route.ts`) geravam o próximo código de SKU lendo o
máximo existente e só depois inserindo, sem lock — duplo clique (ou duas abas) podia criar
dois SKUs com o mesmo código no mesmo `org_id`. Corrigido com
`CREATE UNIQUE INDEX ux_skus_org_sku ON skus (org_id, sku)` (`web/scripts/fix-race-sku-duplicado-e-pix-mensalidade-duplicado.sql`,
sem conflito — confirmado 0 duplicatas nas 272 linhas existentes antes de aplicar); as 3
rotas agora capturam `error.code === "23505"` e devolvem 409 com mensagem amigável em vez
do erro cru do Postgres.

Mesma auditoria achou `POST /api/fornecedor/mensalidades/[id]/cobranca-pix` sem claim
atômico — duplo clique gerava duas cobranças PIX reais (Mercado Pago) pra mesma
mensalidade. Corrigido com coluna nova `financial_mensalidades.cobranca_pix_iniciada_em`
(timestamptz, nullable) + update condicional (`is null OR < now() - 2 min`) antes de
chamar o Mercado Pago — janela de 2 min cobre tentativa abandonada sem travar reemissão
legítima depois que o PIX expira. Mesmo padrão dos processors de depósito PIX corrigidos
na Fase 2 da varredura (`depositoPixProcessor.ts`), adaptado pra claim de criação (não de
confirmação de pagamento).

Também achado e corrigido na mesma auditoria (sem precisar de banco):
`grupo-adicionar-variantes/route.ts` copiava `estoque_atual` do SKU pai (que guarda a soma
de todos os filhos, não um valor por variante) pra cada variante nova — risco de oversell.
Agora a variante nova nasce com `estoque_atual: 0` (ainda não tem estoque próprio
registrado). E `promoverPedidoParaPostado` (`web/lib/pedidoPostadoPromote.ts`, compartilhado
por fornecedor/admin/checker automático) ganhou o mesmo tipo de claim — `.eq("status", "enviado")`
+ checar se a linha foi realmente afetada antes de seguir pro ledger/evento — pra corrida
entre clique manual e checker automático não duplicar evento de auditoria.

## `ux_seller_depositos_pix_singleton_pendente` + `cobranca_cartao_iniciada_em` — race conditions do seller (2026-10-14)

**Achado** (auditoria de lógica de backend das rotas `/api/seller/*`, mesma varredura que já
tinha corrigido Fornecedor e Admin): `plano/upgrade-pro-pix`, `plano/ativar-addon-gestores-ia-pix`
e `gestores-ia/tiago/credito-extra-pix` conferiam "já existe um PIX pendente desse tipo?" e só
depois inseriam — duplo clique podia passar pelos dois e gerar duas cobranças PIX reais do
mesmo tipo (`referencia` fixa) pro mesmo seller. Corrigido com
`CREATE UNIQUE INDEX ux_seller_depositos_pix_singleton_pendente ON seller_depositos_pix
(seller_id, referencia) WHERE status = 'pendente' AND referencia IN ('UPGRADE_PRO',
'ADDON_GESTORES_IA', 'CREDITO_CHAT_IA')` (`web/scripts/fix-race-seller-depositos-pix-singleton-pendente.sql`,
sem conflito — confirmado 0 duplicatas antes de aplicar, testado ao vivo que a 2ª tentativa
quebra com `23505`); as 3 rotas capturam o código e devolvem 409 amigável. **Não se aplica**
à recarga comum (`deposito-pix/route.ts`) — ali um seller pode legitimamente ter vários PIX
pendentes de valores diferentes ao mesmo tempo, então o índice não cobre esse caso; a
correção lá foi só em código (bloqueia repetição exata de seller+valor+método nos últimos 15s).

Mesma auditoria achou `depositoPixCobrancaResolve.ts` (cobrança por cartão de um depósito já
existente) sem claim atômico — duplo clique podia cobrar o cartão duas vezes pro mesmo
depósito. Corrigido com coluna nova `seller_depositos_pix.cobranca_cartao_iniciada_em`
(timestamptz, nullable) + update condicional (janela de 2 min), mesmo padrão já usado em
`financial_mensalidades.cobranca_pix_iniciada_em`. `mensalidadeCobrancaResolve.ts` (resolver
compartilhado seller+fornecedor de cobrança cartão/checkout) e
`/api/seller/mensalidades/[id]/cobranca-pix` ganharam o mesmo claim reaproveitando essa
coluna já existente (propósito igual, apesar do nome ser "pix").

Também corrigido na mesma passada, sem precisar de banco:
- **CSRF real no OAuth do Bling** (P0) — diferente do Mercado Livre, o DropCore não controla
  o início do fluxo (o seller autoriza inteiramente dentro do painel do Bling), então o
  padrão state+cookie do ML não serve aqui. Mitigação: `/api/seller/bling/oauth` não salva
  mais em silêncio — resolve a empresa (nome + ID) e devolve um `confirm_token` criptografado
  (`encryptSellerErpSecret`, mesma chave já usada pros tokens ERP); só
  `/api/seller/bling/oauth/confirmar` persiste, depois do seller confirmar vendo o nome da
  empresa. Token embute `seller_id` (confere contra quem está autenticado) + expiração de 10
  min; adulteração quebra o auth tag do AES-GCM (testado).
- **Guard-rail de margem ausente em `ulisses-aplicar-preco-seguro`** (item único) — as rotas
  irmãs (lote, promoção, lightning) recalculam o preço mínimo seguro no servidor antes de
  aplicar; essa não recalculava nada, confiava 100% no `preco_novo` do front. Alinhada ao
  mesmo padrão (sem caller no front hoje, mas a rota continua exposta/chamável).

## `calculadora_assinantes.logo_url` — logo do assinante avulso (2026-10-15)

Pedido do Sr Stark: Dashboard avulso (`/seller/gestores-ia-avulso/dashboard`) ganhou
cabeçalho no mesmo estilo do `/seller/dashboard` real (chip de logo/inicial + rótulo
"GESTOR DE IA" + título + data por extenso) e a conta avulsa (`calculadora_assinantes`, sem
`sellers` nem org) ganhou upload de logo própria em "Meus dados"
(`/seller/meus-dados`) — equivalente ao `sellers.logo_url` que o hub já tinha.

- `web/scripts/add-calculadora-assinante-logo.sql` — `alter table calculadora_assinantes add
  column logo_url text` + 2 funções novas, seguindo a regra 9 (endpoint novo = RPC, nunca
  `.from()`): `fn_calculadora_assinante_logo_get(p_assinante_id)` e
  `fn_calculadora_assinante_logo_set(p_assinante_id, p_logo_url)`, ambas `SECURITY DEFINER`,
  `revoke all from public` + `grant execute to service_role` (a rota já valida o dono via
  `getAssinanteFromToken` antes de chamar).
- `POST/DELETE /api/gestores-ia-avulso/logo` — mesmo padrão de `/api/seller/logo` (bucket
  público `produto-imagens`), path `calculadora-assinante/{assinante_id}/brand/logo.{ext}`
  (namespace próprio, nunca colide com `{seller_id}/brand/logo.{ext}` do hub).
- `GET /api/calculadora/me` (rota já existente, não é endpoint novo) passou a devolver
  `logo_url` — busca via a RPC `_get` **à parte** do `.from("calculadora_assinantes").select(...)`
  que já existia ali, e tolera a RPC ainda não existir (erro vira só `logo_url: null`, não
  quebra o bootstrap de acesso de toda conta avulsa enquanto o script acima não é aplicado em
  produção).

## `calculadora_assinantes` — dados comerciais opcionais (2026-10-15)

Mesmo pedido do Sr Stark, mesma sessão do logo acima: a tela "Meus dados" do avulso ganhou o
formulário inteiro de "Dados comerciais" que o `/seller/cadastro` do hub já tinha (razão
social/nome fantasia, CNPJ ou CPF com consulta na Receita, e-mail comercial, telefone, CEP
com autofill via ViaCEP, endereço, responsável opcional) — só que **opcional**, não bloqueia
nada (o hub trava o painel até o cadastro ficar completo; o avulso não).

- `web/scripts/add-calculadora-assinante-cadastro-comercial.sql` — 9 colunas novas em
  `calculadora_assinantes` (`nome`, `tipo_documento` default `'CNPJ'` com check
  `in ('CNPJ','CPF')`, `documento`, `email_comercial`, `telefone`, `cep`, `endereco`,
  `nome_responsavel`, `cpf_responsavel`, `data_nascimento`) + 2 funções RPC (regra 9):
  `fn_gestores_ia_avulso_cadastro_get(p_assinante_id)` (devolve a linha inteira) e
  `fn_gestores_ia_avulso_cadastro_upsert(p_assinante_id, p_nome, p_tipo_documento,
  p_documento, p_email_comercial, p_telefone, p_cep, p_endereco, p_nome_responsavel,
  p_cpf_responsavel, p_data_nascimento)` (sempre `update`, nunca `insert` — a linha já existe
  desde o registro da assinatura). Ambas `SECURITY DEFINER`, `revoke all from public` +
  `grant execute to service_role`.
- `GET/PATCH /api/gestores-ia-avulso/cadastro` — mesma validação do `/api/seller/cadastro`
  (reaproveita `normalizeSellerDocDigits`/`documentoSellerValido` de `lib/sellerDocumento.ts`,
  genéricas, não acopladas a `sellers`), chama as RPCs acima em vez de `.from()`.
- `GET /api/gestores-ia-avulso/cadastro/cnpj` — mesma consulta BrasilAPI/ReceitaWS do
  `/api/seller/cadastro/cnpj` (`consultarCnpjNaReceitaFederal`, chamada HTTP externa, exceção
  da regra 9), só troca a autenticação pra `getAssinanteFromToken`.
- `components/seller/GestorAvulsoDadosComerciaisForm.tsx` — mesmo form/UX do
  `/seller/cadastro` (máscara de CNPJ/CPF, "Validar na Receita" com checkbox de
  sobrescrever, autofill de endereço por CEP), sem o fluxo de onboarding obrigatório (sem
  `cadastro_pendente`, sem redirect de plano) — vive dentro de `/seller/meus-dados`, abaixo
  da seção de logo.

## Planos do pacote avulso "Gestores de IA" — autoatendimento via PIX (2026-10-15)

Até aqui o pacote (R$797,90/mês, inclui a Calculadora) só era ativado manualmente, por
convite do admin (`/admin/gestores-ia-convites`, grava `calculadora_invites.inclui_gestores_ia`
→ `calculadora_assinantes.inclui_gestores_ia` no cadastro). Pedido do Sr Stark: adicionar um
segundo caminho, **self-serve via PIX**, sem remover o convite (admin continua podendo
conceder/comp).

**Modelo final (corrigido no mesmo dia — a primeira versão cobrava R$7.979,00 à vista no
anual; Sr Stark corrigiu: nada de cartão parcelado nem PIX de valor cheio, só PIX mês a mês,
sempre R$797,90):**
- **Mensal** — paga uma parcela de R$797,90 por vez, sem compromisso, renova quando quiser.
- **Anual** — é um **compromisso de 12 parcelas mensais de R$797,90 via PIX** (mesmo valor do
  mensal, não um valor cheio à vista), com os primeiros 60 dias sem cobrança. Cobrança
  **manual** (o assinante entra e gera o PIX a cada mês, igual ao mensal — não existe
  cron/cobrança automática pra nenhum produto do DropCore hoje). Exige aceite explícito
  (checkbox) do compromisso antes de liberar.

### Schema
- `web/scripts/add-gestores-ia-avulso-planos.sql` (1ª migration) — 3 colunas em
  `calculadora_assinantes`: `gestores_ia_ciclo` (check `in ('mensal','anual')`),
  `mp_gestores_ia_pendente_id`, `mp_gestores_ia_ultimo_aprovado_id` (colunas próprias,
  separadas das de renovação da Calculadora, pra não colidir os dois produtos).
- `web/scripts/add-gestores-ia-avulso-contrato-anual.sql` (2ª migration, mesmo dia — corrige
  o modelo) — coluna `gestores_ia_contrato_aceite_em timestamptz` (registro de quando o
  compromisso de 12 parcelas foi aceito); `drop + recreate` de
  `fn_gestores_ia_avulso_pix_confirmar` **sem** o parâmetro `p_ciclo` (toda
  parcela paga é o mesmo valor/extensão de 1 mês, não importa o ciclo da conta — `gestores_ia_ciclo`
  só é setado por quem decide: `coalesce(gestores_ia_ciclo, 'mensal')` na própria confirmação,
  ou a RPC de início de contrato abaixo); nova RPC
  `fn_gestores_ia_avulso_contrato_anual_iniciar(p_user_id)` — sem PIX, libera
  o pacote na hora com `valido_ate = now() + 60 dias` (hardcoded na função, não confia em
  parâmetro do client), `gestores_ia_ciclo = 'anual'`, grava `gestores_ia_contrato_aceite_em`.
- Todas as RPCs (regra 9): `SECURITY DEFINER`, `revoke all from public` + `grant execute to
  service_role`. Inventário completo:
  - `fn_gestores_ia_avulso_pix_pendente_set(p_user_id, p_mp_pendente_id)` —
    upsert por `user_id` (já é `unique`), grava o pagamento pendente antes de mostrar o QR.
  - `fn_gestores_ia_avulso_pix_get(p_user_id)` — leitura mínima usada pelo
    processor (idempotência + base pra estender `valido_ate`) e pela rota de sync.
  - `fn_gestores_ia_avulso_pix_confirmar(p_user_id, p_novo_valido_ate,
    p_mp_payment_id, p_external_reference, p_valor_pago, p_pago_em)` — ativa/renova o pacote +
    grava `calculadora_recebimentos` num único `plpgsql` atômico; idempotente comparando
    `mp_gestores_ia_ultimo_aprovado_id` com o `mp_payment_id` recebido.
  - `fn_gestores_ia_avulso_contrato_anual_iniciar(p_user_id)` — início do
    contrato anual, sem PIX (ver acima).

### Código
- `web/lib/gestoresIaAvulsoPlanos.ts` — `VALOR_GESTORES_IA_AVULSO_MENSAL` (797,90, único
  preço real), `GESTORES_IA_AVULSO_CONTRATO_ANUAL_PARCELAS` (12),
  `GESTORES_IA_AVULSO_CONTRATO_ANUAL_CARENCIA_DIAS` (60, só exibição — quem manda é o
  hardcoded na RPC), sem dependência de servidor.
- `web/lib/calculadoraRenovacaoValidoAte.ts` — `computeCalendarCycleValidoAte(curIso,
  paymentMs, meses)` genérico (meses civis); `computeCalculadoraRenovacaoValidoAte`
  (Calculadora) é um wrapper fino com `meses=1`, mesmo comportamento de antes.
- `web/lib/gestoresIaAvulsoPixProcessor.ts` — `external_reference` próprio, prefixo `giapix` +
  UUID compacto (32 hex) + nonce (8 hex) = 46 chars (sem ciclo embutido — toda parcela é o
  mesmo valor). `processarGestoresIaAvulsoPlanoPago(extRef, mpPaymentId)` busca o pagamento na
  API do MP (`fetch`, exceção da regra 9), confere `status=approved` + `external_reference`
  batendo + valor = `VALOR_GESTORES_IA_AVULSO_MENSAL`, estende 1 mês civil.
- `GET/POST /api/gestores-ia-avulso/planos` — GET devolve só `{mensal}`; POST (auth) gera a
  parcela via PIX, vale tanto pro mensal avulso quanto pra pagar uma parcela do contrato anual.
- `POST /api/gestores-ia-avulso/planos/contrato-anual` — inicia o contrato anual (RPC acima,
  sem PIX); o front só chama depois do assinante marcar o checkbox de aceite.
- `POST /api/gestores-ia-avulso/planos/sync` — mesmo padrão de
  `/api/calculadora/renovacao-pix/sync` (poll direto no MP, fallback ao webhook em
  localhost).
- `app/api/webhooks/mercadopago/route.ts` — dispatch: `external_reference` começando com
  `giapix` → `processarGestoresIaAvulsoPlanoPago`.
- `app/api/calculadora/me/route.ts` — `GET` devolve `gestores_ia_ciclo` e
  `gestores_ia_contrato_aceite_em` também.
- `app/seller/gestores-ia-avulso/planos/page.tsx` — card "Mensal" (PIX direto, fluxo de
  QR/contagem/polling **replicado 1:1** de `/seller/calculadora`) + card "Anual" que, ao
  clicar "Assinar", abre um resumo do compromisso + checkbox de aceite antes de chamar
  `/contrato-anual` (sem QR nessa etapa — só libera o acesso). Quem já está no contrato anual
  vê status "Contrato ativo" no lugar do card e paga as parcelas seguintes pelo card
  "Mensal" (mesmo valor, mesmo endpoint). Lista todos os benefícios do pacote nos dois cards.
- `app/seller/gestores-ia-avulso/page.tsx` (tela "sem pacote"), `app/seller/meus-dados/page.tsx`
  (linha "Pacote") e `app/seller/SellerNav.tsx` (aba "Planos", rail desktop + menu "Mais" no
  mobile, reaproveitando `NavKey "plano"` e `IconPlano` já usados no hub) apontam pra
  `/seller/gestores-ia-avulso/planos`.
- **Não construído**: cobrança automática (cron que gera/cobra PIX sozinho todo mês — decisão
  explícita de manter manual), penalidade por quebra de contrato, proração ao trocar de ciclo
  no meio do período — nada disso foi pedido.

## Pedido fake fora das métricas reais + etiqueta recém-liberada priorizada no topo (2026-10-15)

Dois ajustes pedidos pelo Sr Stark na mesma sessão da investigação do pedido preso do Vinz
Collection (ver `web/lib/etiquetaMlRetry.ts`, teto de retry 50→500):

**1. Pedido de conta de teste (Segatto/Djulios, `e_teste=true`) parou de subir métrica/lista
real** — só o fornecedor Djulios tinha pedido fake (817, confirmado por query), nenhum
fornecedor real era afetado, mas mesmo assim:
- `app/api/org/dashboard-stats/route.ts` — os 3 contadores que não filtravam
  (`pedidos_aguardando_envio`, `pedidos_hoje`, `vendas_mes`) ganharam `.eq("e_teste", false)`.
  `vendas_mes` era o mais sério — alimenta o limite real do plano Starter (200/mês).
- `app/api/fornecedor/pedidos/route.ts` — lista do fornecedor (query principal + fallback)
  também ganhou `.eq("e_teste", false)`; o badge "Pedido de teste" que existia em
  `app/fornecedor/pedidos/page.tsx` foi removido por ficar morto (API nunca mais devolve
  pedido de teste pra lá).
- `/seller/pedidos` **não foi filtrado** de propósito — o seller Segatto (conta de
  demonstração) ainda precisa ver os próprios pedidos fake pra servir de demo.

**2. Etiqueta recém-liberada (saiu do buffer) sobe pro topo da lista** —
`web/scripts/add-etiqueta-liberada-prioridade.sql`:
- Coluna nova `pedidos.etiqueta_liberada_em timestamptz` — gravada uma única vez, no momento
  em que `etiqueta_pdf_url`/`etiqueta_pdf_base64` deixam de ser null (sucesso do cron ML,
  sucesso do cron Olist, ou colagem manual do seller via `/etiqueta-link`). Limpa de novo
  (`null`) quando o fornecedor reporta "etiqueta errada"
  (`reportar-etiqueta-errada/route.ts`), senão ficaria um timestamp velho pendurado numa
  etiqueta que nem existe mais.
- 2 RPCs novas (regra 9, `SECURITY DEFINER`, só `service_role`):
  `fn_fornecedor_pedidos_lista(p_org_id, p_fornecedor_id, p_status, p_limit, p_offset)` e
  `fn_seller_pedidos_lista(p_org_id, p_seller_id, p_status, p_limit, p_offset)` — mesmos
  filtros que as rotas já tinham (incluindo o filtro sintético `etiqueta_buffer_ml` do
  seller), só que a ordenação virou RPC porque o `CASE WHEN` de prioridade não dá pra fazer
  só com `.order()` do PostgREST (não aceita expressão computada). Regra de prioridade (2
  grupos, sem janela de tempo arbitrária — se autocorrige sozinho): quem tem `status=enviado`
  + etiqueta pronta + `etiqueta_impressa_em` ainda null sobe pro topo, ordenado por
  `etiqueta_liberada_em desc`; o resto (sem etiqueta ainda, já impressa, ou outro status)
  continua por `criado_em desc`, como sempre foi.
- `app/api/fornecedor/pedidos/route.ts` e `app/api/seller/pedidos/route.ts` trocaram o
  `.from("pedidos")...order()...range()` (+ fallback de coluna ausente, que não existe mais
  nas RPCs novas) pela chamada `supabaseAdmin.rpc(...)` — todo o pós-processamento que já
  existia depois (agrupamento por `marketplace_pack_id`, join de `pedido_itens`, previsão de
  etiqueta ML) ficou intocado, só a busca inicial mudou de fonte.
- Selo visual "Etiqueta liberada" (emerald, `ETIQUETA_LIBERADA_BADGE_CLASS`) adicionado em
  `app/fornecedor/pedidos/page.tsx` e `app/seller/pedidos/page.tsx`, ao lado do status pill,
  nos pedidos que caem no grupo prioritário — a ordenação sozinha podia não deixar óbvio por
  que o pedido subiu.

## Estoque avulso (5º gestor avulso) construído — 2026-10-15, 1º 100% RPC

Decisão: absorver o doc externo "13 Gestores de IA pra Mercado Livre" dentro dos gestores
avulso existentes em vez de criar 13 novos — ordem combinada: Margem (plano feito, vira
`web/lib/margemCalculo.ts`, ainda não codado) → **Estoque** (gestor novo, equivalente ao
Diogo do hub, só a parte de ruptura/cobertura — sem ponto de pedido com prazo de fornecedor,
sem curva ABC, sem custo de armazenagem Full acumulado, porque o avulso não tem fornecedor
cadastrado) → depois incrementos em SAC/ADS/Anúncio/Gestor. Dado vem 100% da API do Mercado
Livre (`available_quantity` + `/orders/search` 30d agrupado por `family_id`, mesmo padrão do
Ulisses avulso), nunca input manual — diferente do Margem/Ulisses, que precisa de custo
digitado porque isso não existe no ML.

`web/scripts/add-rpc-ai-run-insert-e-gestor-estoque.sql` (aplicado em produção
2026-10-15) prepara o banco:
- `calculadora_assinante_ai_runs_gestor_check` — valor `'estoque'` liberado na constraint
  (antes só `anuncios_seo | reputacao_atendimento | ads | gestor_mestre`).
- `fn_gestores_ia_avulso_ai_run_insert(p_assinante_id, p_gestor, p_status, p_resultado,
  p_erro)` — 1ª RPC de **escrita** pra essa tabela (o retrofit de 2026-10-07 só tinha migrado
  leitura — `fn_gestores_ia_avulso_ai_runs_recentes`/`_ml_status_get`/
  `_byok_configurado`/`_por_user_id` — pra RPC; gravar rodada nova continuava em `.from()`
  nos 3 gestores existentes, que não foram migrados agora, só o código novo do Estoque usa
  RPC desde já). `SECURITY DEFINER` + `search_path=public`, `revoke all from
  public/anon/authenticated`, `grant execute` só pra `service_role` — conferido depois de
  aplicar via `information_schema.routine_privileges` (só `postgres`/`service_role`
  aparecem).
- Código reaproveita as RPCs de leitura já existentes (`_ai_runs_recentes`,
  `_ml_status_get`, `_byok_configurado` — essa última no lugar de buscar a chave BYOK crua
  via `.from()`, diferente do padrão do Ulisses) — zero RPC de leitura nova precisou ser
  criada. `getAssinanteFromToken` (resolução do assinante a partir do JWT) já é
  infraestrutura compartilhada pelos 4 gestores existentes, não foi tocada.

**Dado 100% via API do Mercado Livre, nunca input manual** (diferente do Margem/Ulisses, que
depende de custo digitado porque isso não existe no ML):
- `lib/ai/gestorEstoqueDadosAvulso.ts` — `available_quantity` (via `mlBuscarItensDetalhe`) +
  soma de `quantity` nos últimos 30 dias (`mlBuscarResumoPedidosPeriodo`, já usado no resumo
  financeiro do Dashboard avulso), agrupado por `family_id` (mesma convenção do Ulisses),
  somando estoque/venda entre variações em vez de pegar só o representante. Réplica dos
  limiares de risco do Diogo do hub (`DIAS_RUPTURA_RISCO_ALTO=7`, `_MEDIO=20`,
  `gestorRupturaFulfillmentDados.ts`) — sem ponto de pedido com prazo de fornecedor, curva
  ABC ou custo de armazenagem Full acumulado (dado que o avulso não tem). `no_full` só
  marca visualmente (`shipping.logistic_type === "fulfillment"`), não entra no cálculo de
  risco.
- `lib/ai/gestorAvulsoEstoqueRodar.ts` — cooldown 6h + orçamento compartilhado (nova
  `temOrcamentoDisponivelHojeComByokBooleano` em `gestorAvulsoOrcamento.ts`, aceita o
  booleano da RPC em vez do objeto com a chave crua) + grava via
  `fn_gestores_ia_avulso_ai_run_insert`.
- `components/seller/SellerGestorEstoquePanelAvulso.tsx` — painel segue o SKILL
  `dropcore-gestores-ia` (borda neutra, 1 badge só) e tem ação real, não só diagnóstico:
  botão "Pausar anúncio" (confirmação inline no card, sem modal — réplica 1:1 do
  `PausarAnuncioBotao` do hub). **Corrigido 2026-10-16:** o botão não decide mais pelo
  agregado da família — cada `SkuEstoqueResultadoAvulso.membros[]` traz o
  `item_id`/`estoque`/`titulo` de cada item individual do ML dentro do grupo
  (`gestorEstoqueDadosAvulso.ts`, preenchido em `agruparParaEstoque`), e o card renderiza 1
  botão por membro com `estoque <= 1` — nunca mais o `item_id_representante` (que é só o
  membro de MAIOR estoque, escolhido pra nome/permalink de exibição, nunca foi pra decidir
  o que pausar). Com 1 membro só (caso comum), o resultado visual é idêntico a antes; com
  mais de 1 membro zerado, cada um aparece com seu próprio botão e o título como legenda.
- Rota nova `POST /api/gestores-ia-avulso/estoque/alterar-status-anuncio` — espelha
  `app/api/seller/gestores-ia/alterar-status-anuncio/route.ts` do hub (`mlAtualizarStatus`),
  com token do assinante avulso (`getValidMercadoLivreAvulsoAccessToken`) e checagem de
  dono via `mlBuscarItemDono` antes de mutar; sem auditoria em `seller_ai_acoes` (tabela só
  do hub — mesma decisão já tomada pra `amanda/aplicar-resposta-pergunta`). Aceita
  `status: "paused" | "active"` no mesmo endpoint (reativar já funciona, só não tem botão na
  UI porque anúncio pausado sai do agrupamento — `agruparParaEstoque` só considera
  `item.status === "active"`).
- Rotas: `GET /api/gestores-ia-avulso/estoque` (status), `POST .../estoque/rodar`.
- Cron `app/api/cron/gestores-ia-avulso-estoque/route.ts` — schedule em
  `web/scripts/add-cron-gestores-ia-avulso-estoque.sql` (`45 8 * * *`), **aplicado em
  produção em 2026-10-16**. Listagem de
  assinantes elegíveis nesse cron continua em `.from()` (mesmo padrão dos 3 irmãos, é
  agregação multi-linha sem RPC equivalente, não a leitura "1 linha, 1 dono" que a regra 9
  cobre).
- Tela `/seller/gestores-ia-avulso/estoque` (sem wizard de preferências — não precisa de
  config do assinante, é só ML). `GestorAvulsoIcons.tsx` ganhou `IconEstoque`;
  `gestorAvulsoStatusResumo.ts` ganhou `EstoqueRun`/`resumoStatusEstoque`/
  `severidadeEstoque`. Portal (`/seller/gestores-ia-avulso`) ganhou o 5º card na lista de
  pendências e o `statusDiogo` real do personagem 3D (antes fixo em "Em breve").

### Anúncio avulso (andrey) — cruzamento com perguntas/reclamação (doc 13 Gestores) — 2026-10-16

Entrega do item "Anúncio" do roadmap de absorver o doc externo dos 13 gestores (ver memória
de projeto `doc-13-gestores-absorcao-avulso`). Achado da investigação: a API de reclamações
do ML (`mlBuscarReclamacoesAbertas`) **não é risco** — já testada ao vivo em produção desde
2026-08-25 (hoje só usada pra disputa de fornecedor no hub), e as perguntas pendentes que a
Amanda já busca (`buscarPerguntasContexto`) já vêm com texto completo + `item_id`. Zero API
nova, zero banco/RPC novo — só cruzamento de dado já buscado/testado.

- `web/lib/ai/gestorAnunciosSeoDados.ts` — `AnuncioSeoContexto` ganhou 2 campos opcionais,
  só preenchidos pelo avulso hoje (hub não cruza isso, por isso são opcionais e não afetam o
  hub): `perguntaReforcaGap` (pergunta pendente real cujo texto reforça um gap estrutural já
  detectado, por correspondência simples de palavra-chave — nome do atributo aparece no texto
  da pergunta) e `reclamacaoAbertaCodigo` (código bruto `reason_id` do ML, nunca traduzido —
  não existe dicionário confiável pra categoria humana desses códigos). `formatarAnunciosSeo`
  e 2 bullets novos em `PROMPT_ANUNCIOS_SEO.tarefa` passam isso pra IA: perguntas pendentes
  entram como evidência forte; reclamação em aberto é só sinal de risco, a IA é instruída a
  **nunca inventar o motivo** a partir do código.
- `web/lib/ai/gestorAnunciosSeoDadosAvulso.ts` — busca perguntas pendentes
  (`buscarPerguntasContexto`, reaproveitado do arquivo da Amanda) e reclamações abertas
  (`resolverReclamacoesAbertasPorItemAvulso`, mesma técnica de `gestorDisputasFornecedorDados.ts`
  — `resourceId` da reclamação é o `order_id`) **1x por rodada**, não por grupo. Novo campo
  `pergunta_reforca_gap` exposto no resultado enriquecido.
- `web/components/seller/SellerGestorAnunciosSeoPanel.tsx` — `PerguntaReforcaGapAviso`, texto
  simples sem caixa (SKILL `dropcore-gestores-ia` seção 2), exibido junto dos outros avisos do
  card quando o backend detecta a pergunta.
- **Fora de escopo, pro v2** (mesma régua de não inventar dado): dicionário `reason_id` →
  categoria humana, e "perguntas repetidas" como série histórica (hoje só pega pendentes do
  momento).

## "Reunião matinal" dos gestores avulso + notificação proativa (v2, 2026-10-16)

Primeiro item do backlog de v2 do roadmap dos 13 gestores (ver `docs/SCHEMA.md` seção
"Estoque avulso" e a memória `project_doc_13_gestores_absorcao_avulso`). Até aqui o resumo
diário do Gestor (`montarResumoDiarioAvulso`) só calculava quando o assinante abria o chat ou
a tela — nunca rodava por conta própria. Entrega: cron que roda depois que os 4 gestores já
terminaram (Anúncio 8h, SAC 8h15, ADS 8h30, Estoque 8h45) e notifica de verdade.

- `web/lib/ai/gestorNotificacaoAvulso.ts` — `notificarAssinanteResumoDiarioAvulso(assinanteId,
  top3)`, espelha `gestorNotificacao.ts` do hub trocando `sellers`→`calculadora_assinantes`.
  Grava em `notifications` (sino) e chama `notifyUserEmail` (`lib/notifyEmail.ts`, já em
  produção via Resend) — e-mail de verdade, não só sino. **Só notifica quando `top3.length >
  0`** — não manda "nada pra ver hoje" todo dia, seria ruído.
- `web/app/api/cron/gestores-ia-avulso-resumo-diario/route.ts` — mesmo padrão de
  `CRON_SECRET` e filtro de assinante elegível (`inclui_gestores_ia = true` com
  `calculadora_assinante_mercadolivre_integrations!inner`) dos crons irmãos. Zero banco novo:
  `notifications` já é chaveada por `user_id`, que `calculadora_assinantes` já tem.
- `web/scripts/add-cron-gestores-ia-avulso-resumo-diario.sql` — `9 9 * * *` (depois dos 4
  gestores). **Aplicado em produção em 2026-10-16.**

## Tela admin "Gestores de IA avulso" com métricas (v2, 2026-10-17)

Item do backlog de v2 (ver memória `project_doc_13_gestores_absorcao_avulso`): dar
visibilidade pro admin de quais assinantes da Calculadora têm o pacote avulso ativo. Achado
no caminho: a listagem em si **já existia** dentro de `admin/gestores-ia-convites/page.tsx`
(seção "Assinantes do pacote"), só nunca tinha link no menu — não era uma tela nova, era um
item de menu faltando + melhoria da tela já existente.

- `fn_gestores_ia_avulso_assinantes_list(p_limit, p_offset)`
  (`web/scripts/add-fn-calculadora-assinantes-gestores-ia-list.sql`) — RPC nova (regra 9 do
  CLAUDE.md: tabela/rota nova nunca usa `.from()` direto), `SECURITY DEFINER` +
  `GRANT ... TO service_role`. Devolve `id, user_id, nome, ativo, gestores_ia_ciclo,
  valido_ate, gestores_ia_contrato_aceite_em, created_at, total_count` (window `count(*)
  over()`) de `calculadora_assinantes where inclui_gestores_ia = true`, paginado.
- `web/app/api/org/gestores-ia-avulso/assinantes/route.ts` (`GET`) — `requireAdmin(req)` →
  `supabaseAdmin.rpc(...)` → resolve e-mail de cada `user_id` via
  `supabaseAdmin.auth.admin.getUserById` (mesmo padrão de `notifyEmail.ts`).
- `web/app/admin/gestores-ia-convites/page.tsx` — a tabela de assinantes passou a consumir
  essa rota nova (antes usava `/api/org/calculadora/assinantes?inclui_gestores_ia=true`,
  rota legada `.from()` direto, mantida intocada pra quem ainda a usa em
  `calculadora-convites`) — ganhou colunas `Nome`/`Ciclo` e um grid de 4 métricas (Total,
  Ativos, Mensal, Anual) acima da tabela. Badge de status e botões de ação corrigidos pro
  padrão travado (`dropcore-layout`: badge sem borda com bolinha, botão escala compacta)
  enquanto a tela estava sendo tocada.
- `web/components/AdminNav.tsx` — item novo "Gestores de IA avulso" no grupo **Financeiro**
  (antes a página só era acessível por link direto, sem nenhum item de menu).

## Desconto por assinante no pacote avulso "Gestores de IA" (2026-10-17)

Pedido do Sr Stark depois de ver a tela de métricas (onda anterior): admin poder dar
desconto — valor fixo em R$, percentual, ou preço cheio — pra um assinante específico.
Preço base continua fixo em `lib/gestoresIaAvulsoPlanos.ts`
(`VALOR_GESTORES_IA_AVULSO_MENSAL`); as colunas novas só guardam a REGRA do desconto, o
valor final é sempre calculado em código (`calcularValorMensalGestoresIaAvulso`), nunca
guardado como número solto.

- `calculadora_assinantes.gestores_ia_desconto_tipo` (`'valor'|'percentual'|null`) +
  `.gestores_ia_desconto_valor numeric` — `web/scripts/add-calculadora-assinante-gestores-ia-desconto.sql`.
- `fn_gestores_ia_avulso_desconto_set(p_assinante_id, p_tipo, p_valor)` —
  `SECURITY DEFINER`, só `service_role`. Único caminho que escreve essas colunas.
- **Achado crítico corrigido no mesmo commit**: o processor do webhook do PIX
  (`lib/gestoresIaAvulsoPixProcessor.ts`, função `processarGestoresIaAvulsoPlanoPago`)
  comparava o valor pago no Mercado Pago contra a constante fixa — com desconto, o
  assinante pagaria menos e o webhook **recusaria silenciosamente** reconhecer o
  pagamento (dinheiro entraria, conta nunca renovaria). Corrigido pra buscar o desconto do
  assinante (`fn_gestores_ia_avulso_assinante_por_user_id`, já devolve as colunas novas por ser
  `select *`) e comparar contra o valor esperado dele, não mais o fixo.
- `app/api/gestores-ia-avulso/planos/route.ts` — `GET` agora exige auth (antes era público,
  sem uso real no front) e devolve o valor real do assinante; `POST` cobra esse mesmo valor
  no PIX em vez da constante. Valor nunca vem do client — sempre calculado no servidor a
  partir do que está no banco.
- `app/seller/gestores-ia-avulso/planos/page.tsx` — busca o valor real via `GET` em vez de
  importar a constante direto, pros cards Mensal/Anual refletirem o desconto do assinante.
- `app/api/org/gestores-ia-avulso/assinantes/[id]/desconto/route.ts` (`POST`) —
  `requireAdmin`, valida tipo/valor (percentual ≤100, valor em R$ < preço cheio) antes de
  chamar a RPC.
- `app/admin/gestores-ia-convites/page.tsx` — coluna "Desconto" (mostra "X% off"/"RS off" +
  valor efetivo) + botão "Dar desconto"/"Editar desconto" abrindo modal (preço cheio / valor
  fixo / percentual, com preview do valor final antes de salvar).
- **Segurança conferida direto no banco antes de codar** (não assumida): `calculadora_assinantes`
  tem RLS ligada com zero policies — `anon`/`authenticated` têm `rolbypassrls: false`, então
  mesmo com grant de tabela (padrão Supabase) ficam 100% bloqueados; só `service_role`
  (`rolbypassrls: true`, nunca sai do servidor) acessa. RPC testada direto no banco (set +
  list + reset) antes de considerar pronta.

## Paginação real em `/api/org/sellers` (performance, 2026-10-17)

Parte da onda de performance (ver `project_performance_sistema_pesado` na memória): rota
buscava todos os sellers da org sem `.range()`/limite. Corrigido com `page`/`limit` +
`count: "exact"`, resposta virou `{items, total_count}` (antes era array solto — único
consumidor, `app/admin/sellers/page.tsx`, atualizado junto, com a mesma barra de paginação
já usada em `fornecedor/pedidos`/`seller/pedidos`).

**Por que as outras 3 rotas do plano original ficaram de fora desta leva**
(`seller/catalogo`, `fornecedor/produtos`, `org/catalogo/search`): as telas que consomem
essas três (`seller/produtos`, `fornecedor/produtos`, `admin/catalogo`) fazem busca e
agrupamento (SKU-pai + variantes) **client-side**, em cima do catálogo inteiro carregado de
uma vez. Paginar a API sem redesenhar a busca/agrupamento quebraria a forma como a tela
agrupa variante por produto hoje — não é um fix mecânico de `.range()`, é mudança de
arquitetura de UI. Fica registrado como pendência que precisa de conversa de produto antes,
não entra em "performance" como ganho rápido.

## Rotas dos Gestores de IA: slug de pessoa → título genérico (2026-10-17)

Em 2026-10-11 os gestores trocaram de nome de pessoa (Diogo/Andrey/Amanda/Ulisses/Laura/
Tiago Silva) pra título genérico de função (Estoque/Anúncio/SAC/ADS/Design/Gestor) **só na
UI** — rota, slug, cron job e arquivo interno continuaram com o nome antigo de propósito,
pra evitar o custo/risco do rename (ver skill `dropcore-gestores-ia`). Em 2026-10-17 essa
decisão foi revertida a pedido do Sr Stark: rota, pasta, cron e a maior parte dos arquivos
internos agora usam o nome genérico também. **Referências a "Andrey"/"Amanda"/"Ulisses"/
"Diogo"/"Tiago Silva" em entradas de changelog anteriores a esta seção continuam como
estavam na época** (histórico, não reescrito) — não são mais os nomes reais de rota/arquivo
hoje.

- **Slug novo** (fonte única: `web/lib/ai/gestorPerfis.ts`, tipo `GestorSlug`): `diogo`→
  `estoque`, `andrey`→`anuncio`, `amanda`→`sac`, `ulisses`→`ads`, `tiago-silva`→`gestor`,
  `laura`→`design` (gestor ainda `ativo: false`, sem rota avulso).
- **Hub** (`/seller/gestores-ia/[gestor]`): só a comparação de slug mudou
  (`perfil.slug === "estoque"` etc. em `[gestor]/page.tsx`); rota já era dinâmica via
  `gestorPerfis.ts`, não tinha pasta física por gestor.
- **Avulso**: pastas de página e de API renomeadas juntas (`git mv`, histórico preservado):
  `app/seller/gestores-ia-avulso/{andrey,amanda,ulisses,tiago}` →
  `{anuncio,sac,ads,gestor}` (estoque já era `estoque`) e o mesmo em
  `app/api/gestores-ia-avulso/`. Arquivos `lib/ai/gestorAvulso{Andrey,Amanda,Ulisses}Rodar.ts`
  viraram `gestorAvulso{Anuncio,Sac,Ads}Rodar.ts` (nomes de função internos não mudaram).
- **Cron em produção**: pg_cron não tem rename direto de job (`cron.alter_job` não muda
  nome) — os 4 jobs afetados foram recriados via `cron.unschedule` + `cron.schedule` com
  nome/URL novos, mesmo horário/lógica (`web/scripts/rename-cron-gestores-ia-avulso-rotas.sql`).
  `gestores-ia-avulso-estoque` e `gestores-ia-avulso-resumo-diario` já tinham nome genérico,
  não mudaram.
- **Redirects**: `next.config.ts` ganhou `redirects()` (308) de cada rota de página antiga
  do avulso pra nova — cobre favorito salvo e o CTA do e-mail de resumo diário já enviado
  pra assinante real antes do rename (o CTA em si também foi atualizado pro link novo em
  `lib/ai/gestorNotificacaoAvulso.ts`).
- **Escritório 3D e chat da IA**: `SellerGestoresIaEscritorio3D.tsx` teve o tipo interno
  `NomeGestor` e as chaves de config renomeadas junto (`Diogo`→`Estoque` etc. como string,
  não só label); `gestorTiagoChatTools.ts`/`gestorTiagoChatToolsAvulso.ts` tiveram a
  descrição/enum da tool `consultar_gestor` atualizados — o texto que o modelo Anthropic lê
  não cita mais nome de pessoa.
- **Fora do escopo do rename**: rotas de *ação* dentro de cada gestor (ex.
  `/api/seller/gestores-ia/ulisses-preferencias`, `/api/seller/gestores-ia/ulisses-aplicar-*`)
  continuam com o nome antigo — são endpoints internos, não a identidade/slug do gestor.
  Valores gravados em `seller_ai_runs.gestor`/`calculadora_assinante_ai_runs.gestor`
  (`estoque_fulfillment`, `anuncios_seo`, `reputacao`/`reputacao_atendimento`, `ads`) também
  não mudaram — já eram nomes funcionais, nunca usaram nome de pessoa.

## Log + retry de falha de sync com o Mercado Livre (2026-10-24)

Achado real: venda no anúncio do seller Vinz Collection (SKU DJU005003, item
`MLB5022127077`) nunca gerou pedido no DropCore — sem nenhum log/alerta, só descoberto
comparando manualmente o estoque real do ML (API) com o ledger do DropCore. Até aqui, falha
de push de estoque pro ML (`sellerMercadoLivreSyncEstoque.ts`) ou de ingestão de pedido do
ML (`mercadoLivrePedidosReconciliacao.ts`) só virava `console.error`, perdido em produção.

- **Tabela `ml_sync_falhas`** (`web/scripts/create-ml-sync-falhas-log-retry.sql`): log de
  falha, `tipo` (`estoque_push` | `pedido_ingest`), `sku`/`ml_item_id` ou
  `referencia_externa` (order id do ML, sem prefixo `ml:`), `tentativas`/`max_tentativas`,
  `status` (`pendente`/`resolvido`/`esgotado`). RLS: 1 policy `SELECT` usando
  `fn_user_can_access_seller` (mesma trava de `erp_event_logs`); escrita só via RPC
  `SECURITY DEFINER`, grant só `service_role` (regra 9 do CLAUDE.md).
- **RPCs**: `fn_ml_sync_falha_registrar` (insere ou soma tentativa numa falha pendente
  igual — unique index parcial em `seller_id, tipo, sku, referencia_externa WHERE
  status='pendente'`), `fn_ml_sync_falha_listar_pendentes`, `fn_ml_sync_falha_marcar_resultado`.
  Helpers TS em `web/lib/mlSyncFalhas.ts`.
- **Cron novo `dropcore-ml-sync-retry`** (a cada 15 min, lock advisory `913019`,
  `web/app/api/cron/ml-sync-retry/route.ts` → `web/lib/mlSyncRetry.ts`): reprocessa cada
  falha pendente reusando o pipeline real (`syncMercadoLivreEstoqueSkusSeller` ou
  `ingerirPedidoMercadoLivrePorSeller`), marca resolvido ou soma tentativa.
- **`mercadoLivrePedidosReconciliacao.ts`**: janela de busca de pedido recente foi de 3h→24h
  (3h não dava margem pra cobrir uma rodada perdida por erro pontual) + isolamento de erro
  por seller e por pedido dentro do loop (1 exceção não trava mais os sellers seguintes na
  mesma rodada) + toda falha de ingestão agora grava em `ml_sync_falhas`.
- **`mercadoLivreApiClient.ts`**: nova `mlBuscarTodosItensAtivosEPausados` (usada só pelo
  sync de vínculo SKU↔anúncio, `mercadoLivreSkuSync.ts`) — anúncio que o próprio ML pausa
  sozinho por `available_quantity` zerar (`sub_status: out_of_stock`) some da busca
  `status=active`; incluir `paused` garante que o vínculo não fique órfão quando reabastecer.

## Log de sync (sucesso ou falha) de estoque com o Mercado Livre (2026-10-25)

Achado real: fornecedor Djulios ajustou estoque de um SKU (DJU005013) e não havia forma do
admin confirmar que o push chegou no anúncio do seller (Vinz Collection) sem acesso à conta
Mercado Livre dele — `ml_sync_falhas` só registra problema (fila de retry), nunca sucesso.

- **Tabela `ml_sync_log`** (`web/scripts/create-ml-sync-log-estoque.sql`): uma linha por
  tentativa de push de estoque pro ML (sucesso ou falha) — `seller_id`, `fornecedor_id`,
  `sku`, `ml_item_id`, `estoque_enviado`, `sucesso` (bool), `erro`, `criado_em`. Tabela
  separada de `ml_sync_falhas` de propósito: aquela foi desenhada em torno de "toda linha é
  pendência" (índice único parcial + RLS parcial em `status='pendente'`), misturar log de
  sucesso ali quebraria essa suposição. RLS: 1 policy `FOR ALL` cobrindo
  `fn_user_can_access_seller` OU `fn_user_can_access_fornecedor` (fornecedor também lê o
  próprio histórico); escrita só via RPC `SECURITY DEFINER`, grant só `service_role`.
- **RPCs**: `fn_ml_sync_log_registrar` (insert simples) e
  `fn_ml_sync_log_listar_por_fornecedor` (lista por `fornecedor_id`, filtro opcional por
  `sku`, join com `sellers` pro nome). Helpers TS em `web/lib/mlSyncLog.ts`.
- **`sellerMercadoLivreSyncEstoque.ts`**: `syncMercadoLivreEstoqueSkusSeller` agora chama
  `registrarMlSyncLog` pra cada SKU de cada item pushado, sucesso ou falha (antes só
  gravava em caso de falha, via `registrarMlSyncFalha`).
- **UI**: painel colapsável "Últimos envios de estoque pro Mercado Livre" em
  `/fornecedor/produtos` (`web/components/fornecedor/FornecedorMlSyncLogPanel.tsx`, lido via
  `GET /api/fornecedor/ml-sync-log`) — mostra SKU, seller, valor enviado, horário e
  sucesso/erro sem precisar logar na conta ML do seller.

## Motivo real de falha ao buscar etiqueta ML (2026-10-27)

Achado investigando pedidos presos do seller Vinz Collection (nota fiscal do ML com erro na
emissão — etiqueta só libera depois dela, às vezes dias depois). `mlBuscarEtiquetaPdf`
(`mercadoLivreApiClient.ts`) descartava o corpo de erro da API e devolvia só `null`; o cron
(`etiquetaMlRetry.ts`) não tinha como saber *por quê* uma etiqueta não chegava, só contava
mais uma tentativa.

- **Coluna nova `pedidos.etiqueta_ml_ultimo_erro text`**
  (`web/scripts/add-etiqueta-ml-ultimo-erro.sql`) — texto/código devolvido pelo ML na última
  tentativa falha (ex.: `NOT_PRINTABLE_STATUS`, erro de nota fiscal), sobrescrito a cada
  rodada do cron; `null` quando a etiqueta chega.
- `mlBuscarEtiquetaPdf` passou a devolver `{ pdfBase64, erro }` em vez de só
  `string | null` — `erro` só é usado pra log/alerta, nunca pra decidir fluxo.
- `etiquetaMlRetry.ts` grava `etiqueta_ml_ultimo_erro` a cada tentativa sem sucesso, e passa
  o motivo pro alerta que já ia pro admin (`notifyAdminsEtiquetaMlFalha`, novo campo opcional
  `erro_ml` — entra na mensagem e no `metadata` da notificação).

**De quebra, mesmo achado (2026-10-27) — formato errado na impressora térmica do
fornecedor:** `GET /shipment_labels?response_type=pdf` com 1 `shipment_id` devolve 2
páginas — a etiqueta real + uma "lista de coleta" (resumo interno do ML pro centro de
distribuição, não é pra sair impresso) — sem nenhum parâmetro de API pra pedir só a
etiqueta. Era essa 2ª página (tamanho/formato diferente) que saía junto na impressora
térmica do fornecedor, divergindo do formato da UpSeller (que manda só a etiqueta).
`mlBuscarEtiquetaPdf` agora usa `pdf-lib` pra cortar o PDF pra só a página 1 antes de
salvar em `etiqueta_pdf_base64` — se o corte falhar por qualquer motivo, usa o PDF
original sem quebrar o fluxo (fallback silencioso, só loga). Não muda nada do caminho da
Olist (`olistTinyApi.ts`), que é uma API diferente.

**Correção no mesmo dia (2026-10-27, depois de comparar prints lado a lado com o Sr
Stark):** cortar a página não bastou — mesmo com só 1 página, a etiqueta do ML ainda saía
reta (sem rotação), diferente do formato físico da UpSeller (que sai rotacionada 90° pra
bater com a orientação da impressora térmica). Sr Stark confirmou que o problema real era
só a rotação, não a página extra em si nem anexar nota fiscal (DANFE) — isso NÃO foi
pedido, não replicar sem perguntar de novo. `mlBuscarEtiquetaPdf` agora sempre recria a
página 1 num doc novo com `pagina1.setRotation(degrees(90))`, independente de o PDF
original ter 1 ou 2 páginas.

## Detecção de devolução ML (2026-10-29)

Achado real: o seller Vinz Collection teve uma devolução no Mercado Livre que não apareceu
em nenhuma tabela do DropCore (`financial_ledger`, `pedido_eventos`,
`seller_ai_disputas_fornecedor`, `erp_event_logs`). Causa raiz: o único código que lia
"claims" (reclamações) do ML era o da Amanda (gestor de reputação), que descarta de
propósito reclamação sem foto/evidência anexada — e "sem foto" é exatamente o caso mais
comum de devolução real ("cliente mudou de ideia"). Além disso, o Vinz estava com o add-on
de Gestores de IA desligado, então o pipeline da Amanda nem rodava.

Solução: pipeline novo, determinístico (sem IA/gestor nenhum envolvido), que roda pra TODO
seller com `seller_mercadolivre_integrations` ativa, independente de add-on/saldo/teto de
gasto — devolução é risco financeiro, não feature paga. Deliberadamente separado do código
da Amanda (`gestorDisputasFornecedorDados.ts`), que continua intocado.

- **Tabela** `seller_ml_devolucoes_detectadas` (`add-seller-ml-devolucoes-detectadas.sql`):
  `org_id`, `seller_id`, `ml_claim_id` (unique), `ml_resource`, `ml_resource_id`,
  `ml_reason_id`, `ml_rules_engine_triage text[]`, `criterio`
  (`'repentant'|'sem_evidencia'`), `pedido_id`/`ledger_id` (nullable — pode não resolver
  pedido, ex. Olist quebrado), `notificado_em`. RLS ligada, sem policy (deny-all) — acesso
  só via RPC.
- **RPCs** (`SECURITY DEFINER`, `grant execute to service_role`, nunca `authenticated`):
  `fn_ml_devolucao_detectada_claim_ids_existentes` (batch lookup de claims já conhecidos),
  `fn_ml_devolucao_detectada_registrar` (insert atômico `ON CONFLICT (ml_claim_id) DO
  NOTHING`, retorna `ja_existia`/`devolucao_id` — evita notificação duplicada em corrida de
  webhooks), `fn_ml_devolucao_detectada_marcar_notificado`.
- **Índice** novo `idx_pedidos_seller_marketplace_numero` — lookup usado por mais de um
  pipeline (reconciliação de cancelamento, disputa fornecedor, e esta detecção).
- **Critério de classificação** (`web/lib/mlDevolucaoDeteccao.ts`): `rules_engine_triage`
  (de `mlBuscarMotivoReclamacao`) contém `"repentant"` OU zero evidências anexadas
  (`mlBuscarEvidenciasReclamacao`). Pode precisar calibração depois de ver volume real em
  produção — não há staging pra validar antes.
- **Gatilho**: `web/app/api/webhooks/mercadolivre/route.ts`, tópico `"claims"` — chama
  `detectarDevolucaoMlPorMlUserId` em paralelo com `reprocessarAmandaPorMlUserId`, sem
  nenhum gate de add-on/saldo/teto.
- **Resolução claim→pedido/fornecedor**: `web/lib/mercadoLivreClaimResolucao.ts` (novo,
  independente — não reaproveita nem altera `gestorDisputasFornecedorDados.ts`).
- **Notificações**: `devolucao_ml_provavel_seller` (seller, via
  `notifySellerPedidoAtencao.ts`, agora aceita `pedido_id: string | null`) e
  `devolucao_ml_provavel_admin` (admin, `web/lib/notifyAdminsDevolucaoMl.ts`) — registrados
  em `NOTIFICATION_TIPOS_POR_CONTEXTO` (`notificationContextFilter.ts`) e em severidade/
  ícone/link no `NotificationBell.tsx`.
- **V1 só notifica** — nenhuma mutação em `financial_ledger`/`pedidos.status`. Confirmação
  de devolução continua 100% manual via `/admin/devolucoes`.
- **Fora de escopo**: devolução via Olist/Bling (problema separado — Olist do Vinz está
  quebrado desde set/2026, `"Plano não tem acesso a API"`); cron de rede de segurança pro
  caso do webhook falhar pontualmente (a própria rotina já rebusca todos os claims abertos
  a cada chamada, não só o do payload, então a lacuna residual é pequena).

## Liberação automática de saldo em devolução — 48h (2026-10-29)

Decisão do Sr Stark: a liberação de dinheiro bloqueado numa devolução (`EM_DEVOLUCAO` →
`DEVOLVIDO` em `financial_ledger`) deixa de ser só manual. O fornecedor ganha ação direta no
portal dele pra confirmar recebimento "tudo certo" (libera na hora) ou contestar (defeito/
produto errado, com foto — trava a liberação automática, cai pro admin decidir manual como já
era antes). Se o fornecedor não fizer nada em **48h** contadas a partir do momento que o admin
registra `EM_DEVOLUCAO`, o sistema libera o valor pro seller sozinho. O gatilho é só
`em_devolucao_desde` (controlado por nós) — não existe confirmação do ML de que a devolução
chegou fisicamente no fornecedor.

- **Colunas novas em `financial_ledger`** (`add-financial-ledger-devolucao-prazo-fornecedor.sql`):
  `em_devolucao_desde`, `fornecedor_confirmou_recebimento_em`, `fornecedor_contestou_em`,
  `fornecedor_contestacao_texto`, `fornecedor_contestacao_evidencias_paths` (`text[]` — trocou
  de `fornecedor_contestacao_foto_path` (1 string) pra array em
  `add-devolucao-contestacao-multiplas-evidencias.sql`, 2026-11-03: fornecedor pode mandar
  várias fotos e vídeo, não só 1 foto).
- **RPCs** (`SECURITY DEFINER`, `grant execute to service_role`, atômicas via `for update`
  dentro da própria função — substitui o padrão insert-depois-rollback em nível de app usado
  no PATCH do admin):
  - `fn_devolucao_fornecedor_confirmar(p_ledger_id, p_fornecedor_id)` — fornecedor confirma,
    libera na hora.
  - `fn_devolucao_fornecedor_contestar(p_ledger_id, p_fornecedor_id, p_texto, p_evidencias_paths text[])` —
    registra contestação, **não muda status**, trava a liberação automática.
  - `fn_devolucao_liberar_automatico(p_ledger_id)` — chamada pelo cron, reconfere status/prazo/
    contestação de novo antes de mexer em dinheiro (defesa contra corrida com uma contestação
    de última hora).
- **Cron** `dropcore-devolucao-liberacao-automatica` (hora em hora) →
  `/api/cron/devolucao-liberacao-automatica` → `web/lib/devolucaoLiberacaoAutomatica.ts` —
  seleciona `EM_DEVOLUCAO` com `em_devolucao_desde` > 48h atrás e sem contestação, libera e
  notifica seller + fornecedor. Lock advisory `913020`.
- **Tela do fornecedor** `/fornecedor/devolucoes` (não está no menu principal, só acessível via
  link da notificação — mesmo padrão de `/fornecedor/disputas`) — lista `EM_DEVOLUCAO` do
  fornecedor logado com prazo visível, botões "Chegou tudo certo" / "Chegou com defeito/outra
  coisa" (texto + foto opcional, reaproveita o bucket `disputas-evidencias` já existente, path
  novo `fornecedor-contestacao/{ledger_id}/evidencia.ext`).
- **Rotas**: `GET /api/fornecedor/devolucoes`, `POST /api/fornecedor/devolucoes/[id]/confirmar`,
  `POST /api/fornecedor/devolucoes/[id]/contestar` (`FormData`, mesma validação de tipo/tamanho
  do upload de evidência da Amanda).
- **PATCH do admin** (`/api/org/financial/ledger/[id]`) passou a gravar `em_devolucao_desde` ao
  marcar `EM_DEVOLUCAO` e a notificar o fornecedor (`notifyFornecedorDevolucao.ts`).
- **Notificações novas**: `devolucao_registrada_fornecedor`, `devolucao_liberada_automatico_seller`,
  `devolucao_liberada_automatico_fornecedor` — registradas em `notificationContextFilter.ts` e
  `NotificationBell.tsx`.
- **Fora de escopo**: nenhuma mudança no fluxo manual do admin (continua podendo agir a
  qualquer momento, inclusive depois de uma contestação); decisão do admin sobre contestação
  continua manual, sem prazo.

## Devolução ML — fase 2: trava automática, atribuição certa, visibilidade (2026-10-30)

Testando a fase 1 com dado real do Galileus, achamos 3 problemas que mudaram o desenho:
`pedidos.fornecedor_id` sempre carimbado com o fornecedor "oficialmente conectado" do seller
mesmo quando o SKU é de outro fornecedor (Galileus conectado ao Consenso, mas vende produto
Djulios — confirmado 20/20 pedidos com SKU `DJU...` gravados com `fornecedor_id` errado); a
devolução física demora 10+ dias pra chegar no fornecedor, então nenhum prazo curto pode
ancorar em "quando travamos o dinheiro"; e `pedidos.status` nunca era escrito como
`'devolvido'` em lugar nenhum do código, diferente do padrão já usado pra cancelamento.

- **Atribuição de fornecedor corrigida**: `resolverPedidoEFornecedorPorReclamacao`
  (`mercadoLivreClaimResolucao.ts`) agora tenta o catálogo real
  (`seller_mercadolivre_sku_map`→`skus`) **antes** de `pedido.fornecedor_id` (antes era o
  contrário, e como sempre tem pedido, o catálogo nunca era consultado). `fornecedor_id`
  resolvido passa a ser persistido em `seller_ml_devolucoes_detectadas.fornecedor_id` (fase 1
  descartava com `void fornecedorId`). Quando não dá pra resolver nem pelo catálogo nem pelo
  pedido, `pedidos.status = 'devolucao_sem_fornecedor'` (mesmo padrão visual de "produto fora
  do catálogo": mostra o problema, não esconde nem escolhe errado, botão "Chamar Admin").
- **RPCs de confirmar/contestar do fornecedor** (`fn_devolucao_fornecedor_confirmar`/
  `_contestar`) agora aceitam como dono tanto `financial_ledger.fornecedor_id` quanto o
  `fornecedor_id` resolvido em `seller_ml_devolucoes_detectadas` — sem isso, o fornecedor
  certo (Djulios) via a devolução na tela dele mas a RPC rejeitava por não bater com o
  `fornecedor_id` (errado) do ledger.
- **Trava automática, sem clique do admin**: `fn_devolucao_auto_travar(p_ledger_id)` —
  chamada direto por `mlDevolucaoDeteccao.ts` quando o pedido resolvido tem `ledger_id`
  (nem todo pedido tem: "produto fora do catálogo" nunca gera saldo). Grava
  `financial_ledger.em_devolucao_status_anterior` (de onde veio) + `pedidos.status =
  'em_devolucao'`. Nova coluna `em_devolucao_status_anterior` existe só pra isso — reverter
  sem ter que adivinhar o estado de origem.
- **Destrava sozinho**: `fn_devolucao_auto_destravar(p_ledger_id)` — chamada por
  `reavaliarDevolucoesAbertasPorMlUserId` (roda junto com a detecção a cada webhook de
  "claims" desse seller), usando `mlReclamacaoAindaAberta` (já existia, testado) pra ver se a
  reclamação fechou sem o fornecedor ter confirmado/contestado nada — se fechou, reverte pro
  status anterior.
- **"Devolução não procede"**: `fn_devolucao_admin_manter_venda(p_ledger_id)` + rota
  `POST /api/org/financial/ledger/[id]/manter-venda` + botão em `/admin/devolucoes` — caminho
  que faltava (só existia "devolve pro seller"); dinheiro volta pro fluxo normal de repasse
  pro fornecedor.
- **Liberação automática por tempo (48h) pausada**: `LIBERACAO_AUTOMATICA_HABILITADA = false`
  em `devolucaoLiberacaoAutomatica.ts` — confirmado que devolução física demora 10+ dias,
  então qualquer prazo curto ancorado na trava (agora automática) dispararia antes da entrega
  real. Fica assim até calibrar um sinal real de entrega (log em `mlDevolucaoCalibracaoLog.ts`).
- **Visibilidade de valor retido** nas 3 pontas, tudo opcional/aditivo (ninguém que já lê os
  campos antigos quebra):
  - Seller: `fn_seller_saldo_from_ledger` ganha 4ª coluna `saldo_bloqueado_devolucao`;
    `sellers.saldo_bloqueado_devolucao` (coluna nova, sincronizada pela trigger
    `fn_sync_seller_saldo_from_ledger`); exposto em `/api/seller/me` e no card "Bloqueado" do
    dashboard.
  - Fornecedor: `fornecedorRepasseList.ts` passa a incluir `EM_DEVOLUCAO` na query de preview
    (antes só ENTREGUE/AGUARDANDO_REPASSE) e separa `valor_retido_devolucao`, mostrado no
    card "Repasses futuros".
  - Admin: `fn_org_dashboard_pro_30d` ganha `retido_devolucao` (3º agregado, mesmo filtro de
    janela/e_teste dos outros dois) — **replicado também no fallback TypeScript**
    `orgDashboardProLegacy.ts` (achado: esse fallback existe e duplicaria o bug se só o SQL
    fosse corrigido). Nova seção no dashboard admin, abaixo do grid PAGO/pendente existente
    (não mexe nele).
- **Selo "Em devolução"/"Devolvido" no card do pedido**: `pedidos.status` passa a ser escrito
  de verdade (`em_devolucao`/`devolvido`/`devolucao_sem_fornecedor`, novos valores na
  constraint) nas transições de ledger — antes nenhum código escrevia isso, diferente do
  padrão já usado em `fn_pedido_cancelar_estorno` pra `'cancelado'`. Refletido em
  `statusLabel`/`STATUS_PILL` nas 3 telas de Pedidos (seller/fornecedor/admin).
- **Filtro "Devolução (N)"**: `fn_seller_pedidos_lista`/`fn_fornecedor_pedidos_lista` ganham
  `total_count_devolucao` (contagem independente do filtro ativo, via `count(*) filter`) —
  chip novo nas telas de Pedidos, alterna o filtro pra `em_devolucao`.
- **Fora de escopo**: causa raiz da atribuição errada no pipeline de criação do pedido em si
  (`submitSellerErpPedido.ts`/sync Olist) — sistêmico, afeta todo o financeiro do Galileus,
  não só devolução, mudança grande demais pra essa entrega.

## Devolução sem claim — calibração + rastreabilidade do repasse pro fornecedor (2026-10-31)

Investigando uma devolução real da Vinz Collection (comprador devolveu direto na logística,
"me arrependi da compra", sem abrir reclamação formal), confirmamos um buraco estrutural: a
detecção inteira (fase 1/2) só escuta `claims` do ML — nunca veria esse caso. Travamos esse
ledger manualmente (`fn_devolucao_auto_travar`, já existia) e, em paralelo, discutindo o que
acontece quando a devolução só é percebida depois do repasse já ter saído, achamos que a
rastreabilidade pro fornecedor (por que recebeu menos) também tinha buraco.

- **Calibração "sem claim"**: cron novo `dropcore-calibracao-devolucao-sem-claim` (1x/dia,
  `add-calibracao-devolucao-sem-claim-cron.sql`, lock advisory 913021) roda
  `processarCalibracaoDevolucaoSemClaim` (`devolucaoSemClaimCalibracao.ts`) — snapshot
  (order + shipment, mesmo allowlist seguro da calibração de claim) de todo pedido
  entregue/em devolução sem repasse ainda (janela 60 dias), gravado em
  `ml_devolucao_calibracao_log` (tabela já existente). Só observa, não trava dinheiro, não
  notifica, não decide nada — objetivo é achar o campo real que sinaliza "devolução sem
  claim resolvida" quando a devolução real da Vinz se resolver (prevista entre 2 e 5/11), pra
  só então desenhar a regra de detecção de verdade.
- **Achado de segurança (recorrente)**: `GRANT EXECUTE ... TO postgres` sozinho não revoga
  `anon`/`authenticated` — toda função `SECURITY DEFINER` nasce aberta por default do
  Supabase, mesmo quando só recebe grant explícito pra outro role. Corrigido nos 2 locks
  novos (913021); os ~10 locks de cron já existentes (`dropcore_try_ml_pedidos_reconciliacao_lock`
  e similares) têm o mesmo problema — não corrigidos ainda (risco baixo: só dá pra
  travar/destravar o advisory lock do cron, não expõe dado), registrado como pendência.
- **`financial_debito_descontar.pedido_id` corrigido**: a coluna existia desde
  `financial-module-v2.sql` mas o único insert (`/api/org/financial/devolucao-pos-repasse`)
  nunca a preenchia — débito ficava sem referência ao pedido que causou ele. Agora grava.
- **Notificação no momento certo**: `notifyFornecedorDebitoDevolucao.ts` — dois avisos que
  não existiam: quando o débito é **registrado** (ciclo futuro, ainda vai descontar) e quando
  é **efetivamente descontado** no fechamento do `repasse-semanal` (resumo por fornecedor,
  um pedido por linha, nunca um valor solto sem explicação).
- **Extrato por ciclo pro fornecedor**: `fn_fornecedor_repasse_detalhe(p_org_id,
  p_fornecedor_id, p_ciclo_repasse)` — RPC nova (`add-fornecedor-repasse-detalhe-rpc.sql`),
  retorna vendas (`PAGO`) + débitos de devolução (`descontado=true`) daquele ciclo, cada um
  com o pedido original. Exposta via `GET /api/fornecedor/repasse-detalhe`. UI: cada linha de
  "Repasses" no dashboard do fornecedor agora expande (clique) mostrando pedido a pedido —
  débito em destaque vermelho, vendas normais embaixo. Resolve "por que recebi menos essa
  semana" sem precisar abrir chamado.
- **Fora de escopo (ainda)**: criação automática do débito pós-repasse continua manual
  (admin digita `ledger_id` em `/devolucao-pos-repasse`) — quando a detecção automática
  (claim + sem-claim) confirmar devolução de ledger já `PAGO`, deveria criar o débito sozinha;
  não construído ainda, fica pro próximo passo depois de calibrar o sinal real.

## Telas de Pedidos (fornecedor + seller) — abas, busca e período (2026-11-01)

A pedido direto do Sr Stark, consolidou a navegação de `/fornecedor/pedidos` e
`/seller/pedidos` (dropdown de status único + chip solto "Devolução (N)") numa barra de abas
no topo (ícone + label + contador, sublinhado verde no item ativo — formato copiado de um
print do próprio seletor de métricas do Mercado Livre), mais busca por texto e filtro de
período (presets + calendário personalizado).

- **`fn_fornecedor_pedidos_lista`** e **`fn_seller_pedidos_lista`**: `p_status` virou
  `text[]` (antes `text`) — cada aba pode cobrir vários status reais de uma vez (ex:
  "Devolução" = `em_devolucao`+`devolvido`+`devolucao_sem_fornecedor`). As duas ganharam
  `p_desde`/`p_ate` (período) + busca por texto: fornecedor usa `p_seller_nome` (busca por
  seller, já que atende vários); seller usa `p_produto` (busca em `pedidos.nome_produto` —
  `p_fornecedor_nome` foi cogitado e descartado, hoje cada seller só tem 1 fornecedor
  conectado, filtrar por ele não muda a lista em nada). Contagem de
  cada aba agora vem tudo numa RPC só (`total_count_geral`, `total_count_pra_enviar` etc.,
  calculados numa CTE `base` antes do filtro de `p_status`, pra não ficar errado quando o
  filtro de busca/período também está ativo) — regra 4 do CLAUDE.md (1 RPC por tela).
- **Fornecedor** ganhou `ledger_id` na RPC (não tinha) — o card do pedido em devolução agora
  mostra os botões "Chegou tudo certo"/"Chegou com defeito" direto ali (componente
  `FornecedorDevolucaoAcoes.tsx`), puxando o `ledger_id` certo. `/fornecedor/devolucoes`
  (a página) foi **removida** (2026-11-02: inicialmente virou redirect, depois confirmado
  que não sobrava link interno nenhum pra ela — mesmo achado do caso admin — e removida de
  vez, sem redirect). As rotas de API (`/api/fornecedor/devolucoes/...`) continuam existindo
  normalmente, só a tela própria que sumiu.
- **Seller**: o filtro sintético antigo "etiqueta_buffer_ml" (não é `pedidos.status` real, é
  `enviado` + sem etiqueta + canal ML) saiu do seletor — a aba "Pra enviar" agora cobre todo
  `enviado` junto; a info de buffer continua visível no banner do próprio card, só não é mais
  um filtro isolado. A reserva sintética "aguardando pagamento" (`estoque_reservas`, não é
  `pedidos.status` real) entra nas abas "Todos" e "Pendências" — a API soma a contagem dela
  por cima do que a RPC devolve (RPC não sabe nada sobre `estoque_reservas`). Busca do seller
  é por `p_produto` (`pedidos.nome_produto` — busca por fornecedor foi cogitada e descartada,
  hoje cada seller só tem 1 fornecedor conectado, não filtraria nada).
- **`PeriodoPersonalizadoModal.tsx`** (`components/fornecedor/`, reaproveitado também no
  seller): popover de calendário ancorado no botão "Personalizado" (não modal central) — clica
  no dia inicial, depois no final; replica o formato do seletor de data do Mercado Livre
  (mês/ano no meio, setas `‹ ›` nas pontas, DOM/SEG/TER/QUA/QUI/SEX/SÁB).
- **Achado de segurança (recorrente)**: as duas RPCs novas nasceram abertas pra
  `anon`/`authenticated` (mesmo bug de sempre — `GRANT ... TO service_role` sozinho não
  revoga os outros roles). Fechadas no mesmo commit com `revoke all ... from public, anon,
  authenticated` explícito.
- **Destinatário real do pedido ML** (`mercadoLivrePedidoIngest.ts`): `comprador_nome`
  gravava só `buyer.nickname` (usuário do comprador na plataforma, quase sempre mascarado tipo
  "FEFACGDHB58097" por privacidade do ML — não é o nome de quem recebe o pacote). A UpSeller
  mostra nome real porque usa outro campo da API: `shipment.receiver_address.receiver_name`
  (+ `city`/`state`), o destinatário de entrega de verdade — mesmo dado que já sai impresso na
  etiqueta oficial. Ingestão agora busca o shipment (`mlBuscarShipmentDetalheBruto`, 1 chamada
  extra best-effort — se falhar, cai pro nickname mesmo, nunca bloqueia o pedido) e preenche
  `comprador_nome`/`comprador_cidade`/`comprador_uf` com o destinatário real. Só vale pra
  pedido novo a partir de agora — não retroage nos já existentes. Endereço completo/CEP
  continua de fora da tela de propósito (só vai impresso na etiqueta, não solto na UI).
  Backfill rodado uma vez via `/api/cron/backfill-destinatario-ml`: 1082 de 1083 pedidos ML
  antigos atualizados (1 falha permanente — seller sem integração ML ativa mais).

## Auditoria de devolução no admin (2026-11-02)

A pedido do Sr Stark ("tudo sobre as devoluções"), conferida a tela `/admin/devolucoes` +
`/admin/pedidos` de ponta a ponta. Achado: admin não tinha como saber **qual pedido** gerou
cada linha de devolução/débito — só o `pedido_id` interno (uuid), nunca o número do pedido,
em nenhuma das 3 listas da tela (em análise, pós-repasse pago, débitos pendentes). Mesma
lacuna que já tinha sido fechada pro fornecedor em `fn_fornecedor_repasse_detalhe`.

- `fn_org_debitos_fornecedor_pendentes_list`: ganhou `marketplace_numero` (join com
  `pedidos`) — DROP+CREATE (muda RETURNS TABLE).
- `GET /api/org/financial/ledger`: ganhou `marketplace_numero` resolvido via `.from()` direto
  (arquivo já é `.from()` de antes de 2026-10-07, não retroage pra RPC — regra 9).
- `/admin/devolucoes/page.tsx`: coluna "Pedido" nas 3 listas (desktop + mobile) — **essa
  tela foi consolidada em `/admin/pedidos` logo em seguida, ver seção abaixo**; o trabalho
  de expor `marketplace_numero` continua válido, só mudou de lugar.
- Resto já estava certo: badge/filtro de `em_devolucao`/`devolvido`/`devolucao_sem_fornecedor`
  em `/admin/pedidos` (da Fase 2), fluxo de confirmar/contestar/manter-venda/registrar-débito
  todos funcionando.

## Consolidação de /admin/devolucoes em /admin/pedidos (2026-11-02)

Mesmo padrão aplicado a fornecedor/seller mais cedo: "não faz sentido ter página separada,
quero simples igual fornecedor/seller". `/admin/devolucoes` ("Bloqueios e devoluções", mais
ampla que só devolução — cobria `BLOQUEADO`/`ENTREGUE`/`AGUARDANDO_REPASSE`/`EM_DEVOLUCAO`/
`PAGO` do `financial_ledger`) foi **removida** (não virou redirect, diferente do caso do
fornecedor — conferido que não sobrava link interno nenhum pra ela, nem notificação com URL
antiga gravada; o link do sino é montado na hora a partir do `tipo`, não fica preso ao
código antigo). Todos os pontos que linkavam pra lá (menu admin, dashboard, disputas-
fornecedor, repasse-fornecedor, sino de notificação) foram atualizados pra
`/admin/pedidos?status=devolucao` direto.

- **`GET /api/org/pedidos`**: ganhou abas (`p_status` virou lista separada por vírgula,
  mesmo grupo de fornecedor/seller: pendências/pra_enviar/enviados/devolução/concluídos/
  cancelados), busca (`busca` — nome_produto/marketplace_numero direto na tabela +
  seller/fornecedor resolvidos por nome antes via `.ilike` e combinados num `.or()`) e
  período (`desde`/`ate`). Contagem por aba via N queries `count:exact,head:true` em
  paralelo (arquivo é `.from()` de antes de 2026-10-07 — não virou RPC, regra 9 não
  retroage; manter o padrão já estabelecido no arquivo). Bug real corrigido de
  passagem: o filtro de status antigo nem aceitava `em_devolucao` na allowlist — selecionar
  "Em devolução" no dropdown antigo não filtrava nada, silenciosamente.
- **Ações de bloqueio/devolução movidas pro card** (`AcoesLedgerPedido` em
  `/admin/pedidos/page.tsx`): em vez de reconstruir a lógica, a tela busca
  `/api/org/financial/ledger?include_pago=1` + `/api/org/financial/debitos-pendentes` (as
  MESMAS rotas que a antiga `/admin/devolucoes` já usava, sem alteração) e casa por
  `pedido_id` num `Map`, client-side. "Confirmar envio" (`p.status==='enviado'`) já existia
  na tela e foi mantido; "Registrar devolução"/"Fornecedor conferiu"/"Devolução não
  procede"/"Registrar débito" são novos aqui, mesmos handlers/mensagens de confirmação da
  tela antiga, só renderizados condicionalmente conforme o `status` do ledger casado.
- **Fora de escopo**: não criou RPC nova pra `/api/org/pedidos` (arquivo grandfathered);
  `/api/org/financial/ledger` continua limitado a `.limit(100)` sem paginação própria
  (limitação pré-existente da tela antiga, não introduzida agora).

## Aba "Buffer" separada de "Pra enviar" (fornecedor + seller, 2026-11-02)

Achado do Sr Stark testando impressão real: a aba "Pra enviar" misturava pedido com
etiqueta pronta (disponível de verdade) com pedido `enviado` ainda preso no buffer
automático do próprio ML (sem etiqueta liberada ainda) — o buffer empurrava os pedidos
prontos pra baixo da lista, difícil de achar o que realmente dava pra despachar.

- **`fn_fornecedor_pedidos_lista`** e **`fn_seller_pedidos_lista`**: ganharam `p_buffer_ml`
  (`'somente' | 'excluir' | null`) — DROP+CREATE (novo parâmetro + novas colunas
  `total_count_buffer`, mais `total_count_pra_enviar` recalculado excluindo buffer). Condição
  de buffer: `status = 'enviado' and canal_venda = 'mercado_livre' and etiqueta_pdf_url is
  null and etiqueta_pdf_base64 is null` (mesma lógica de `emBufferMl()` no front, agora
  também no banco pra contagem certa por aba).
- **Abas**: nova aba "Buffer" (ícone de relógio) inserida **antes** de "Pra enviar" nas duas
  telas. "Pra enviar" passa a mandar `buffer_ml=excluir`; "Buffer" manda `buffer_ml=somente`.
  No seller, "Pra enviar" é só `enviado` (pendências já tinham aba própria), então o buffer
  sai inteiro dali.
- **Rotas**: `GET /api/fornecedor/pedidos` e `GET /api/seller/pedidos` ganham o query param
  `buffer_ml` (`somente`/`excluir`), repassado direto pra RPC; resposta `abas` ganha campo
  `buffer`.

## Aba "Erro" separada de "Pra enviar" (só fornecedor, 2026-11-02)

Mesmo achado, seguida: `erro_saldo` (seller sem saldo — pedido nem chega a ter etiqueta,
problema completamente diferente de buffer do ML) também não é "pronto pra enviar". No
seller já tinha aba própria ("Pendências"); só o fornecedor misturava. `erro_saldo` é
`pedidos.status` real (não sintético como buffer), então filtra pelo mecanismo normal de
`p_status` — só precisou de mais uma coluna de contagem.

- **`fn_fornecedor_pedidos_lista`**: `total_count_pra_enviar` agora só soma
  `pendente_estoque`+`bloqueado`+`enviado sem buffer` — `erro_saldo` sai pra
  `total_count_erro` (coluna nova). DROP+CREATE de novo (muda RETURNS TABLE).
- **Aba nova "Erro"** (ícone de engrenagem) entre "Buffer" e "Pra enviar". "Pra enviar"
  perde `erro_saldo` do array de `statuses` no front.

## Aba "Buffer" separada de "Pra enviar" (admin, 2026-11-02)

Mesmo achado aplicado em `/admin/pedidos` — pedido confirmado explicitamente pelo Sr Stark
("quero, vamos deixar organizado né"). `erro_saldo` já estava corretamente isolado na aba
"Pendências" existente do admin, então essa rodada só cobre o buffer do ML.

- **`web/app/api/org/pedidos/route.ts`** é rota grandfathered (`.from()` direto, anterior à
  regra 9) — não ganhou RPC nova, a condição de buffer é aplicada via filtro encadeado do
  query builder (`aplicarFiltroBuffer()`), não SQL puro. Cuidado já tratado: `canal_venda.neq
  .mercado_livre` sozinho não pega linha com `canal_venda` nulo (semântica de 3 valores),
  então o modo `'excluir'` usa `.or("canal_venda.is.null,canal_venda.neq.mercado_livre,
  etiqueta_pdf_url.not.is.null,etiqueta_pdf_base64.not.is.null")`.
- SELECT principal ganhou `canal_venda, etiqueta_pdf_url, etiqueta_pdf_base64`. `contarGrupo`
  ganhou segundo parâmetro `bufferFiltro` pra separar a contagem de `pra_enviar` (`'excluir'`)
  da nova `buffer` (`'somente'`).
- **Aba nova "Buffer"** (ícone de relógio) entre "Pendências" e "Pra enviar" em
  `/admin/pedidos`; "Pra enviar" manda `buffer_ml=excluir`. Resposta `abas` ganha campo
  `buffer`.

## `fn_fornecedor_pedidos_lista` — contador por pacote + contador nunca depende da listagem (2026-11-04)

`web/scripts/fix-fornecedor-pedidos-contadores-pacote-e-aba-vazia.sql`. Dois bugs reais
achados ao vivo na tela `/fornecedor/pedidos`:

- **Contadores de todas as abas zeravam junto quando a aba ativa não tinha nenhum pedido.**
  Antes, os `total_count_*` só "pegavam carona" nas linhas que sobreviviam ao filtro da aba
  ativa + `LIMIT`/`OFFSET` (`CROSS JOIN` de `contagens` com `base` já filtrado) — se a aba
  clicada batia 0 linhas de verdade (ex.: "Pra enviar" com só 1 pedido naquele momento), o
  `CROSS JOIN` inteiro virava 0 linhas e **todos** os contadores (inclusive de abas sem
  relação nenhuma com o filtro clicado) caíam no fallback `?? 0` do `route.ts`. A lista
  ficava vazia junto, e como o selo "Etiqueta liberada" só existe dentro do `.map()` sobre os
  pedidos carregados, ele também sumia — sintoma, não um 3º bug. Corrigido separando
  `contagens`/`filtrado_total` (agregados sem `GROUP BY`, sempre 1 linha) de `paginado`
  (pode ter 0 linhas), ligados por `LEFT JOIN` — contador nunca mais depende de ter pedido
  na página atual.
- **Badge "Para retirar" mostrava um número maior que a quantidade de cards renderizados**
  (e o mesmo valia, estruturalmente, pra qualquer outra aba). Causa: o contador contava
  LINHA de `pedidos` (1 `order_id` = 1 linha), mas `route.ts:299-332` agrupa pedidos do
  mesmo `marketplace_pack_id` (comprador que leva >1 item no mesmo checkout do ML) num
  único card — ver seção "`pedidos.marketplace_pack_id`" acima. Corrigido contando por
  PACOTE (`coalesce(marketplace_pack_id, id::text)`, 1 linha representante por pacote via
  `DISTINCT ON`) em todos os `total_count_*` de aba. `total_count` (usado pra paginação e
  pro "Total X pedidos" do rodapé) continua contando linha crua de propósito — o `LIMIT`/
  `OFFSET` ainda opera em linha, o agrupamento em card só acontece depois, no `route.ts`.

`web/app/api/fornecedor/pedidos/route.ts` ajustado para ler os contadores sempre de
`rows[0]` (agora garantido existir, mesmo com a aba vazia — nesse caso vem com `id = null`)
e filtrar essa linha "sem pedido" antes de montar a listagem (`rows.filter(r => r.id !=
null)`).

**Mesmo bug confirmado e corrigido em `fn_seller_pedidos_lista`/`/api/seller/pedidos`**
(CTE irmã, mesmo desenho — `web/scripts/fix-seller-pedidos-contadores-pacote-e-aba-
vazia.sql`, mesmo ajuste em `route.ts`). As duas migrations foram aplicadas em produção em
2026-11-04. Validado com `fn_seller_pedidos_lista` chamada com org/seller inexistente: antes
teria devolvido 0 linhas (sem contador nenhum); agora devolve 1 linha com `id = null` e todos
os `total_count_*` em 0 — confirma que o `LEFT JOIN` nunca mais perde o contador.

## `fn_fornecedor_pedidos_lista` — aba "Sem estoque" separada de "Pra enviar" (2026-11-05)

`web/scripts/add-fornecedor-pedidos-aba-sem-estoque.sql`. Pedido com `status =
'pendente_estoque'` (SKU com `estoque_atual = 0`) estava dentro da aba "Pra enviar" junto
com pedido que já tem etiqueta liberada — mas não tem nada "pra enviar" nesse caso, o
fornecedor primeiro precisa reabastecer o SKU. Corrigido: `pendente_estoque` sai do filtro
`pra_enviar_status` (que agora só conta `bloqueado`) e ganha contador próprio
`total_count_sem_estoque`; `web/app/fornecedor/pedidos/page.tsx` ganhou a aba `sem_estoque`
(`statuses: ["pendente_estoque"]`) entre "Erro" e "Pra enviar"; `route.ts` repassa
`total_count_sem_estoque` em `abas.sem_estoque`.

## `fn_fornecedor_pedidos_lista` — contador por pacote com status misto (2026-11-05)

`web/scripts/fix-fornecedor-pedidos-contador-pacote-status-misto.sql`. Bug achado ao vivo
testando a aba "Sem estoque" acima: badge mostrava "Sem estoque (0)" com 1 card na lista.
Causa: pacote com >1 item (mesmo `marketplace_pack_id`) pode ter status diferente entre as
linhas — ex. pedido `2000015847033449` do fornecedor Djulios com uma linha já
`aguardando_repasse` (postada) e outra `pendente_estoque` (SKU zerado). A versão de
2026-11-04 contava o badge pegando só a linha MAIS RECENTE de cada pacote como
representante (`distinct on pack_key order by criado_em desc`) — o pacote inteiro "virava"
1 status só pro contador, mesmo tendo pendência real em outro status. Mesma classe de bug
provavelmente já afetava qualquer outro badge com pacote de status misto, não só "Sem
estoque". Corrigido trocando `distinct on` por `bool_or` agrupado por `pack_key` — o pacote
conta em TODO badge onde tiver pelo menos 1 linha daquele status. Um mesmo pacote pode
contar em >1 badge ao mesmo tempo agora, de propósito: a listagem (`filtrado`) já filtra por
linha crua, não por pacote deduplicado, então ele já aparecia (como cards diferentes) em
mais de uma aba antes dessa correção — só o contador que ficava errado. Validado ao vivo:
`total_count_sem_estoque` do pedido acima foi de 0 para 1, outros contadores (geral,
pra_enviar, enviados) continuaram iguais.

## `fornecedor_mercadolivre_integrations` — fornecedor conecta o próprio Mercado Livre, substitui Olist como fonte de estoque (2026-11-06)

`web/scripts/create-fornecedor-mercadolivre-integrations.sql`. Até aqui o fornecedor só
sincronizava `skus.estoque_atual` via Olist/Tiny (webhook + cron pull), e só o Djulios
usava isso, parado desde 2026-06-30. Problema de fundo: o fornecedor pode ter vendas FORA
do DropCore (direto no próprio Mercado Livre, ou em qualquer canal que ele reporte lá) que
corroem o estoque físico sem o DropCore nunca saber — risco real de overselling pros
sellers.

Troca: o fornecedor conecta a própria conta Mercado Livre (OAuth, mesmo padrão de
`seller_mercadolivre_integrations` mas tabela própria `fornecedor_mercadolivre_integrations`,
app ML separado — `MERCADOLIVRE_FORNECEDOR_CLIENT_ID`/`_SECRET`, mesmo precedente de
isolamento de `mercadoLivreOAuthAvulso.ts`). Um cron (`dropcore-fornecedor-mercadolivre-sync-estoque`,
a cada 5 min no piloto) lê os anúncios ativos/pausados do fornecedor no ML, extrai o
atributo `SELLER_SKU` de cada anúncio/variação (mesma lógica de
`mercadoLivreSkuSync.ts#extrairSkusDoItem`, sem tabela de mapeamento própria — lido em
tempo real a cada sync, único consumidor hoje é a escrita de estoque) e o `available_quantity`
correspondente, e substitui `skus.estoque_atual` pelo valor lido — sync completo do saldo,
não é baixa por venda (reflete reposição pra cima e venda pra baixo).

**Agregação quando o mesmo SKU aparece em >1 anúncio**: usa o MENOR valor (`Math.min`), não
soma nem usa o maior. Decisão fechada com o Sr Stark 2026-11-06: anúncios do mesmo produto
costumam ficar espelhados (ferramentas tipo Upseller sincronizam o mesmo número em todos);
se 1 anúncio ficar dessincronizado mostrando valor alto por engano, MAX inflaria estoque
fictício (overselling de verdade); MIN erra sempre pro lado seguro (subestima, nunca
superestima).

Escrita final em `skus` via RPC `fn_fornecedor_sku_estoque_mercadolivre_set` (regra 9 —
tabela/rota nova, SECURITY DEFINER, só `service_role`). As outras 4 RPCs
(`fn_fornecedor_mercadolivre_integracao_upsert/get/delete`,
`fn_fornecedor_mercadolivre_integracoes_conectadas_lista`) cobrem o CRUD da tabela de
integração. Propagação pros sellers reusa `syncOlistEstoqueFornecedorSkus`
(`web/lib/sellerOlistSyncEstoqueOnChange.ts`, genérica apesar do nome — já empurra pro ML
dos sellers também, `skipFornecedorPush: true` porque a mudança já veio do ML do
fornecedor).

Guard de exclusividade: conectar o ML é bloqueado (HTTP 409) se o fornecedor já tem Olist
ativa — evita dois crons escrevendo `estoque_atual` ao mesmo tempo com fontes divergentes.

Menu do fornecedor: aba "ERP" (`/fornecedor/integracoes-erp`) virou "Integrações"
(`/fornecedor/integracoes-marketplace`), mesmo padrão aplicado ao seller em 2026-11-04
(commit `fcd617b`) — `web/app/fornecedor/integracoes-erp/layout.tsx` novo faz `redirect()`,
`page.tsx` da Olist continua intacto por baixo, só saiu do `FornecedorNav`.

**Webhook em tempo real (2026-11-07)**: além do cron de 5 em 5 min, o fornecedor pode
assinar o tópico "Orders" no app ML próprio (`DropCore Fornecedor`,
`MERCADOLIVRE_FORNECEDOR_CLIENT_ID`) apontando pra
`web/app/api/webhooks/mercadolivre-fornecedor/route.ts` — toda notificação `orders_v2`
dispara de novo o MESMO `pullFornecedorEstoqueFromMercadoLivre` do cron, na hora em vez de
esperar até 5 min (não precisa interpretar o `resource` da notificação, `available_quantity`
do anúncio já reflete a venda). Sem debounce de propósito — é código determinístico, sem
custo de IA, rajada de vendas só gera pulls redundantes baratos. RPC nova pra resolver o
dono da notificação sem `.from()` direto (regra 9): `fn_fornecedor_mercadolivre_integracao_por_ml_user_id`
(`web/scripts/add-fn-fornecedor-mercadolivre-integracao-por-ml-user-id.sql`).

**Visibilidade do resultado do sync (2026-11-07)**: cron e webhook gravavam um resumo
(`updated`/`missing_ml`/`errors`) que se perdia — não dava pro fornecedor ver se deu erro.
4 colunas novas em `fornecedor_mercadolivre_integrations` (`ml_last_sync_at/status/error/summary`)
+ RPC `fn_fornecedor_mercadolivre_integracao_sync_state_set` (regra 9), chamada no fim de
`pullFornecedorEstoqueFromMercadoLivre` (todo ponto de saída, sucesso ou erro — best-effort,
falha ao gravar o resumo não derruba o sync em si). `/fornecedor/integracoes-marketplace`
mostra badge "Sincronizado" / "Sincronizado com ressalva" / "Erro no último sync" +
horário + contagem de SKUs atualizados/sem correspondência no ML/erros
(`web/scripts/add-fornecedor-mercadolivre-ultimo-sync.sql`).

**Indicador por SKU (2026-11-07)**: o resumo acima é agregado (quantos, não quais) —
insuficiente pra saber qual SKU específico corrigir. 2 colunas novas em `skus`
(`ml_sync_status`, `ml_sync_at`) + RPC nova `fn_fornecedor_sku_estoque_mercadolivre_marcar_sem_correspondencia`
(a RPC de escrita `fn_fornecedor_sku_estoque_mercadolivre_set` também passou a carimbar
`ml_sync_status='ok'`). Só 2 estados: `'ok'` e `'sem_sku_no_ml'` — erro de escrita (raro)
fica só no resumo agregado, sem RPC própria pra esse caso. Escreve só quando o estado muda
(evita 1 UPDATE por SKU a cada 5 min pros que já estão estáveis). `/fornecedor/produtos`
mostra um ícone de aviso âmbar ao lado do estoque do SKU marcado `sem_sku_no_ml`
(`web/scripts/add-skus-ml-sync-status.sql`).

**Bug real encontrado e corrigido no mesmo dia**: `fn_fornecedor_sku_estoque_mercadolivre_marcar_sem_correspondencia`
tinha 65 caracteres — acima do limite de 63 do Postgres (NAMEDATALEN-1), que trunca nome
de função longo demais **sem erro**. A função existia de verdade só com o nome cortado; o
app chamava pelo nome completo via PostgREST (que não re-trunca, busca exata), falhava
"function not found" em silêncio (retorno não checado) — resumo agregado batia "ok" mas
nenhum SKU era marcado de verdade. Renomeado pra `fn_fornecedor_sku_ml_marcar_sem_correspondencia`
(47 chars). **Lição**: nome de função nova tem que ficar < 63 chars, conferir antes de criar.
(`web/scripts/fix-fn-fornecedor-sku-marcar-sem-correspondencia-nome-truncado.sql`).

**Confirmação positiva por hover (2026-11-07)**: o ícone de aviso só cobria o caso
"problema" — não dava pra distinguir SKU "estável porque tá tudo certo" de "nunca foi
checado pelo sync". `fn_fornecedor_sku_estoque_mercadolivre_set` agora é chamada também no
caminho "sem mudança de valor" (antes só rodava se o estoque realmente mudasse), carimbando
`ml_sync_status='ok'` + `ml_sync_at=now()` mesmo sem alterar `estoque_atual` — mais
escritas no banco a cada ciclo do cron (até 500/rodada), troca aceita pelo Sr Stark.
`/fornecedor/produtos` mostra isso como `title` (hover nativo) no próprio número de
estoque: "Sincronizado com Mercado Livre em dd/mm/aaaa hh:mm:ss".

**Transição de/para no hover (2026-11-07)**: coluna nova `ml_estoque_anterior` em `skus` —
`fn_fornecedor_sku_estoque_mercadolivre_set` ganhou o parâmetro `p_estoque_anterior`
(default null). Só é passado no caminho "mudou de valor" (com o valor antigo); o caminho
"sem mudança" chama sem esse parâmetro, limpando pra null no ciclo seguinte. Hover mostra
"Atualizado de 11 para 10 no Mercado Livre em ..." só enquanto a mudança for recente (1
ciclo do cron), depois volta pra "Sincronizado em ..." simples — não fica mostrando
transição velha pra sempre.
(`web/scripts/add-skus-ml-estoque-anterior.sql`).

**`fornecedor_mercadolivre_sku_map` — push de estoque de volta pro ML do fornecedor na venda do seller (2026-11-08)**

Gap encontrado: tudo acima é só LEITURA (ML do fornecedor → DropCore). Quando o seller
vendia um SKU no DropCore, a baixa era empurrada pro ML do seller
(`sellerMercadoLivreSyncEstoque.ts`) e pra Olist do fornecedor, mas nunca pro próprio
anúncio ML do fornecedor — se ele vende o mesmo SKU direto lá também, ficava uma janela
real de overselling até o próximo pull (até 5min, ou o próprio webhook do fornecedor).

Faltava o vínculo persistido `item_id (ML) ↔ sku` do lado do fornecedor pra poder escrever
de forma pontual — o pull só resolvia isso em memória a cada rodada e descartava.

Tabela nova `fornecedor_mercadolivre_sku_map` (mesma forma de `seller_mercadolivre_sku_map`:
unique `(fornecedor_id, ml_item_id, ml_variation_id)`, não por sku — mesmo sku pode estar em
>1 anúncio republicado). Populada por **replace completo** a cada rodada do pull
(`fn_fornecedor_mercadolivre_sku_map_replace_all`, chamada de dentro de
`pullFornecedorEstoqueFromMercadoLivre` — o pull já teria que re-escanear 100% dos anúncios
de qualquer forma pra calcular o saldo, então não é custo extra de API, só passou a guardar
o que antes descartava). RPC de leitura `fn_fornecedor_mercadolivre_sku_map_get` usada pelo
push. RLS deny-all + grant só `service_role` (regra 9).

Push em `web/lib/fornecedorMercadoLivreSyncEstoquePush.ts`
(`pushEstoqueToFornecedorMercadoLivre`) — espelha `sellerMercadoLivreSyncEstoque.ts`: lê o
mapa, calcula saldo com `estoqueDisponivelParaVenda` (mesma função usada pro Olist/ML do
seller), agrupa por `item_id` (mesmo sku em N anúncios → N PUTs com o MESMO saldo final, é o
mesmo estoque físico) e chama `mlAtualizarEstoque` **sequencial** com pausa de 220ms entre
chamadas (não dispara tudo de uma vez pro ML, erro em 1 anúncio não trava os demais). Sem
resync-on-miss (diferente do seller): o mapa já é refeito a cada 5min/webhook pelo próprio
pull, então SKU sem entrada é tratado como "sem correspondência agora" e se autocorrige no
próximo ciclo — não vale a pena reescanear o catálogo inteiro dentro do caminho de venda só
por isso.

Plugado em `syncOlistEstoqueFornecedorSkus`/`syncOlistEstoqueFornecedorGrupo`
(`web/lib/sellerOlistSyncEstoqueOnChange.ts`), mesmo ponto que já empurra pro Olist do
fornecedor e pro ML do seller, gated pelo mesmo `skipFornecedorPush` (evita push-back
imediato quando a mudança já veio do próprio pull do ML do fornecedor).

**Falha de push fica só em log (`console.error`), sem fila de retry** — diferente do push
pro ML do seller, que tem `ml_sync_falhas`/`ml_sync_log` com `seller_id NOT NULL` (não dava
pra reusar sem alterar constraint de produção). Risco aceito: se o push falhar, o próximo
pull (até 5min) pode reverter `estoque_atual` pro valor antigo do ML até uma próxima venda
tentar de novo — mesma janela de staleness que já existia antes dessa feature, não é
regressão.

## Troca (exchange) do Mercado Livre — `financial_troca_pendente` (2026-11-14)

Achado real: cliente pediu troca de tamanho, o ML enviou reposição grátis (`applied_coverage:
true`) e cancelou+reembolsou o pedido original direto pro comprador — sem o DropCore saber. O
pedido original ficava `entregue` pra sempre, e se a reposição virasse pedido novo no ML
(normalmente vira), o seller era cobrado de novo — dobrado.

**Diferencial real da claim de troca** (confirmado ao vivo na API do ML): `resolution.reason
=== 'item_changed'` — não é `type` nem `stage` (esses só indicam "virou mediação formal"). A
claim pode estar `status: closed` (já julgada pelo mediador) com ação ainda pendente do
fornecedor — detecção não pode filtrar só `status=opened`.

**Sinal de entrega física do retorno**: o mesmo já usado pra devolução normal —
`GET /post-purchase/v2/claims/{id}/returns` → `shipments[].status === 'delivered'`
(`mlDevolucaoEntregueFisicamente`, `web/lib/mercadoLivreApiClient.ts`). Nenhuma lógica nova de
rastreio foi necessária.

**Decisão de produto**: nunca creditar o seller antes do fornecedor confirmar que a peça
devolvida chegou certa — mesmo com o ledger original já `PAGO` (dinheiro já saiu num repasse
passado). Por isso a tabela `financial_troca_pendente` fica "aguardando" até (a) ML confirmar
entrega física E (b) fornecedor confirmar — **nunca libera por prazo fixo** (mesmo erro já
corrigido uma vez pra devolução normal, ver comentário em `web/lib/notifyFornecedorDevolucao.ts`).

**Schema**:
- `pedidos.status` ganha `troca_em_andamento` (aguardando) e `troca_concluida` (resolvida) —
  ficam pra sempre na aba Devolução, mesmo padrão de `devolucao_nao_procede`.
- `pedidos.pedido_origem_troca_id` — no pedido de REPOSIÇÃO, aponta pro pedido ORIGINAL.
- `financial_troca_pendente` (`web/scripts/add-troca-ml-pendente.sql`): `ledger_original_id`
  (único), `pedido_original_id`, `pedido_reposicao_id`, `ml_claim_id`, `seller_id`,
  `fornecedor_id`, valores, `entrega_confirmada_em`, `status` (`aguardando_entrega` →
  `aguardando_confirmacao_fornecedor` → `confirmado`/`contestado`). RLS só `service_role`.
- RPCs: `fn_troca_pendente_criar`, `fn_troca_pendente_marcar_entrega_confirmada` (cron),
  `fn_troca_pendente_fornecedor_confirmar` (só aqui nasce o crédito do seller + débito do
  fornecedor via `financial_debito_descontar`, ciclo calculado com `fn_ciclo_repasse`),
  `fn_troca_pendente_fornecedor_contestar`.
- `fn_fornecedor_pedidos_lista`/`fn_seller_pedidos_lista`: `tem_devolucao` (contador de aba)
  passou a incluir os 2 status novos; SELECT final expõe `pedido_origem_troca_id`.

**Pendente** (ainda não construído, só o caminho manual via RPC acima): cron de detecção
automática (hoje `mlDevolucaoDeteccao.ts` só olha claims `status=opened` e nunca verifica
`resolution.reason`); endpoints `/api/fornecedor/troca-pendente/[id]/confirmar` e
`/contestar`; badge "Troca em andamento"/"Troca concluída"/"Reposição de troca" nas 3 telas
(admin/fornecedor/seller); revisão da contestação pelo admin (reaproveitar o modal "Revisar
contestação" já existente pra devolução normal).

## Centro de Distribuição (CD) DropCore — vínculo múltiplo, estoque conferido, repasse por
## item, taxa de fulfillment (2026-11-21)

Fornecedores com estoque físico dentro de um CD operado pela própria DropCore (modelo Full
do Mercado Livre). Dois eixos independentes: **quantos fornecedores** o seller tem vinculado
(avulso 1:1 vs. CD multi-fornecedor) e **onde o estoque mora** (próprio endereço do
fornecedor vs. CD — este último vale mesmo pra seller com 1 único fornecedor, se esse
fornecedor estiver no CD).

**Schema**:
- `fornecedores.opera_no_cd boolean DEFAULT false` — sinalizador de quem está no CD.
  `fornecedores.cd_fulfillment_taxa_valor numeric DEFAULT 0` — taxa fixa cobrada do
  fornecedor por pedido fulfilled pelo CD (0 = isento), separada da comissão DropCore.
- `seller_fornecedor_vinculos` (`web/scripts/create-seller-fornecedor-vinculos-cd.sql`):
  vínculo múltiplo seller↔fornecedor, só pra fornecedores do CD — avulso fora do CD continua
  em `sellers.fornecedor_id`, sem mudança. `desvinculado_em NULL` = ativo (soft-delete,
  histórico de cobrança/cortesia preservado). Trava de 3 meses por linha (mesmas funções de
  `web/lib/sellerFornecedorVinculo.ts`), só na hora de desvincular — adicionar não tem trava.
  `cortesia`/`cortesia_ate` por linha (não por seller inteiro). `criado_por_tipo` registra se
  foi o seller ou o admin que criou (admin pode vincular sem o seller pedir — sempre
  notificado via `notifySellerVinculoFornecedorCd.ts`). RLS deny-all, só RPC/service_role.
- `pedido_itens.fornecedor_id`/`valor_fornecedor`/`valor_dropcore`
  (`web/scripts/add-pedido-itens-fornecedor-financeiro.sql`): `pedido_itens` já era escrita/
  lida em todo pedido multi-item — faltava o split por fornecedor. `fornecedor_id` resolvido
  por `skus.fornecedor_id`, nunca por `pedidos.fornecedor_id`/seller (mesmo padrão de
  `buscarFornecedorViaSkuMap` em `mercadoLivreClaimResolucao.ts`). Backfill histórico +
  `CHECK (valor_total = valor_fornecedor + valor_dropcore) NOT VALID` → `VALIDATE`.
- `cd_movimentos_estoque` (`web/scripts/create-cd-movimentos-estoque.sql`): histórico
  append-only de `remessa_declarada` (fornecedor) → `conferencia_entrada` (operador
  DropCore, soma em `skus.estoque_atual`) → `baixa_manual` (desligamento do CD ou
  avaria/perda, com `motivo` e `responsavel_custo` derivado do motivo — único mecanismo pra
  os 2 casos). "Estoque conferido" não é coluna própria, é `SUM(conferencia_entrada) -
  SUM(baixa_manual)` calculado nas RPCs de leitura; `skus.estoque_atual` continua sendo a
  fonte que o resto do sistema já lê.
- `financial_ledger.valor_fulfillment_dropcore` + `financial_repasse_fornecedor.
  valor_bruto_fornecedor`/`valor_fulfillment_dropcore` + `financial_ciclos_repasse.
  total_fulfillment_dropcore` (`web/scripts/add-cd-fulfillment-taxa.sql`): taxa capturada no
  momento da criação da linha de ledger (não retroage se a taxa mudar depois), deduzida de
  `valor_fornecedor` só na hora do repasse — nunca altera `valor_fornecedor`/`valor_dropcore`/
  `valor_total`, que continuam representando o bruto. Receita de fulfillment rastreada
  **separada** da comissão (`total_dropcore`) em todo relatório/tela.

**RPCs** (`web/scripts/create-rpc-seller-fornecedor-cd-vinculo.sql`,
`create-rpc-cd-estoque.sql`): `fn_seller_fornecedor_cd_vincular`/`_desvincular`/
`_vinculos_lista`; `fn_cd_remessa_declarar`, `fn_cd_conferencia_confirmar`,
`fn_cd_baixa_manual`, `fn_cd_estoque_conferido_por_sku`/`_lista`,
`fn_cd_remessas_pendentes_lista`. Todas `SECURITY DEFINER`, `REVOKE ALL FROM PUBLIC/anon/
authenticated` + `GRANT EXECUTE TO service_role`.

`fn_cd_movimentos_historico_lista(p_org_id, p_fornecedor_id opcional, p_limit, p_offset)`
(`web/scripts/create-rpc-cd-movimentos-historico-lista.sql`): histórico completo e paginado
de `cd_movimentos_estoque` (remessa declarada, conferência — pareada com o declarado via
`remessa_ref_id`, campo `declarado` no retorno — e baixa manual com `motivo`), usada tanto
por `/api/fornecedor/cd/historico` (sempre com `p_fornecedor_id` do próprio fornecedor)
quanto por `/api/org/cd/historico` (admin, `p_fornecedor_id` opcional pra filtrar). Índice:
`idx_cd_mov_org`/`idx_cd_mov_fornecedor` já existentes cobrem o filtro, confirmado com
`EXPLAIN ANALYZE` (Index Scan). `fn_cd_conferencia_confirmar` ganhou o campo `declarado` no
JSON de retorno (`web/scripts/fix-fn-cd-conferencia-confirmar-retorna-declarado.sql`) pra
alimentar a notificação sem query extra.

Ao confirmar conferência ou registrar baixa manual, o fornecedor é sempre notificado (não
só quando diverge) via `web/lib/notifyCdFornecedor.ts` — tipos `cd_remessa_conferida` e
`cd_baixa_manual` liberados no sino pro contexto `fornecedor` em
`web/lib/notificationContextFilter.ts`. Motivos de baixa centralizados em
`web/lib/cdBaixaMotivos.ts` (usado pelo admin, pela notificação e pela tela de histórico do
fornecedor — não duplicar a lista em mais nenhum lugar). Ao declarar remessa, o fornecedor
dispara `web/lib/notifyAdminsCdRemessaDeclarada.ts`, que notifica todo `org_members` sem
`fornecedor_id`/`seller_id` com `role_base` em `owner`/`admin`/`operacional` (todos têm
acesso a `/admin/cd`) — tipo `cd_remessa_declarada` liberado no sino pro contexto `admin`.
Todas as 3 notificações de CD (fornecedor × 2, admin × 1) também disparam e-mail via
`web/lib/notifyEmail.ts` (Resend já configurado, mesmo padrão usado por outros avisos do
sistema).

`fn_fornecedor_sku_estoque_mercadolivre_set`
(`web/scripts/fix-fn-fornecedor-sku-estoque-mercadolivre-set-cd-somente-leitura.sql`) e os
pontos de escrita de `estoque_atual` pelo fornecedor (`PATCH /api/fornecedor/produtos/[id]`,
import em massa, criação de multivariante, pull Olist, webhook Olist — gate centralizado em
`web/lib/skuEstoqueCdSomenteLeitura.ts`) agora ignoram/bloqueiam a escrita quando
`fornecedores.opera_no_cd = true`: o número que vale pra vender é só o conferido no CD.

**Piloto ativo**: DJULIOS, LARAUNA e DIEGO PEREIRA marcados `opera_no_cd = true`
(2026-11-21). Os 13 sellers já vinculados a eles no modo avulso (`sellers.fornecedor_id`)
continuam funcionando sem nenhuma migração — o CD vale pra eles automaticamente pelo eixo
"onde o estoque mora", sem precisar do vínculo múltiplo.

**Ingestão multi-fornecedor (2026-11-21)**: `submitSellerErpPedido.ts` e
`erp/pedidos/route.ts` resolvem SKU elegível por `.in("fornecedor_id", lista)` (via novo
`web/lib/sellerFornecedoresCdAtivos.ts` — avulso se tiver, senão vínculos ativos do CD),
não mais `.eq()` único. Inadimplência, trava de "linha de despacho única" e notificação de
"pedido pra postar" passaram a considerar cada fornecedor distinto presente no pedido, não
só 1 representativo. `pedidos.fornecedor_id` continua 1 coluna só (primeiro item,
legado/leitura); o split real vive em `pedido_itens.fornecedor_id`.

**`blockSale.ts` multi-ledger + taxa de fulfillment (2026-11-21)**: `executeBlockSale`
aceita `itens: { fornecedor_id, valor_fornecedor, valor_dropcore }[]` (além da forma simples
de 1 fornecedor, mantida por compatibilidade) — insere 1 linha de `financial_ledger` por
fornecedor presente, checando saldo 1x contra a soma total. Cada linha captura
`valor_fulfillment_dropcore` de `fornecedores.cd_fulfillment_taxa_valor` no momento da
criação. `repasse-semanal` (GET preview e POST fechamento) deduz o fulfillment do
`valor_total` pago ao fornecedor e grava o bruto/fulfillment separados em
`financial_repasse_fornecedor.valor_bruto_fornecedor`/`valor_fulfillment_dropcore` e o total
em `financial_ciclos_repasse.total_fulfillment_dropcore` — nunca mistura com
`total_dropcore` (comissão).

> **Correção (2026-12-08)**: o parágrafo acima descrevia a captura como entregue, mas o
> código em produção **não tinha** — `executeBlockSale` nunca gravou
> `valor_fulfillment_dropcore` (nem aceita a forma `itens: [...]`, que segue não
> existindo), então toda linha do ledger da história ficou com 0 e o repasse nunca
> descontou taxa de CD de ninguém (CONSENSO R$3,50 e DIEGO PEREIRA R$1,50 configurados e
> jamais cobrados). Corrigido em 2026-12-08: `blockSale.ts` agora busca
> `fornecedores.opera_no_cd` + `cd_fulfillment_taxa_valor` e carimba na linha quando
> `opera_no_cd = true`; linhas já existentes de ciclos não fechados (>= 2026-12-08) foram
> carimbadas retroativamente via
> `web/scripts/fix-carimbo-retroativo-fulfillment-cd-ledger.sql` (6 linhas; ciclos pagos
> até 2026-12-01 não foram tocados). O lado da leitura (`repasse-semanal` deduzindo) já
> estava correto e não mudou. Na mesma data: o WhatsApp de repasse pago
> (`notifyFornecedorRepassePago.ts`, `vendasDoCiclo`) passou a contar só linha `PAGO` —
> antes somava bloqueada/cancelada/em devolução e a guarda de consistência nunca fechava
> pra fornecedor com volume (caía sempre no fallback resumido); e o admin passou a ver a
> taxa de CD discriminada em `/admin/repasse-fornecedor` (resumo + linha por fornecedor
> "bruto − taxa CD") e `/admin/a-pagar-fornecedores` (coluna Valor + resumo por ciclo),
> via campos que as APIs dessas telas já devolviam/passaram a devolver
> (`valor_bruto_fornecedor`/`valor_fulfillment_dropcore`/`total_fulfillment_dropcore`).

**Núcleo multi-ledger + devolução por item + telas (2026-11-21, completo)**:
`resolveLedgerForPedido.ts` ganhou `resolveLedgerIdsForPedido` (array) —
`pedidoPostadoPromote.ts` (`promoverPedidoParaPostado`/`repararExtratoBloqueado`) e a cópia
em `erp/pedidos/route.ts` promovem todas as linhas de ledger de um pedido juntas, não só a
representativa. `mlDevolucaoDeteccao.ts` resolve o ledger do fornecedor certo via
`pedido_itens` (não mais `pedidos.ledger_id` representativo) antes de travar/debitar.
Mensalidade com adicional de R$49,90/fornecedor extra em
`gerarMensalidadesCicloOrg.ts` (1º vínculo incluso, cortesia por linha respeitada). Telas:
`/admin/empresas` (toggle CD + taxa), `SellerDetailContent.tsx` (vínculo múltiplo +
cortesia), `/admin/cd` (remessas/estoque/baixa manual — baixa manual é admin-only, resto
liberado pro operador via role `operacional` em `/admin/cd` apenas), `/fornecedor/cd`
(declarar remessa + histórico), `SellerFornecedoresCdSection` no dashboard do seller
(auto-contida, só aparece sem avulso ativo).

**`fn_fornecedor_pedidos_lista` — privacidade por item (2026-11-21)**: antes filtrava/
devolvia tudo por `pedidos.fornecedor_id`/`valor_fornecedor` (nível do pedido inteiro) — num
pedido com item de 2+ fornecedores do CD, o fornecedor "não representativo" nem apareceria
na lista, e o representativo veria o valor de todos somado. Corrigido pra somar só os
`pedido_itens` daquele `p_fornecedor_id` (fallback pro valor de `pedidos` quando não há
`pedido_itens`, idêntico ao comportamento de hoje — validado contra dado real, mesmo
valor). `fornecedor_id` retornado agora é sempre o do parâmetro, nunca o representativo do
pedido. Rota `GET /api/fornecedor/pedidos` também ganhou `.eq("fornecedor_id", ...)` no
fetch de `pedido_itens` (antes buscava itens de todos os fornecedores do pedido sem
filtro). Índice `idx_pedido_itens_pedido_fornecedor (pedido_id, fornecedor_id)` — `EXPLAIN
ANALYZE` confirmado Index Scan/Index Only Scan, sem Seq Scan.

**Extrato do fornecedor com breakdown produto/taxa/líquido (2026-11-21, completo)**:
`fn_fornecedor_repasse_detalhe` ganhou `valor_fulfillment_dropcore`/`valor_liquido` por
linha de venda (drop+recreate, mudou o shape de colunas). `dashboard/page.tsx` do
fornecedor mostra as 3 linhas (produto bruto / taxa de fulfillment, sempre visível com
"(isento)" quando zero / você recebe) dentro do detalhe expandido de cada ciclo pago — só
quando `opera_no_cd` é true pra esse fornecedor (`dashboard-stats` route expõe o flag),
fornecedor fora do CD continua vendo exatamente como antes, sem a linha extra.

**Pendente** (ainda não construído): funções de promoção
(`tryPromotePendenteEstoquePedido`/`tryPromoteBloqueadoPedido`/`tryPromoteErroSaldoPedido`)
ainda chamam `executeBlockSale` na forma simples (1 fornecedor representativo do pedido,
não a lista completa) — sem impacto hoje porque nenhum seller tem vínculo múltiplo ativo;
quando o primeiro vínculo múltiplo de verdade existir, revisitar essas 3 funções pra usar
`itens: [...]` como o fluxo principal já faz.

**Incidente real de oversell no Mercado Livre (2026-11-24)** — 3 causas achadas e corrigidas
juntas (ver `web/scripts/add-gestores-ia-sync-sku-ml-lock-e-crons-mais-curtas.sql`):
1. `fornecedorEstoqueSyncOnChange.ts` buscava sellers afetados via `sellers.fornecedor_id`
   (cache só do caso avulso) em vez de `seller_fornecedor_vinculos` — sellers só com vínculo
   do CD nunca recebiam push de estoque. Corrigido pra consultar `seller_fornecedor_vinculos`
   direto nas duas funções (`syncEstoqueFornecedorSkus`/`syncEstoqueFornecedorGrupo`).
2. `sellerMercadoLivreSyncEstoque.ts`: a função `mapaPrecisaResync` (removida) só
   re-sincronizava o mapa SKU↔anúncio quando o mapa inteiro "parecia velho" (>10min sem
   nenhuma linha tocada) — numa conta de alto volume isso quase nunca acontece, mascarando
   um SKU específico faltando indefinidamente. Agora sempre tenta resync quando falta
   algum SKU.
3. Trava de segurança nova (`skuGrupoEstoqueCalculo.ts`, `ESTOQUE_SEGURANCA_ML_LIMITE = 5`,
   `aplicarEstoqueSegurancaMl`): todo SKU anunciado no ML (seller ou fornecedor, mesmo com
   só 1 seller vinculado) manda "esgotado" (0) pro ML quando o saldo real cai pra 5 unidades
   ou menos — aplicado em `sellerMercadoLivreSyncEstoque.ts` e
   `fornecedorMercadoLivreSyncEstoquePush.ts`, logo antes de montar o payload pro
   `mlAtualizarEstoque`. `ml_sync_log` passa a registrar o valor **enviado** (já com a trava
   aplicada), não o saldo real.

Infra: cron `gestores-ia-sync-sku-ml` (mapeador SKU↔anúncio) ganhou trava anti-sobreposição
nova (`dropcore_try_gestores_ia_sync_sku_ml_lock`/`dropcore_release_...`, advisory lock
`913026`) e foi de 1x/dia pra 1 em 1 minuto; `ml-sync-retry` foi de 15min pra 1 em 1 minuto
(já tinha trava). `ml_sync_log` ganhou limpeza diária (retenção 7 dias,
`dropcore-cleanup-ml-sync-log` + `dropcore-vacuum-ml-sync-log`) — crons mais frequentes
geram bem mais log.

`ml_sync_log` ganhou coluna `estoque_confirmado` — o PUT do ML ecoa o item inteiro
atualizado na resposta, usado como confirmação de leitura sem precisar de GET extra
(`mlAtualizarEstoque` retorna `confirmado: Map<variationId, quantidade>`). Se o valor
confirmado diverge do enviado, `sincronizarMercadoLivreEstoqueSkusSeller` marca a linha como
falha de verdade (entra na fila de retry), não só HTTP 200 = sucesso.

Limpeza nova pras duas tabelas que nunca tinham (achado 2026-11-24, Sr Stark): `ml_sync_falhas`
(`dropcore-cleanup-ml-sync-falhas`, 14 dias, só resolvido/esgotado — pendente nunca apaga) e
`notifications` (`dropcore-cleanup-notifications`, 180 dias, só lido=true).

**Alerta de falha recorrente + dashboard ao vivo (construído 2026-11-24)**: cron
`ml-sync-alerta-admin` (10min, lock `913027`, `web/lib/mlSyncAlertaAdmin.ts`) varre
`ml_sync_falhas` com `status IN ('pendente','esgotado')` por org, chama
`fn_ml_sync_falhas_resumo_admin` (janela de 48h) e, quando total ≥5 por (seller,fornecedor),
notifica admin (`ml_sync_divergencia_admin`/`ml_sync_falha_recorrente_admin`) **e**, agrupado
só por seller (nunca fornecedor — pedido explícito do Sr Stark), o dono da conta
(`ml_sync_falha_recorrente_seller`) por notificação+email. Dedup de 2h por
(seller,fornecedor) e por seller via `jaAvisadoRecentemente`. Painel ao vivo em
`/admin/ml-sync` (`web/app/admin/ml-sync/page.tsx`, polling 30s) lendo
`fn_ml_sync_log_listar_admin`/`fn_ml_sync_falhas_resumo_admin`. No portal do seller, banner
fixo não-dismissível (`MlSyncFalhaBanner.tsx`, polling 60s, lido via
`fn_ml_sync_falha_resumo_seller`) aparece quando o total passa de 5 — só reconectar não
limpa instantaneamente (ver RPC `fn_ml_sync_falha_resolver` abaixo). Reconciliação completa
horária (`ml-sync-reconciliacao-completa`, lock `913029`, `mlSyncReconciliacaoCompleta.ts`)
reempurra o estoque real de todo SKU mapeado de todo seller conectado, mesmo sem venda
nenhuma — testada manualmente antes de agendar (471 pushes/0 erro em ~5min).

**Bug zumbi de retry + sobrecarga (corrigido 2026-11-24,
`web/scripts/fix-ml-sync-falhas-desistencia-e-backoff.sql`)**: `fn_ml_sync_falha_registrar`
(chamada por qualquer tentativa falha, não só o retry) nunca checava
`tentativas >= max_tentativas` — só `fn_ml_sync_falha_marcar_resultado` (usada só pelo retry)
tinha essa checagem. Linha batida por 3-4 robôs diferentes (push reativo + reconciliação +
retry) passava de 100 tentativas rápido, ficava invisível pro retry mas nunca virava
`esgotado` — zumbi preso pra sempre. Corrigido: `fn_ml_sync_falha_registrar` agora também
transiciona pra `esgotado` no upsert; `fn_ml_sync_falha_listar_pendentes` ganhou backoff
graduado (1min/5min/15min/1h/4h conforme `tentativas`) pra não bater no mesmo item quebrado
toda rodada (contribuiu pro próprio ML bloquear por `too_many_requests`); limpeza única
retroativa converteu ~370 linhas zumbis existentes pra `esgotado`.

**`fn_ml_sync_falha_resolver` (2026-11-24, `add-ml-sync-falha-resolver-on-success.sql`)**:
antes, uma falha só virava `resolvido` via o robô de retry dedicado — o caminho normal (SKU
sincronizar com sucesso de novo no push reativo ou na reconciliação horária) nunca avisava
`ml_sync_falhas`, então o banner do seller só caía depois da janela de 48h expirar no
relógio, mesmo com a conexão já corrigida. RPC nova resolve na hora a falha daquele
seller+tipo+sku específico quando ele sincroniza com sucesso — chamada em
`sellerMercadoLivreSyncEstoque.ts` (`resolverMlSyncFalha`, helper em `mlSyncFalhas.ts`)
sempre que `sucesso` é true. Nunca lança erro (é bookkeeping, não pode derrubar o sync real
se falhar). Índice dedicado `ml_sync_falhas_resolver_idx` (`seller_id, tipo,
COALESCE(sku,''), COALESCE(referencia_externa,'')` WHERE `status IN
('pendente','esgotado')`) — sem ele seria Seq Scan.

**Resumo do banner/admin só considera `tipo='estoque_push'` (2026-11-24,
`fix-ml-sync-resumo-so-estoque-push.sql`)**: `fn_ml_sync_falha_resumo_seller` e
`fn_ml_sync_falhas_resumo_admin` contavam/misturavam `estoque_push` e `pedido_ingest` na
mesma soma e no mesmo `ultimo_erro` — mas o banner e a notificação falam especificamente de
estoque não sincronizar. Achado real: banner da Coimbra Company preso mostrando um erro de
`pedido_ingest` de dias atrás (bug antigo, coluna que nem existe mais) só por desempate de
`ORDER BY atualizado_em DESC`, mesmo com o estoque dela 100% sincronizando havia horas.
Filtrado `tipo='estoque_push'` nas duas RPCs; `pedido_ingest` segue tendo seu próprio retry
(`ml_sync_retry`), só não entra mais nesse alerta específico. Catch-up pontual: as 13 linhas
estoque_push da Coimbra (12 zumbi reclassificado + 1 órfã de anúncio já removido do
mapeamento pelo sku-mapper, nunca mais seria retentada por nada) foram marcadas `resolvido`
na hora.

**Banner `fixed` cobria o menu/header (mobile e desktop) — trocado pra `sticky`
(2026-11-24)**: `MlSyncFalhaBanner.tsx` usava `fixed top-0` (mesmo padrão de
`AppVersionUpdateBanner.tsx`), que tira o elemento do fluxo normal — nada reservava espaço
pra ele, então ele flutuava por cima do header/menu da página em vez de empurrar pra baixo.
Trocado pra `sticky top-0`: ocupa espaço de verdade no fluxo (nunca cobre nada) e continua
grudado no topo ao rolar. `AppVersionUpdateBanner.tsx` usa o mesmo padrão `fixed` e
provavelmente tem o mesmo problema, mas não foi tocado agora (fora de escopo desse achado,
aparece raro/só durante deploy de versão nova).

**Fila de despacho — aba "Pendências" + "Todos" (2026-12-03)**: a aba "Pedidos pra
despachar" (`web/app/admin/cd/page.tsx`, dados via `fn_cd_despacho_lista`,
`web/scripts/create-rpc-cd-despacho-lista-unificada.sql`) só enxergava pedido já em
`status in ('enviado', 'aguardando_repasse')` — pedido travado antes disso (`bloqueado`,
`erro_saldo`, `pendente_estoque`, `produto_nao_vinculado`, `anuncio_sem_sku`) de fornecedor
`opera_no_cd = true` ficava 100% invisível pra funcionária do CD, mesmo com o produto já
fisicamente conferido no estoque dela (achado 2026-12-03, Sr Stark). Nova função
`fn_cd_despacho_pendencias_lista(p_org_id, p_status opcional, p_fornecedor_id opcional,
p_limit, p_offset)` (`web/scripts/add-fn-cd-despacho-pendencias.sql` +
`fix-fn-cd-despacho-pendencias-seller-nome.sql` + `fix-fn-cd-despacho-pendencias-abas-
separadas.sql`, histórico de 3 correções na mesma função): lê direto de `pedidos` (não
`pedido_itens` — pedido `produto_nao_vinculado` pode não ter nenhuma linha de item ainda,
confirmado ao vivo: nenhum dos 365 reais tinha), join com `fornecedores` (`opera_no_cd`) e
`sellers` (nome pro título do card — 1ª versão só devolvia `fornecedor_nome`, achado real:
exibia nome de fornecedor no lugar onde toda outra aba mostra o seller). `p_status = null`
devolve os 5 tipos juntos (usado pela aba "Todos"); `contagens` sempre calculada sobre o
conjunto inteiro, igual padrão de `fn_cd_despacho_lista`, pra nenhum badge zerar ao trocar
de aba. `SECURITY DEFINER`, `REVOKE ALL FROM PUBLIC/anon/authenticated` + `GRANT EXECUTE TO
service_role`. Índice: `idx_pedidos_org_status` (org_id, status) e `idx_pedidos_fornecedor`
já existentes cobrem o filtro/join, confirmado com `EXPLAIN ANALYZE` (Index Scan, não Seq
Scan).

Granularidade e nomes das abas (`Buffer`/`Erro`/`Sem estoque`/`Bloqueado`/`Pra enviar`/
`Para retirar`/`Enviados`) copiados **exatamente** de `web/app/fornecedor/pedidos/page.tsx`
(mesma ordem, mesmo label, mesmo ícone) — achado real: 1ª versão tinha "No buffer ML"/"Pra
postar" (nomes inventados) e uma aba "Pendências" genérica juntando os 5 status, que não
existe no fornecedor (lá cada status é aba própria). "Fora do catálogo"/"Anúncio sem SKU"
não têm equivalente no fornecedor (produto nem tem SKU vinculado ainda), label copiado do
`STATUS_LABEL` de `web/app/admin/pedidos/page.tsx` em vez de inventado. Aba "Todos" (mistura
pacote + pendência numa lista só, sem paginação própria — é visão geral, não tela de
trabalho) junta a `fn_cd_despacho_lista` chamada 4× (uma por bucket) com
`fn_cd_despacho_pendencias_lista(p_status=null)`; cada pacote ganha um campo `bucket`
sintético (não vem do banco) pra saber qual badge mostrar fora do contexto da aba
selecionada.

`app/admin/pedidos/page.tsx` (lista geral de pedidos do admin, não é a fila do CD) também
tinha o mesmo tipo de lacuna: `status = 'bloqueado'` não entrava no agrupamento
"Pendências" (`ABAS_STATUS.pendencias` em `web/app/api/org/pedidos/route.ts`) nem em
`STATUS_PILL`/`STATUS_LABEL` — corrigido junto (mesmo commit): `bloqueado` entra no grupo,
ganha cor vermelha e label "Bloqueado", e a API agora seleciona `motivo_bloqueio` (antes
nem buscava essa coluna) pra mostrar no tooltip do badge.

## Liberação automática de devolução — gatilho trocado pra entrega ML + cron nunca agendado (bug achado e corrigido 2026-11-24)

A seção "Liberação automática de saldo em devolução — 48h (2026-10-29)" acima descreve a
versão original (gatilho = `em_devolucao_desde`, 48h). Isso mudou em 2026-10-30/2026-11-10
(ver comentário em `web/lib/devolucaoLiberacaoAutomatica.ts`) sem nunca ter sido documentado
aqui: achado real (Galileus/Djulios) que devolução física demora 10+ dias no mundo real, então
48h desde o registro não tinha relação nenhuma com a peça ter voltado de verdade. Gatilho
correto desde então: **72h contadas a partir de `em_devolucao_entrega_confirmada_ml_em`**
(sinal real do próprio Mercado Livre de que o pacote chegou fisicamente no endereço do
fornecedor, via `verificarEntregasFisicasDevolucao` em `mlDevolucaoDeteccao.ts`), não mais
`em_devolucao_desde`. `fn_devolucao_liberar_automatico` já tinha essa lógica certa.

**Bug achado**: a migração que deveria terminar de ligar isso
(`add-financial-ledger-devolucao-prazo-fornecedor.sql`) só foi aplicada parcialmente em
produção — a RPC `fn_devolucao_liberar_automatico` existia e estava correta, mas as 2 funções
de trava (`dropcore_try/release_devolucao_liberacao_automatica_lock`) e o
`cron.schedule('dropcore-devolucao-liberacao-automatica', ...)` **nunca foram criados no
banco**. Resultado: a liberação automática nunca rodou nem uma vez desde que foi "religada" —
código morto por semanas. Achado 10 devoluções com entrega ML confirmada há mais de 72h (a
mais antiga, 11 dias), sem contestação, travando R$350 de 2 sellers (Coimbra Company, Vinz
Collection) — fornecedor Djulios nos 10 casos.

**Corrigido** (`web/scripts/fix-devolucao-liberacao-automatica-cron-nunca-agendado.sql`):
criadas as 2 funções de trava + `cron.schedule` de hora em hora (lock advisory `913020`, como
o script original já previa). As 10 linhas vencidas foram liberadas manualmente chamando a
própria `fn_devolucao_liberar_automatico` (mesma RPC que o cron usaria) + notificação
seller/fornecedor inserida à mão pra essa leva específica, já que o cron nunca tinha rodado
pra mandar isso sozinho. Dali em diante o cron cuida sozinho, de hora em hora.

## Devolução "zumbi" — claim fechado no ML sem retorno físico (achado e corrigido 2026-12-09)

**Buraco achado**: a cadeia detecta a devolução abrindo (passos 1-2 da varredura) e escuta a
chegada física da peça (passo 3 → carimbo que destrava as 72h), mas **ninguém escutava o
DESFECHO do claim** quando o ML o fechava sem esse sinal chegar. Auditoria real: 19 de 24
linhas EM_DEVOLUCAO "sem confirmação" tinham claim JÁ FECHADO no ML há até 3 semanas
(R$ 667,50 presos, sellers Coimbra/Felipão, fornecedor DJULIOS): 17 `item_returned` que o
passo 3 nunca confirmou, 1 `coverage_decision` (ML reembolsou o comprador do próprio bolso,
peça ficou com ele — retorno físico nunca vai existir) e 1 `return_expired` (cliente nunca
postou, prazo venceu, venda mantida).

**Correção — passo 4 da varredura** (`processarClaimsFechadosDevolucao` em
`mlDevolucaoDeteccao.ts`, chamado por `/api/cron/ml-devolucao-varredura`, mesmo cron de 6h):
pra toda linha EM_DEVOLUCAO sem carimbo de chegada e sem contestação do fornecedor, consulta
o claim; se `closed`: `item_returned` → carimba a chegada AGORA via
`fn_devolucao_marcar_entrega_confirmada_ml` + notifica o fornecedor com o prazo (as 72h
normais correm a partir daí); `return_expired`/`coverage_decision` → RPC nova
`fn_devolucao_venda_mantida_liberar(p_ledger_id, p_motivo)`
(`web/scripts/add-rpc-devolucao-venda-mantida-liberar.sql`): linha volta pra
AGUARDANDO_REPASSE com `ciclo_repasse = fn_ciclo_repasse(now())` (fornecedor recebe no
próximo ciclo — venda mantida, ninguém da cadeia perdeu), `pedidos.status
em_devolucao → aguardando_repasse`, e evento `devolucao_encerrada_venda_mantida` em
`pedido_eventos`. Motivo de fechamento fora da allowlist → só loga e deixa travado pra
análise humana. RPC `SECURITY DEFINER` + `SET search_path = public`, `REVOKE ALL FROM
PUBLIC/anon/authenticated`, `GRANT EXECUTE TO service_role` (regra 9 — chamada só pela
varredura via `supabaseAdmin`). Acesso por PK e os selects do TS repetem os índices já
usados pelos passos existentes (mesmas queries de `verificarEntregasFisicasDevolucao`).
Regras de negócio aprovadas pelo Sr Stark em 2026-12-09.

**Lição**: script com múltiplas partes (RPC + trava + cron) pode ser aplicado pela metade sem
erro aparente — a RPC funcionando isoladamente não garante que o cron que a aciona existe de
verdade. Vale conferir `cron.job` depois de aplicar qualquer script que termine em
`cron.schedule(...)`.

## Checagem de consistência dos contadores de pedido — "ground truth" desatualizada (bug achado e corrigido 2026-11-24)

Rotina `dropcore-pedidos-contadores-consistencia` (hora em hora, `lib/pedidosContadoresConsistencia.ts`)
compara o contador real da tela (`fn_fornecedor_pedidos_lista`/`fn_seller_pedidos_lista`)
contra um cálculo "verdade" feito por fora de propósito
(`fn_fornecedor_pedidos_contadores_ground_truth`/`fn_seller_pedidos_contadores_ground_truth`,
escritas 2026-11-11 sem reaproveitar a lógica de produção — se reaproveitasse, um bug em
produção se repetiria aqui e a checagem nunca acusaria nada). Avisa admin
(`contador_pedidos_divergente_admin`), não corrige nada sozinha.

**Bug achado**: as duas "verdade" só consideravam `em_devolucao`/`devolvido`/
`devolucao_sem_fornecedor` como aba "Devolução" — ficaram desatualizadas desde que Troca
(`financial_troca_pendente`, 2026-11-14, depois da checagem ter sido escrita) passou a somar
`troca_em_andamento`/`troca_concluida` nessa mesma aba em produção (`devolucao_nao_procede`
também nunca tinha entrado). Resultado: alarme falso todo pacote que só tem pedido nesses 3
status sem nenhum outro no mesmo pacote já cobrindo a contagem — achado real: fornecedor
Djulios acusado "42 mostrado vs 41 real" só por causa de 1 pedido `troca_concluida`
isolado no próprio pacote. **Não era pedido sumido nenhum**, confirmado comparando pedido a
pedido antes de mexer.

**Corrigido** (`web/scripts/fix-pedidos-contadores-ground-truth-troca-nao-procede.sql`): as
duas "verdade" agora incluem os mesmos 6 status que produção já usa pra "Devolução".
Lição: função "verdade" não reaproveita a lógica de produção de propósito, mas isso também
significa que ela não acompanha sozinha quando produção ganha status novo — vale conferir as
duas em conjunto sempre que um novo status entrar na aba "Devolução" de qualquer lado.

## Etiqueta ML travada em "status: pending" por semanas — peso de embalagem quase zero (achado e corrigido 2026-11-24)

Achado ao investigar 2 pedidos específicos sem etiqueta: **38 pedidos sem etiqueta** no
total (8,8% do volume de 30 dias), crescendo rápido — 0% até a semana de 09/11, 12,9% na
semana de 16/11, **32% na semana de 23/11**. Quase todos com o mesmo erro do ML
(`SHPLAB0200`, `"status is pending"` — shipment nunca sai do estado inicial).

**Causa raiz**: 28 SKUs do fornecedor Djulios (`DJU002001-012`, `DJU003001-016`) nasceram
com `peso_kg = 0.0002` (0,2 grama — bug de unidade kg/grama numa importação antiga; o pai do
grupo e os irmãos criados depois tinham `0.25` certo). Mercado Livre não consegue calcular
frete com peso praticamente zero, então o shipment desses anúncios fica preso em `pending`
pra sempre — explica o salto a partir da semana de 16/11. O bug no código que cria variante
**já tinha sido corrigido em 2026-11-16** (`app/api/fornecedor/produtos/multivariante/route.ts`,
guard `PESO_KG_MIN_PLAUSIVEL` rejeita peso < 10g desde então — ver comentário no código
citando esse mesmo achado), mas os 28 SKUs já existentes continuaram com o dado ruim, e os
anúncios no ML já publicados com esse peso quase zero nunca foram corrigidos.

**Corrigido**:
1. `UPDATE skus SET peso_kg = 0.25` nos 28 SKUs (direto no banco, confirmado contra os
   irmãos/pai do mesmo grupo).
2. Correção do dado local sozinha não muda o que já estava publicado no ML — criada rota
   pontual `web/app/api/cron/fix-peso-embalagem-djulios/route.ts` (não é cron agendado, só
   reusa o padrão `CRON_SECRET`) que reenvia `SELLER_PACKAGE_WEIGHT/_LENGTH/_WIDTH/_HEIGHT`
   pros 254 vínculos seller×anúncio×SKU afetados (10 sellers), disparada uma única vez via
   `dropcore_cron_http_post`.
3. Os pedidos que já tinham esgotado as 500 tentativas automáticas de buscar a etiqueta
   (`etiqueta_tentativas` resetado pra baixo do teto) voltam a ser pegos pelo
   `dropcore-etiqueta-ml-retry` (15 em 15 min) assim que o ML processar o peso novo.

**Resultado do disparo (2026-11-24)**: 210 vínculos avaliados, 138 corrigidos no ML com
sucesso, 72 falharam só por "sem token ML pro seller" — 100% explicado por exatamente 2
sellers com a conexão Mercado Livre quebrada (36 itens cada, bate exato: 36+36=72):
**Galileus Comércio De Roupas Ltda** (nunca conectou, sem linha em
`seller_mercadolivre_integrations`) e **Segattovestuário Ltda** (token nulo desde 01/10).
Segattovestuário foi excluída da base no mesmo dia (conta de teste, pedido do Sr Stark —
ver seção de exclusão de seller abaixo). Galileus segue precisando reconectar manualmente
pra esses 36 anúncios corrigirem.

## `skus.upseller_baixa_pendente` — fecha gap de estoque de fornecedor com ERP externo sem API de escrita (2026-11-28)

`web/scripts/add-fornecedor-upseller-baixa-pendente.sql`. Caso real: fornecedor DJULIOS vende
no próprio marketplace controlando estoque pelo UpSeller (ERP de terceiro que sincroniza pra
várias contas/canais dele). Toda venda feita por um seller do DropCore baixa
`skus.estoque_atual` normalmente, mas esse número nunca chegava até o UpSeller — o fornecedor
dependia de repassar manualmente, e as vendas que ele esquecia de repassar deixavam o UpSeller
com estoque inflado, causando quebra de estoque (oversell) nos canais dele.

**Investigado e descartado**: conectar o UpSeller via API, como já é feito com
`fornecedor_mercadolivre_integrations`. A API aberta da UpSeller (confirmado direto na doc
oficial, 26/11/2026) é **só leitura de estoque** — "Restrições: Somente leitura, não é possível
modificar estoque, entrada de mercadorias ou transferência". Escrita de estoque só existiria no
plano Profissional (R$583/mês, só anual) via formulário de liberação — fornecedor recusou pagar
o upgrade.

**Solução sem custo**: a UpSeller aceita planilha de ajuste de estoque fora da API, em qualquer
plano — `Estoque > Entrada/Saída > Saída Manual > Criar Saída > Importar SKU`. O modelo baixado
direto da conta do fornecedor (confirmado ao vivo, 28/11/2026) tem só 2 colunas obrigatórias,
**SKU** e **Quantidade** (limite 1-999999), e funciona como DELTA (dá baixa pela quantidade
informada, não substitui por valor absoluto) — não precisa saber o saldo atual no UpSeller pra
calcular nada.

Coluna nova `skus.upseller_baixa_pendente` (integer, default 0) conta quantas unidades foram
vendidas por sellers desde a última vez que o fornecedor confirmou ter repassado pro UpSeller.
Soma dentro de `rpc_debitar_estoque_sku` (mesma transação do débito real de estoque — só
dispara em venda de verdade, nunca em edição/import manual do fornecedor, que usa outras RPCs)
e desconta (com `GREATEST(0, ...)`) dentro de `rpc_reverter_estoque_sku` no cancelamento.
Índice parcial `idx_skus_fornecedor_upseller_baixa_pendente` em
`(org_id, fornecedor_id) WHERE upseller_baixa_pendente > 0` cobre o filtro da RPC de listagem
(confirmado com `EXPLAIN ANALYZE` — Bitmap Index Scan, não Seq Scan).

2 RPCs novas (regra 9 — `SECURITY DEFINER`, só `service_role`):
`fn_fornecedor_upseller_baixas_pendentes_lista` (lê SKU + quantidade pendente, alimenta a tela
e o arquivo de export) e `fn_fornecedor_upseller_baixas_pendentes_confirmar` (recebe os itens
que acabaram de ser exportados e desconta exatamente essa quantidade do contador — não zera
tudo, pra não perder venda que entrou na janela entre exportar e confirmar).

Não existe tabela de integração nem credencial pra guardar — sem API, não tem o que conectar.

## `deleteSellerCascade` — tabelas novas sem FK coberta (bug achado e corrigido 2026-11-24)

Exclusão real da seller Segattovestuário Ltda (conta de teste, 1135 pedidos + 704 lançamentos
financeiros) travou repetidas vezes em `DELETE FROM sellers` por FK de tabelas que nasceram
depois da função (`seller_ai_runs`, `seller_ulisses_preferencias`, etc.) nunca terem sido
adicionadas a `lib/sellerDeleteCascade.ts`. Conferido contra `information_schema` todas as FK
`seller_id -> sellers.id` existentes hoje e adicionadas à função: `seller_mercadolivre_sku_map`,
`seller_mercadolivre_integrations` (+ `linked_seller_id`, que vira `NULL` em vez de apagar —
pertence a outro seller), `seller_fornecedor_vinculos`, `ml_sync_falhas`, `ml_sync_log`,
`seller_ai_preferences`, `seller_ai_runs`, `seller_ai_acoes`, `seller_ai_disputas_fornecedor`,
`seller_ulisses_preferencias`, `seller_ai_chat_sessions`, `seller_ml_devolucoes_detectadas`,
`ml_devolucao_calibracao_log`, `financial_troca_pendente`, `seller_produtos_ml_publicados`,
`seller_invites`, `org_members`. Mesma lição do fix de `fn_devolucao_liberar_automatico`:
schema cresce, função auxiliar escrita uma vez só fica pra trás — vale reconferir contra
`information_schema` da próxima vez que uma exclusão travar com erro de FK sem mensagem clara.

## Nome da guia de medidas não escopava por seller — 2º seller a publicar sempre colidia (bug achado e corrigido 2026-11-24)

`app/api/seller/mercadolivre/publicar-anuncio/route.ts` monta o nome da guia de medidas
(`SIZE_GRID_ID`) como `${grupoKey} ${tamanhos} - ${titulo}` — determinístico só por
produto do fornecedor + lista de tamanhos + título, **sem nada do seller**. Isso foi pensado
em 2026-11-16 pra evitar o MESMO seller recriar uma guia duplicada numa 2ª tentativa, mas
como o Centro de Distribuição tem **vários sellers vendendo o mesmo produto do mesmo
fornecedor**, o nome gerado é **idêntico pra todo mundo** que tenta publicar aquele produto —
o Mercado Livre scopa chart por nome+domínio+marca+gênero, não por seller. Resultado real:
o 1º seller a publicar cria a guia normalmente; **todo seller seguinte que tentar publicar o
mesmo produto pela 1ª vez falha 100% das variantes** com `"is already in use in another
chart"`, mesmo nunca tendo tentado antes — o reaproveitamento por `ml_chart_id`
(`fn_seller_produto_ml_guia_medidas_grupo_get`) é escopado por `seller_id`, então nunca
encontra a guia do OUTRO seller, e a tentativa de criar uma nova sempre colide com o nome já
usado por ele.

**Corrigido**: nome agora inclui os 8 primeiros caracteres do `seller.id` logo depois do
`grupoKey` (mesma parte "nunca cortada pelos 60 caracteres" que o `grupoKey` já usava) —
`${grupoKey}-${seller.id.slice(0,8)} ${tamanhos} - ${titulo}`. Cada seller passa a ter seu
próprio nome de guia, único de verdade, sem colidir com o de outro seller vendendo o mesmo
produto. Não corrige retroativamente guias já travadas com o nome antigo (cada seller afetado
precisa só tentar publicar de novo — o novo nome não vai colidir).

## `mlCriarAnuncio` omitia `title` quando usava `family_name` — quebrava em categoria de roupa (achado 2026-11-24, confiança média)

Assim que o fix da guia de medidas acima desbloqueou a Ravelle a tentar publicar de novo, bateu
num erro DIFERENTE, 22/22 variantes: `"The field family name is invalid; The body does not
contains... [title]"`. `mlCriarAnuncio` mandava `family_name` OU `title`, nunca os dois juntos
(ver comentário original: testado ao vivo 2026-11-15, mas pra um cenário/categoria diferente).
Corrigido pra mandar `title` sempre, com `family_name` somado quando aplicável — resposta
direta ao que o próprio erro do ML pediu. **Não testado ao vivo ainda** (sem acesso à API do ML
neste ambiente) — confirmar no próximo retry real do seller antes de considerar fechado.

**Atualização**: retry real da Ravelle bateu de novo na colisão de nome da guia, mesmo já
com o sufixo do seller — ver próxima seção, causa raiz mais profunda encontrada e corrigida.

## Guia de medidas criada com sucesso no ML mas nunca persistida se a publicação falhar depois (causa raiz real, 2026-11-24)

Retry real da Ravelle, já com o nome da guia incluindo o `seller.id` (seção acima), bateu na
MESMA colisão de novo: `"DJU003000-a93458e3 PMGGG - ..." is already in use in another
chart"`. Causa: `fn_seller_produto_ml_publicar_registrar` (que grava `ml_chart_id`/
`ml_chart_row_id`) só roda **depois de um item publicar com sucesso** — está dentro do loop
por variante, depois do `if (!resultado.ok) continue`. Na tentativa anterior (bloqueada pelo
bug de `family_name`/`title` da seção acima), a guia foi criada com SUCESSO no ML, mas como
**todas** as 22 variantes falharam na sequência, a guia nunca foi salva em
`seller_produtos_ml_publicados` (que exige `ml_item_id NOT NULL` — não dá pra guardar só a
guia ali). A tentativa seguinte não encontra nada, recria com o nome determinístico de
sempre, e colide com a guia-fantasma que ela mesma criou antes.

**Corrigido**:
1. Tabela nova `seller_produto_ml_guia_medidas_cache` (`seller_id, grupo_key` PK, RLS própria
   — só leitura via `fn_user_can_access_seller`) + RPCs `fn_seller_produto_ml_guia_medidas_
   cache_upsert`/`_get` (`service_role` only). Gravada **imediatamente** depois de
   `mlCriarGuiaMedidas` suceder, antes de tentar publicar qualquer variante — não depende
   mais do resto da publicação dar certo.
2. Lookup de reaproveitamento (`publicar-anuncio/route.ts`) agora checa esse cache como 2º
   fallback (depois de `seller_produtos_ml_publicados`, antes de tentar criar uma guia nova),
   com a mesma conferência de cobertura de tamanho + `mlGuiaMedidasCompleta` de sempre.
3. Nome da guia ganhou sufixo de timestamp (base36) — com o cache cobrindo reaproveitamento
   de verdade, o nome não precisa mais ser determinístico pra "bater" com uma tentativa
   anterior; só precisa ser aceito pelo ML na hora. Isso também destrava na hora qualquer
   tentativa já presa colidindo com o nome antigo (como a da Ravelle).

**Atualização**: retry real da Ravelle passou da guia de medidas sem erro (confirma os 2 fixes
acima), mas bateu num 3º erro — ver próxima seção.

## `family_name` + `SIZE_GRID_ID` juntos rejeitados pelo ML (achado 2026-11-24, confiança média)

3º retry real da Ravelle: guia de medidas OK, mas 22/22 variantes recusadas com `"The field
family name is invalid"` (sem mais reclamar de `title` — confirma que o fix de title ajudou).
Mesma família de restrição já documentada pra `variations` + `family_name` juntos (ver
comentário em `mlCriarAnuncioComVariacoes`, removida) — aqui é `family_name` +
`SIZE_GRID_ID`/`SIZE_GRID_ROW_ID` (toda categoria que exige guia de medidas). Corrigido: não
manda mais `family_name` quando a categoria exige guia de medidas — cada variante publica
como item independente, sem agrupamento visual por família (perde só o agrupamento
cosmético, não a venda). **Confiança média** — é a mesma lógica de correlação do fix anterior,
não testado ao vivo (sem acesso à API do ML neste ambiente); confirmar no próximo retry real.

**Atualização**: retry real (seller Lannabella, não Ravelle — ambas bateram na mesma cadeia de
bugs do mesmo fluxo) confirmou que o erro de `family_name` sumiu de vez. Apareceu um 4º erro,
já corrigido — ver próxima seção.

**Atualização 2026-11-25 — a regra acima não é universal, revertida pra fallback com retry**:
seller Noblesse, MESMA categoria MLB107292, MESMA guia de medidas (SIZE_GRID_ID/ROW_ID
funcionando, cache reaproveitado), e as 9 variantes do grupo DJU002000 foram recusadas 9/9 com
o erro OPOSTO: `"The body does not contains some or none of the following properties
[family_name]"` — ou seja, pra esse produto o ML **exige** `family_name`, mesmo com guia de
medidas presente, contradizendo a premissa de que "guia de medidas ⇒ nunca mandar
family_name" documentada acima. Como os dois casos são idênticos em categoria/guia e tiveram
exigência oposta do ML, a causa real não é a categoria nem a presença da guia — não
identificada. Corrigido com fallback adaptativo em vez de uma regra fixa: tenta publicar com o
valor "mais provável" de `family_name` pra aquele caso (mesma heurística de antes); se o ML
recusar citando especificamente `family_name` (faltando OU inválido — regex
`/family[_ ]?name/i` no texto do erro), tenta de novo uma vez só com o valor oposto antes de
desistir da variante. Ver `mlCriarAnuncio` chamado 2x em `publicar-anuncio/route.ts`.
**Confiança média** — resolve os dois casos conhecidos (Ravelle/Lannabella e Noblesse), mas a
causa raiz real da exigência variar continua desconhecida; se aparecer um 3º padrão de erro
devolvido pelo ML citando `family_name` que o regex/fallback não cubra, registrar aqui.

**Atualização 2026-11-25 — 2ª tentativa da Noblesse revelou um 3º conflito**: antes dessa
mensagem de erro ficar mais detalhada (ver seção de melhoria do `causa` em
`mlCriarAnuncio`), a 2ª tentativa (fallback acima, ligando `family_name` de volta) falhava
com um código genérico sem dizer o quê. Com a mensagem completa, ficou claro: `family_name` +
guia de medidas (`SIZE_GRID_ID`/`SIZE_GRID_ROW_ID`) juntos — combinação que literalmente nunca
tinha sido mandada pro ML antes desse fallback existir (o fix de 24/11 foi criado exatamente
pra NUNCA deixar isso acontecer) — faz o ML recusar com `"The fields [title] are invalid for
requested call"`. Ou seja, o achado de 2026-11-24 ("manda `title` sempre, independente de
`family_name`") só vale quando NÃO tem guia de medidas junto; com os três (`title` +
`family_name` + `SIZE_GRID_ID`) o `title` vira o campo inválido. Corrigido: `titulo` virou
opcional em `mlCriarAnuncio`, e o fallback de `publicar-anuncio/route.ts` omite `titulo` só
nessa combinação específica (guia de medidas presente E o retry ativando `family_name`) — fora
dela `titulo` continua sempre obrigatório. **Confiança alta** — mensagem do ML é literal.
Também corrigido en passant: a extração de erro de `mlCriarAnuncio` só mostrava
`cause[].code` genérico (ex. `"body.invalid_fields"`) quando `cause[].message` vinha vazio,
escondendo justamente esse tipo de detalhe — agora sempre junta a mensagem de nível raiz do
ML (`json.message`) também, não só uma das duas.

## Guia de medidas: 2 achados separados num vestido "tamanho único" (Consenso, 2026-11-25)

Retry real, seller Consenso, categoria Vestidos/`DRESSES` (`CON001000`) — 2 problemas
diferentes no mesmo erro de criação de guia de medidas:

1. **Dado faltando, não é bug**: `DRESSES` exige busto+cintura+quadril+comprimento TODOS
   juntos (ver comentário em `ATRIBUTO_MEDIDA_POR_DOMINIO`); esse produto só tinha
   busto/cintura/comprimento cadastrado — ML recusa com `"Required attribute
   GARMENT_HIP_WIDTH_FROM was not found"`. Precisa o fornecedor/admin preencher Quadril pela
   tela normal — não dá pra inventar o valor.
2. **Bug de código real — 1ª hipótese (errada) e causa raiz de verdade**: `mlCriarGuiaMedidas`
   mandava o tamanho cru (`"ÚNICO"`, maiúsculo) direto nos atributos `SIZE`/`FILTRABLE_SIZE`
   da guia — ML recusa com `"Value ÚNICO in attribute FILTRABLE_SIZE is incorrect"`. Primeira
   correção (casar `tamanho` contra `valoresPermitidos` antes de montar os dois atributos,
   mesmo princípio de `melhorValorPermitidoMl` já usado no atributo de Tamanho do item) **não
   resolveu** no retry real — o erro persistiu idêntico. Conferido direto em
   `GET /categories/MLB108704/attributes` (endpoint público do ML, sem precisar de token): o
   atributo `FILTRABLE_SIZE` tem `tags: {hidden: true, read_only: true}` — é um atributo
   **calculado pelo próprio ML a partir de `SIZE`**, não é pra mandar valor nenhum nele. Pra
   "Vestidos" ele nem tem `"Único"` na lista de valores (só letra P/M/G/... e faixa de idade de
   roupa infantil) — por isso NENHUM valor mandado ali teria funcionado, a hipótese de
   "só precisa casar o valor certo" estava errada. `SIZE` (não `read_only`) já tem `"Único"` na
   própria lista e segue recebendo o valor casado normalmente. Corrigido de verdade: tirado
   `FILTRABLE_SIZE` de `mlCriarGuiaMedidas` por completo — só `SIZE` vai pros atributos da
   linha da guia. `valoresPermitidosTamanho` continua existindo, agora buscando
   `categoriaAtributos.find(SIZE)` (não mais `FILTRABLE_SIZE ?? SIZE`).
   Efeito colateral corrigido junto: a chave de `rowIdPorTamanho` (usada tanto na publicação
   quanto no cache `seller_produto_ml_guia_medidas_cache`) agora é sempre `.toUpperCase()` na
   origem — antes vinha com a casing que o ML decidisse devolver pro `SIZE` (ex. `"Único"`,
   misto), que não batia com a busca (`r.tamanho.trim().toUpperCase()`) e deixava a variante
   publicar sem `SIZE_GRID_ID` silenciosamente.
   **Atualização — retry real tirando `FILTRABLE_SIZE` de vez quebrou de outro jeito**: ML
   recusou com `"Required attribute FILTRABLE_SIZE was not found in row SIZE Único"` — apesar
   de `hidden`+`read_only` no atributo do item, a criação da guia (`POST /catalog/charts`)
   exige ele mesmo assim. E sua lista de valores aceitos é DIFERENTE da de `SIZE` (só
   letra/faixa de idade, sem nenhum equivalente a "tamanho único"). Decisão confirmada com o
   Sr Stark: quando não existe valor de `FILTRABLE_SIZE` compatível com o tamanho real, usa
   `"M"` como aproximação só pro filtro interno do ML — `SIZE` continua com o valor real
   (`"Único"`), que é o que o comprador vê. `mlCriarGuiaMedidas` ganhou
   `valoresPermitidosFiltrableSize` (lista própria, separada de `valoresPermitidosTamanho` que
   é só de `SIZE`) com esse fallback pra `"M"`.
   **Confiança média** — a parte `hidden`+`read_only` continua sendo fato conferido na API; o
   fallback pra "M" é decisão de produto (convenção), não uma descoberta técnica — **ainda não
   confirmado com retry real** depois desse 3º ajuste.

## Título de variante passava de 60 caracteres pra categoria MLB107292 (achado 2026-11-24, confiança alta)

4º erro da cadeia, seller Lannabella: `"Category MLB107292 does not support titles greater
than 60 characters long"` — `[produto, cor, tamanho].join(" ")` passa de 60 pra produto+cor+
tamanho mais longos. Corrigido: `mlCriarAnuncio` trunca `title` em 60 caracteres (mesmo padrão
já usado em `mlCriarGuiaMedidas` pro nome da guia). **Confiança alta** — mensagem do ML é
literal e inequívoca, fix é direto. A mesma resposta de erro trazia outros fragmentos
("FILTRABLE_SIZE ignored", "User has not mode me1", "Mandatory free shipping added") que
parecem avisos/notas do ML empacotados junto, não necessariamente bloqueantes — não mexidos
ainda; aguardar próximo retry real pra ver se algum deles precisa de correção separada.

**Atualização — resultado real, Lannabella**: **21 de 22 variantes publicadas com sucesso**
depois dos 4 fixes em cadeia (guia de medidas, `title`, `family_name`, título de 60
caracteres). Os fragmentos de aviso ("FILTRABLE_SIZE ignored", "Mandatory free shipping
added") não bloquearam nada — eram mesmo só ruído junto do erro real de cada tentativa.
Sobrou 1 variante com um erro novo, isolado e não relacionado — ver próxima seção.

## `papelAtributoMl` casava `MAIN_COLOR` como "cor" genérico — duplicava com o tratamento dedicado (achado 2026-11-24, confiança alta)

Única variante que falhou das 22 (Lannabella, `DJU003001`, cor "Preto"): `"Attribute
MAIN_COLOR has too many values (2). Maximum values..."`. Causa: `papelAtributoMl` (
`lib/mercadoLivreAtributoMatch.ts`) classifica qualquer atributo cujo id/nome contenha
"color" como papel `"cor"` — isso inclui `MAIN_COLOR` (contém "color"). O loop genérico de
`publicar-anuncio/route.ts` processa TODO atributo papel `"cor"` e empurra um valor pra ele
(`melhorValorPermitidoMl`), **mas `MAIN_COLOR` já tem tratamento dedicado separado** mais
abaixo no mesmo arquivo (`melhorValorPermitidoMlPorConteudo`, matcher mais permissivo) — sem
exclusão, os dois empurravam valor pro MESMO atributo, virando `values: [a, b]` (2 valores,
categoria só aceita 1). Só apareceu nessa variante porque "Preto" é simples o bastante pra
bater nos dois matchers ao mesmo tempo (os outros 21 cores provavelmente só bateram em um
dos dois). Corrigido com o mesmo princípio já usado pra `SIZE_GRID_ID` na mesma função:
`idNorm === "main_color"` retorna `null` (não classifica como papel "cor"), deixando o
tratamento dedicado ser o único a mexer nesse atributo. **Confiança alta** — causa rastreada
no código linha a linha, não é suposição por correlação como os 2 fixes anteriores.

## Admin ganha o mesmo assistente de produto completo do fornecedor (2026-11-24)

Pedido do Sr Stark (ver memória `admin-editar-produto-fornecedor`): admin só editava campos
soltos em `/admin/catalogo` — sem categoria ML, atributos obrigatórios, fotos por variação ou
guia de medidas. Em vez de desenhar uma tela nova, reaproveitada a tela/wizard que o
fornecedor já usa, parametrizando o fornecedor por fora da sessão.

- **`lib/fornecedorAuth.ts`** ganhou `resolverFornecedorContexto(req, fornecedorIdExplicito?)`:
  tenta a sessão de fornecedor normal primeiro; se não resolver, lê `fornecedor_id` do header
  `x-fornecedor-id` (nunca de dentro de um token de fornecedor), valida via `requireAdmin` que
  quem chama é staff admin/owner, confere que o fornecedor pertence à org do admin, e retorna o
  mesmo formato `{fornecedor_id, org_id, user_id}` de sempre + `via: "admin"|"fornecedor"`.
- As 9 rotas de `app/api/fornecedor/produtos/*` que o wizard usa (`route`, `[id]`,
  `[id]/imagem`, `desativar-categoria`, `foto-upload`, `grupo-adicionar-variantes`,
  `multivariante`, `tabela-medidas`, `solicitar-exclusao-grupo`) trocaram a cópia local da
  função de auth (eram 9 cópias idênticas, uma por arquivo) por essa função compartilhada —
  zero mudança na lógica de negócio de cada rota. `rascunho/route.ts` ficou de fora
  (decisão explícita: admin não mexe em rascunho do fornecedor).
- **`solicitar-exclusao-grupo`**: quando `via === "admin"`, exclui o grupo na hora (mesma
  lógica que já existia só em `alteracoes-pendentes/[id]/aprovar/route.ts` pro branch
  `exclusao_grupo`) em vez de criar pedido de aprovação — decisão explícita: admin é quem
  aprovaria mesmo, pedir aprovação pra si mesmo não faz sentido.
- **Frontend**: em vez de editar as ~34 chamadas `fetch` das 4 telas
  (`app/fornecedor/produtos/{page,criar-unico,criar-variantes,editar/[grupoKey]}`) uma a uma,
  `lib/useFornecedorAdminContexto.ts` intercepta `window.fetch` só enquanto a tela está
  montada e só pra `/api/fornecedor/produtos*`, injetando `x-fornecedor-id` — ativa quando a
  URL tem `?fornecedor_id=...`. Mesmas 4 telas ganharam: nav do fornecedor escondida em modo
  admin (`!modoAdmin &&`), links "voltar"/"criar variante"/"editar" apontando pro equivalente
  `/admin/produtos-fornecedor/*` em vez de `/fornecedor/produtos/*`, e os 4 pontos de
  rascunho (`criar-variantes`) pulados (`if (modoAdmin) return`).
- **`app/admin/produtos-fornecedor/{page,criar-unico,criar-variantes,editar/[grupoKey]}`**:
  não duplicam as telas — são reexport puro (`export { default } from "@/app/fornecedor/..."`)
  do mesmo componente, só existindo nesse caminho pra herdar o layout/nav do admin em vez do
  fornecedor. Build de produção confirmado gerando as 4 rotas com bundle quase idêntico ao
  original.
- Entrada pro fluxo: `/admin/catalogo` (tela de campos soltos existente) ganhou os botões
  "Editar completo" (por grupo) e "Criar produto completo" (com fornecedor selecionado),
  linkando pro wizard novo com `?fornecedor_id=...`.

## `ml_sync_falhas` esgotado não era terminal — reiniciava ciclo infinito pra erro permanente (achado 2026-11-26, confiança alta)

Seller Felipão, SKU DJU003031 (fornecedor Djulios): 1130 tentativas acumuladas de
`estoque_push`, 30 notificações pro admin + 5 pro seller em 36h, sempre o mesmo erro
`"available_quantity is not modifiable."`. Investigado ao vivo direto na API do Mercado
Livre (`GET /items/MLB8008986354` com o token do próprio seller): o anúncio está
**`status: "closed", sub_status: ["deleted"]`** — excluído no ML desde 18/11. Não existe
retry que resolva isso; **não há risco de oversell** (o anúncio nem está mais à venda).

Causa raiz: `ml_sync_falhas_pendente_uniq` (índice único de dedup usado no `ON CONFLICT` de
`fn_ml_sync_falha_registrar`) só cobre `status='pendente'`. Assim que uma falha esgota (100
tentativas), fica invisível pro dedup — a PRÓXIMA tentativa (toda venda, toda reconciliação,
o cron de 1min que redescobre anúncios direto na API do ML) cria uma linha NOVA do zero em
vez de atualizar a esgotada, reiniciando 0→100 pra sempre. `fn_ml_sync_falhas_resumo_admin`
soma pendente+esgotado dos últimos 48h — com o ciclo sempre recriando atividade "recente", o
alerta (dedup de só 2h) nunca parava de re-disparar.

Corrigido em `scripts/fix-ml-sync-falhas-esgotado-cooldown.sql`: índice único passa a cobrir
`pendente` E `esgotado` (`ml_sync_falhas_ativo_uniq`); `fn_ml_sync_falha_registrar` reescrita
pra, ao colidir com uma linha já `esgotado` há menos de 7 dias, **congelar** (não soma
tentativa, não atualiza `erro`/`atualizado_em`) — sai sozinha da janela de 48h do alerta em
vez de ficar "sempre recente". Esgotado com mais de 7 dias reabre um ciclo novo na MESMA
linha (não cria outra), pro caso de o problema ter se resolvido sozinho do lado do ML nesse
meio tempo. Dado existente deduplicado no mesmo script (só 1 grupo violava: as 4 linhas
esgotadas repetidas do Felipão/DJU003031, mantida só a mais recente).

**Atualização — pendência resolvida no mesmo dia**: Sr Stark pediu pra não ficar "fazendo
trabalho à toa" nem no PRIMEIRO push falho, não só esperar o cooldown. Adicionado
`mlItemEstaFechado(itemId, ctx)` (`lib/mercadoLivreApiClient.ts`) — GET leve
(`?attributes=status,sub_status`) chamado SÓ depois de um push já ter falhado (não em toda
sincronização, pra não dobrar chamada no caminho feliz). `sellerMercadoLivreSyncEstoque.ts`
agora, ao ver `status: "closed"`, **remove na hora** a linha de `seller_mercadolivre_sku_map`
daquele item (nunca mais encontrado pra tentar de novo) e chama `resolverMlSyncFalha` em vez
de `registrarMlSyncFalha` — desiste do item na primeira falha confirmada, sem esperar
esgotar 100 tentativas nem o cooldown de 7 dias. O cooldown do item anterior continua
existindo como rede de segurança pra erro permanente que NÃO seja item fechado (ex.:
catálogo/fulfillment bloqueando `available_quantity` num item ainda `active`).

## Disputa fornecedor x seller só rodava atrás do add-on pago — nenhum seller sem add-on tinha proteção (achado 2026-11-26, confiança alta)

Investigando por pedido do Sr Stark ("como tá contestações?"): `seller_ai_disputas_fornecedor`
tinha só 2 linhas no total, as duas de teste (ago/set, `fornecedor_id` nulo, seller já sem
integração ML ativa) — removidas. Zero disputa real desde então, apesar de uso real
constante do sistema (reclamação de comprador no ML é algo normal e recorrente).

Causa raiz: `detectarDisputasFornecedor` (reclamação do ML com evidência real anexada pelo
comprador — dinheiro de verdade decidindo quem arca com o custo, fornecedor ou seller) só
era chamada de dentro do gestor de IA "Amanda" (Reputação & Atendimento), que exige o add-on
pago `gestores_ia_addon_ativo`. **Nenhum seller real tem esse add-on ativo hoje** — ou seja,
toda reclamação com evidência de todo seller, desde agosto, nunca virou disputa nenhuma,
nunca foi revisada, fornecedor nunca foi notificado. Diferente da devolução
(`detectarDevolucaoMl`), que já era explicitamente "independente de add-on/saldo/teto" desde
o início (comentário no código já dizia isso) — disputa de fornecedor nunca teve esse
tratamento.

Corrigido: mesmo princípio da devolução, aplicado agora.
- `detectarDisputasFornecedorPorMlUserId` (nova, `gestorDisputasFornecedorDados.ts`) chamada
  direto no webhook `claims` (`app/api/webhooks/mercadolivre/route.ts`), sem gate de
  add-on/saldo/teto.
- `varrerDisputasFornecedorTodosSellers` + cron `dropcore-disputas-fornecedor-varredura`
  (04h30 UTC, 1x/dia — logo depois da varredura de devolução às 04h, mesmo horário de pouco
  tráfego) — rede de segurança pro caso o webhook não chegar, mesmo padrão de
  `ml-devolucao-varredura`. Ver `scripts/add-disputas-fornecedor-varredura-cron.sql`.
- Testado ao vivo contra produção: 2 sellers com reclamação aberta verificados, 0 erro.

**Confiança alta** — a causa (gate de add-on que nenhum seller tem) é fato conferido direto
no banco (`gestores_ia_addon_ativo = false` em todo seller ativo hoje), não inferência.

## Publicação no ML não respeitava a margem de segurança de estoque (achado 2026-11-26, confiança alta)

Seller Lannabella notou: produto com só 5 unidades publicava normal, mostrando "5
disponíveis" pro comprador. `publicar-anuncio/route.ts` usava `estoque_atual` cru tanto pra
decidir se tinha o que publicar quanto pra mandar `quantidadeDisponivel` — nunca usava
`aplicarEstoqueSegurancaMl` (`skuGrupoEstoqueCalculo.ts`, `ESTOQUE_SEGURANCA_ML_LIMITE = 5`:
estoque real ≤5 vira 0), que a sincronização de estoque pós-publicação já aplicava desde
antes. Resultado: publicava com 5, e a sincronização seguinte já zerava sozinha — além do
risco real de vender a última unidade sem a margem de segurança valer enquanto o anúncio
ficava no ar com "5 disponíveis".

Corrigido: `publicar-anuncio/route.ts` agora usa `aplicarEstoqueSegurancaMl` nos dois lugares
(filtro de candidatas a publicar E `quantidadeDisponivel` mandado pro ML) — mesma função que
a sincronização já usa, nunca mais duas regras divergentes pro mesmo número. Produto com ≤5
unidades não publica mais (mensagem de erro atualizada pra deixar claro o motivo).

## Teto de retry da etiqueta ML era curto demais + logs sem limpeza nenhuma (achado 2026-11-26)

Sr Stark pediu status de pedidos/estoque — achado real: 21 pedidos presos sem etiqueta (1-7
dias, até 500 tentativas), 5 deles já tinham batido o teto antigo (`MAX_TENTATIVAS_AUTO_RETRY
= 500`, ≈5 dias a cada 15min) e parado de tentar/alertar de vez — "buffer" do ML pode levar
até 20 dias pra liberar de verdade (confirmado pelo Sr Stark), não só 5. Corrigido: teto subiu
pra 1920 (≈20 dias no mesmo ritmo de 15 em 15 min, `lib/etiquetaMlRetry.ts`). Os 5 pedidos já
no teto antigo retomam sozinhos (código só verifica `tentativas &lt; teto`, nunca marca nada
irreversível) — nenhuma ação manual neles.

Junto: `ml_sync_log` (517 mil linhas / 186 MB em só 7 dias — tela admin só lê as últimas 50,
`fn_ml_sync_log_listar_admin`) e `ml_sync_falhas` resolvido nunca tinham limpeza nenhuma,
cresciam pra sempre. `fn_limpar_logs_ml_antigos` + cron diário (05h UTC, ver
`scripts/add-limpeza-logs-ml-antigos-cron.sql`): `ml_sync_log` retenção 7 dias (só log puro),
`ml_sync_falhas` resolvido retenção 30 dias (útil pra auditoria recente tipo a de hoje) —
nunca apaga `pendente`/`esgotado`. Primeira rodada manual já limpou 5.822 linhas antigas do
log.

## Rajada de "rate limit" do ML assustando seller + checagem extra piorando a rajada (achado 2026-11-26)

Pico de venda (vários sellers revendendo o mesmo fornecedor, modelo CD) gerou rajada de
`too_many_requests` em `estoque_push` (618-2104/hora em várias horas, Coimbra/Felipão/
Vinz/Ravelle simultâneos) — throttling normal do próprio ML sob volume alto, autocurado pelo
backoff já existente, sem perda de dado real. Dois problemas encontrados:

1. A checagem de "anúncio fechado" (`mlItemEstaFechado`, achado do mesmo dia — ver seção
   acima sobre `ml_sync_falhas`) disparava em TODA falha de push, inclusive rate limit —
   gastando uma chamada extra ao ML bem na hora em que ele já estava limitando, piorando a
   própria rajada. Corrigido em `sellerMercadoLivreSyncEstoque.ts`: pula essa checagem quando
   o erro já é `too_many_requests`/rate limit (motivo já é conhecido, não é item fechado).

2. `notifyAdminsMlSyncProblema.ts` (avisos de falha recorrente, pro admin e pro seller) sempre
   dizia "sua conexão com o Mercado Livre está com problema" / "reconecte agora em
   Integrações" / "provavelmente precisa reconectar", **mesmo quando o motivo era só rate
   limit** — reconectar não ajuda nesse caso (nem é o problema) e só assusta o seller à toa;
   chegou a gerar mensagem preocupada de seller direto pro Sr Stark. Corrigido: nova função
   `ehErroRateLimit(erro)` (regex `too_many_requests|rate.?limit`) separa os dois casos —
   rate limit vira título/mensagem calma ("atualização com atraso temporário... comum em pico
   de venda... não precisa reconectar nada... já tentando de novo sozinho"), motivo real
   (token expirado, não autorizado etc.) mantém o aviso urgente de reconectar.

## Publicação ML não formava família quando marca+modelo era nova (achado 2026-11-27)

Lannabella publicou "Camisa Manga Curta Gola Padre Dunas" (4 variantes de tamanho) e cada uma
virou anúncio solto pro comprador, sem seletor de Cor/Tamanho — diferente do que acontecia com
outros sellers (ex. Noblesse/Djulios), onde o Mercado Livre agrupa os anúncios automaticamente
numa única página de família (`/up/...`). Confirmado ao vivo (Gestão de anúncios + página
pública dos dois sellers): a diferença não é código, é que `publicar-anuncio/route.ts` nunca
mandava `family_name` na 1ª tentativa pra categoria com guia de medidas (`exigeGuiaMedidas`) —
só mandava se o ML reclamasse depois. Isso deixava o agrupamento 100% dependente do ML
reconhecer marca+modelo sozinho (só funciona pra combinação já publicada antes — Djulios tinha
histórico, Lannabella usou marca nova "Legacy Uomo" pela 1ª vez, então nunca formou família).

Corrigido: agora manda `family_name` desde a 1ª tentativa sempre que a categoria exige guia de
medidas, no combo já comprovado ao vivo que funciona (achado 2026-11-25, Noblesse): `titulo`
omitido junto (o ML deriva o título da família nesse caso). Mantido o retry sem `family_name`
pro caso Ravelle (2026-11-24), onde o ML às vezes recusa `family_name` mesmo com guia de
medidas — nesse fallback `titulo` volta normal.

**Atualização no mesmo dia — causa real confirmada: falta a tag `user_product_seller` na
conta.** Testei a correção ao vivo republicando a Lannabella: continuou sem agrupar, mesmo
erro de sempre ("The field family name is invalid"). Hipótese da marca "Legacy Uomo" colidir
com marca de outro vendedor — descartada (testei com marca genérica e guia de medidas 100%
nova, continuou falhando). Hipótese de reputação/conta nova — também descartada: republiquei
o MESMO produto (mesma marca "Legacy Uomo") numa 2ª conta nova, Smooth Modas, e funcionou
perfeito — os 4 itens saíram com o mesmo `family_id` (confirmado via `GET /items/{id}` direto
na API do ML). Comparando o perfil bruto (`GET /users/{id}`) das duas contas, achei a
diferença real: **Smooth tem a tag `"user_product_seller"` no array `tags` do perfil; a
Lannabella não tem — tem `"eshop"` no lugar.** Essa tag é a permissão interna do Mercado Livre
pra participar do sistema de família/User Product via API; sem ela, a criação de família é
sempre recusada, não importa marca/categoria/guia de medidas. As duas contas vieram de fluxos
de cadastro diferentes no Mercado Livre (Smooth: `registration-social-marketplace`, direto no
ML; Lannabella: `mercadopago-company`/`mp-v3`, via Mercado Pago) — provável motivo dela nunca
ter ganhado essa tag automaticamente — mas **idade de conta foi descartada como explicação**:
comparei o perfil bruto de 5 contas (Noblesse, Ravelle, Felipão, Lannabella, Smooth) — Ravelle
e Felipão são de fevereiro/2025 (bem mais antigas que a Lannabella, novembro/2025) e têm
`user_product_seller` normal; Lannabella é a ÚNICA das 5 sem a tag, sem nenhum padrão visível
(telefone, CNPJ, status da conta — tudo idêntico entre as 5). Parece falha pontual/isolada do
Mercado Livre só nessa conta específica. **Isso é 100% do lado do Mercado Livre, fora do
alcance do código** — a correção (`family_name` na 1ª tentativa) está certa e funciona sozinha
pra toda conta que já tiver `user_product_seller`; pra Lannabella só resolve se o próprio
Mercado Livre liberar essa tag pra conta dela (contato direto com o suporte deles, fora do
nosso controle).

## Push de estoque pro ML do PRÓPRIO FORNECEDOR ficou 100% quebrado sem alerta nenhum (incidente 2026-11-28, fornecedor DJULIOS)

Investigando divergência de estoque entre UpSeller e DropCore do fornecedor DJULIOS (ver seção
`skus.upseller_baixa_pendente` acima), a hipótese inicial foi "UpSeller ainda escrevendo no ML
dele por fora". Testando de verdade (`PUT /items/{id}` direto na API do ML, fora do app),
achamos a causa real: **o push `pushEstoqueToFornecedorMercadoLivre` (DropCore → anúncio
próprio do fornecedor) estava retornando erro em 100% das tentativas** (467 de 467), sempre o
mesmo erro:

```json
{ "status": 403, "code": "PA_UNAUTHORIZED_RESULT_FROM_POLICIES", "blocked_by": "PolicyAgent",
  "message": "At least one policy returned UNAUTHORIZED." }
```

GET (leitura) sempre funcionou normal — só PUT (escrita) falhava, em qualquer item, mesmo token
válido e conta ativa (`sell.allow: true` no `/users/me`). Isso mascarava o problema: o cron de
5 em 5 min (pull) continuava rodando "ok", porque só lê; a escrita de volta pro próprio anúncio
é que estava morta, silenciosamente, e **nunca tinha nenhum alerta** (só `console.error`, que
ninguém vê) — diferente do push pro ML dos *sellers*, que já tem fila de retry
(`ml_sync_falhas`) e alerta de admin (`mlSyncAlertaAdmin.ts`).

**Causa raiz, achada em 2 camadas** (as duas precisaram ser corrigidas):
1. O app "DropCore Fornecedor" (Mercado Livre Developers, `client_id` terminando em `...8320`)
   tinha a Permissão Funcional **"Publicação e sincronização" configurada só como "Leitura"**,
   não "Leitura e escrita" — isso bloqueia qualquer `PUT /items` pro PolicyAgent do ML, mesmo
   com token/conta válidos. Corrigido em Permissões do app → "Publicação e sincronização" →
   "Leitura e escrita".
2. Mesmo depois de corrigir o app, o **token que o DJULIOS já tinha autorizado antes continuou
   com o escopo antigo** (mudar a permissão do app não migra token já emitido) — a autorização
   dele aparecia como **"INATIVO"** em Desenvolvedores → App → Administrar permissões. Só
   resolveu de verdade depois que ele clicou em "Reconectar" em
   `/fornecedor/integracoes-marketplace` e reautorizou — gera token novo já com escrita.

Depois das 2 correções: push real testado, `itens_atualizados: 381, falhas: 21` (as 21 falhas
restantes são `item.available_quantity.not_modifiable`, erro de negócio normal do ML por item,
não o bloqueio de conta). Comparação ao vivo ML × DropCore foi de ~29 SKUs divergentes pra 2.

**Correção estrutural pra não repetir em silêncio** (`web/scripts/add-fornecedor-mercadolivre-push-alerta.sql`):
3 colunas novas em `fornecedor_mercadolivre_integrations` (`ml_push_falhas_consecutivas`,
`ml_push_ultimo_erro`, `ml_push_ultimo_alerta_em`) + RPC
`fn_fornecedor_mercadolivre_push_falha_registrar` (zera o contador numa rodada com pelo menos
1 sucesso; só soma quando a rodada inteira falha — `itens_atualizados = 0 e falhas > 0` — esse
é o sinal de bloqueio sistêmico de conta/app, diferente de falha pontual de 1 item que convive
com sucesso nos outros itens da mesma rodada). A partir de 3 falhas sistêmicas seguidas,
`web/lib/notifyAdminsFornecedorMlPushFalha.ts` avisa os admins da org (sino + e-mail), com dedup
de 2h (`fn_fornecedor_mercadolivre_push_alerta_marcar`) pra não virar spam enquanto o problema
persiste. Chamado no fim de `pushEstoqueToFornecedorMercadoLivre`
(`web/lib/fornecedorMercadoLivreSyncEstoquePush.ts`), best-effort (nunca derruba o push em si).

## Auditoria de segurança de acesso — 2026-12-01 (`web/scripts/fix-rls-coluna-valor-dropcore-pedidos-ledger.sql`)

Auditoria completa (gatilho: 4 contas com `role_base=admin` e `fornecedor_id`/`seller_id`
null achadas em `org_members`, sem rastro em `admin_audit_log`) cobrindo `org_members`, RLS
de todas as tabelas, segurança de todas as RPC, rotas de API e buckets de Storage. Achados e
correções:

1. **CRÍTICO, corrigido** — RLS controla linha, não coluna. `pedidos` e `financial_ledger`
   tinham `valor_dropcore`/`valor_total`/`valor_fulfillment_dropcore` liberados por GRANT de
   tabela inteira pra `authenticated`/`anon`; como a policy de linha já libera o fornecedor
   vinculado (`fn_user_can_access_fornecedor`/`_ledger`), ele conseguiria em tese ler a
   comissão da DropCore via client direto do Supabase (fora do app), violando a regra
   inegociável 2. Corrigido com `REVOKE ALL` + `GRANT` explícito só nas colunas seguras —
   **achado de sintaxe**: Postgres não deixa "excluir 1 coluna" de um GRANT de tabela inteira
   via REVOKE de coluna (o grant amplo sempre prevalece) nem deixar uma lista de colunas
   valer pra mais de 1 privilégio na mesma cláusula (`REVOKE SELECT, INSERT, UPDATE (col) ON
   t` só restringe o último — `UPDATE`; `SELECT`/`INSERT` saem revogados da tabela inteira sem
   querer). Única forma correta: `REVOKE ALL` + `GRANT SELECT (...), INSERT (...), UPDATE
   (...)` com a lista de colunas repetida em cada privilégio, sem nenhum `GRANT` de tabela
   inteira no meio do caminho. `service_role` (todo `supabaseAdmin` do backend) não é afetado.
2. **Corrigido** — 4 contas em `org_members` com admin irrestrito (`fornecedor_id`/`seller_id`
   null) inseridas direto no banco (sem passar pela tela `/org/membros`, que só cria
   `role_base: operacional`, nem pelo convite de fornecedor, que sempre grava `fornecedor_id`
   preenchido — os 2 fluxos de código foram revisados e não criam esse estado). Removidas.
3. **Corrigido** — `repasses_fornecedor` (tabela legada, 0 linhas, 0 uso no código, substituída
   por `financial_repasse_fornecedor`) tinha policy de SELECT sem checar `fornecedor_id`/
   `role_base` (qualquer membro ativo da org lia repasse de todos os fornecedores). Removida.
4. **Achados sem ação necessária** (documentado aqui pra não re-investigar à toa): `pg_proc`
   tem 11 funções sem `REVOKE EXECUTE FROM PUBLIC` explícito, mas nenhuma acessível por
   `anon`/`authenticated` via PostgREST (baixo risco); webhooks do Mercado Livre não validam
   assinatura (limitação já documentada no próprio código-fonte, mitigada por nunca aplicar
   dado do payload direto); `dropcore_design_tokens`/`produto_tabela_medidas` têm
   `USING(true)` mas são dado público de UI, não sensível; nome de coluna `valor_total`
   significa "bruto" em `financial_ledger` mas "líquido do fornecedor" em
   `financial_repasse_fornecedor` — não é falha, mas confunde quem for mexer depois.

## `fornecedor_pedidos_ml` — "Meus Pedidos", fornecedor puxa a própria venda do Mercado Livre pro DropCore (2026-12-02)

`web/scripts/create-fornecedor-pedidos-ml.sql`. Pedido do Sr Stark: visão maior é o CD
DropCore passar a fazer fulfillment também da venda que o fornecedor faz DIRETO na própria
conta Mercado Livre dele (hoje o CD só despacha pedido de seller — modelo dropshipping).
Antes de ligar o CD nisso (fase futura, com cobrança), 1º passo é só uma ajuda: o fornecedor
consegue ver os próprios pedidos ML dentro do DropCore e imprimir a etiqueta de lá, sem sair
da plataforma. **Sem cobrar nada, sem tocar no financeiro da DropCore** (sem repasse, sem
`valor_dropcore`) — venda 100% do fornecedor, ML cobra a taxa dele direto. Piloto: só
Djulios por enquanto (único fornecedor com `fornecedor_mercadolivre_integrations` ativa
pra teste real).

Tabela própria, não reaproveita `pedidos` de propósito: `pedidos` é profundamente acoplado
ao modelo financeiro do seller (repasse, `valor_dropcore`, SKU do catálogo DropCore) — essa
venda não tem seller no meio nem repasse nenhum. Misturar arriscava essas linhas caírem sem
querer em alguma RPC financeira que assume todo pedido tem `seller_id`.

Colunas: `org_id`, `fornecedor_id`, `marketplace_numero` (unique por fornecedor, idempotência),
`marketplace_pack_id`, `status_ml` (status bruto do próprio ML, só informativo), `comprador_nome/cidade/uf`
(do `shipment.receiver_address`, mesmo padrão de `buscarDestinatarioReal` no fluxo do
seller), `valor_total`, `itens` (jsonb no formato `ItemInfoEtiqueta[]` de
`lib/etiquetaInfoPagePdf.ts` — reaproveitado direto na hora de desenhar a etiqueta, sem
remapear), `etiqueta_pdf_base64`/`etiqueta_buscada_em` (etiqueta já cropada/rotacionada pelo
`mlBuscarEtiquetaPdf`, cacheada na 1ª busca), `criado_em_ml`. RLS deny-all (nenhuma
policy) — só RPC `SECURITY DEFINER`/`service_role`: `fn_fornecedor_pedido_ml_upsert`
(idempotente, `on conflict (fornecedor_id, marketplace_numero)`), `fn_fornecedor_pedido_ml_etiqueta_set`,
`fn_fornecedor_pedido_ml_listar`, `fn_fornecedor_pedido_ml_etiqueta_get` (essa última
devolve também `comprador_nome/valor_total/itens/criado_em_ml` — tudo que a rota de
etiqueta precisa pra desenhar a tabela de produto, não só o PDF cru).

Ingestão em `lib/fornecedorMercadoLivrePedidoIngest.ts`, reaproveitando ao máximo o cliente
ML genérico já existente (`mercadoLivreApiClient.ts`): `mlBuscarOrderDetalheBruto`,
`mlBuscarShipmentDetalheBruto`, `mlBuscarEtiquetaPdf` (mesmo pipeline que o seller já usa —
"etiqueta tem que vir igual vem do seller", pedido explícito do Sr Stark) e a nova
`mlBuscarIdsPedidosRecentesPorSeller` (`/orders/search`, só pra listar ids recentes — o
detalhe de cada um busca depois, 1 a 1, via `mlBuscarOrderDetalheBruto`). Dois gatilhos de
sincronização, ambos chamando a mesma função de ingestão:
1. **Webhook** `app/api/webhooks/mercadolivre-fornecedor/route.ts` — reaproveita a MESMA
   notificação `orders_v2` que já estava registrada no DevCenter só pra disparar sync de
   estoque (nenhuma reconfiguração do lado do ML); agora também extrai o `resource` (igual
   o webhook do seller) e ingere o pedido específico.
2. **Pull manual** (botão "Atualizar" em `/fornecedor/meus-pedidos-ml`) — varre os últimos
   30 dias via `/orders/search`, cobre o que o webhook perder.

A etiqueta NUNCA fica pré-desenhada com a tabela de produto — `etiqueta_pdf_base64` guarda
só o PDF cru (cropado/rotacionado pelo ML), e `desenharInfoPedidoNaEtiqueta` desenha a
tabela por cima na hora de cada impressão (`app/api/fornecedor/meus-pedidos-ml/[id]/etiqueta/route.ts`),
mesmo padrão já usado no CD (`pacotes-multi-fornecedor/etiqueta/route.ts`).

Nav do fornecedor ganhou "Meus Pedidos" — achado ao vivo testando: a barra desktop do
`FornecedorNav` foi desenhada pra caber exatamente 6 itens sem "Mais" (comentário antigo no
código dizia isso); adicionar o 7º item direto quebrou o layout (texto cortado, sobrepondo
o botão Sair). Corrigido movendo só o item novo pra dentro de um dropdown "Mais" no
desktop também (mesmo padrão de interação — `useRef` + outside-click + Escape — que o
`AdminNav` já usa), restaurando os 6 itens diretos na barra.

**Pré-requisito no ML confirmado e resolvido (2026-12-02)**: o app "DropCore Fornecedor" no
DevCenter precisava de leitura de pedido/envio liberada (até então só tinha leitura de
anúncio/estoque) — faltava, causava 403 `PA_UNAUTHORIZED_RESULT_FROM_POLICIES`. Corrigido
no próprio DevCenter (permissão "Venda e envios de um produto" → Leitura) + fornecedor
desconectou/reconectou a integração ML (token antigo não ganha escopo novo retroativamente).
Validado com os 340 pedidos reais do Djulios sincronizando certo depois da correção.

Achado no caminho: `mlGet` (`mercadoLivreApiClient.ts`) engolia qualquer erro HTTP
(403/404/5xx) e devolvia `null`, indistinguível de "0 resultados" — por isso a 1ª tentativa
de sync (antes do fornecedor reconectar) mostrava "0 pedidos" sem nenhum erro visível em vez
do 403 real. Corrigido com uma função nova `mlGetOuFalha` (lança com status+body reais),
usada só por `mlBuscarIdsPedidosRecentesPorSeller` — `mlGet` em si não foi alterado
(usado em ~15+ outros lugares, mudar o comportamento dele poderia regredir algo).

**Paridade completa com a tela normal de Pedidos (2026-12-02/03)**, a pedido do Sr Stark
("toda pagina do pedidos ir para meus pedidos, ficar igual"):
- Colunas novas: `status_envio_ml` (status do *shipment*, não do pedido — vocabulário
  próprio do ML, pending/handling/ready_to_ship/shipped/delivered/not_delivered/cancelled),
  `etiqueta_buscada_em`/`etiqueta_erro` (tentativa e motivo de falha, separado de
  `etiqueta_pdf_base64` que só guarda sucesso) e `etiqueta_impressa_em` (quando a etiqueta
  foi efetivamente servida pro fornecedor) — sem esses 3 campos não dava pra distinguir
  Buffer (ML não liberou) de Pra enviar (liberou, não imprimiu) de Para retirar (já
  imprimiu), mesma distinção de 3 estados que a tela normal de Pedidos já tem.
- RPCs novas: `fn_fornecedor_pedido_ml_etiqueta_erro_set`,
  `fn_fornecedor_pedido_ml_etiqueta_marcar_impressa`,
  `fn_fornecedor_pedido_ml_etiqueta_get_lote` (batch, pro print em massa).
- `ingerirPedidoMlDoFornecedor` busca a etiqueta PROATIVAMENTE durante o sync (não espera o
  fornecedor clicar) pra pedido ainda não despachado e não cancelado — sem isso todo pedido
  caía em "Buffer" até alguém clicar manualmente.
- `classificarAba` no front: `status_ml === "cancelled"` sempre vence sobre o status do
  envio (achado real: 18 pedidos do Djulios tinham `status_ml=cancelled` com
  `status_envio_ml=delivered` — cancelado depois de entregue — e ficavam escondidos na aba
  Entregue).
- Badge de status colorido por aba (igual `STATUS_PILL` da tela normal, antes era sempre a
  mesma cor), checkbox de impressão em lote desabilitado fora de Pra enviar/Para retirar,
  caixa explicativa "Aguardando o Mercado Livre liberar a etiqueta" na aba Buffer, tradução
  PT-BR de status cru da API (`LABEL_STATUS_ENVIO`/`LABEL_STATUS_PEDIDO` — nunca mostrar
  jargão tipo `ready_to_ship` cru pro fornecedor), skeleton de carregamento, paginação
  numerada e auto-refresh de 60s (só lê o banco via `fn_fornecedor_pedido_ml_listar`, não
  bate na API do ML, sem custo extra).

## Nota fiscal pendente — causa real do ML escondida atrás de "buffer" (2026-12-04)

Achado ao vivo (Sr Stark, conferindo pedido a pedido na API real do ML): a aba/badge
"Buffer" (fornecedor, seller, Meus Pedidos e fila de despacho do CD) misturava duas causas
bem diferentes por trás de `NOT_PRINTABLE_STATUS` ao buscar a etiqueta — `buffered`
(fila/capacidade de transportadora do próprio ML, só espera) e **`invoice_pending`** (falta
o SELLER emitir a nota fiscal — é AÇÃO, não espera; confirmado num caso real: 8 dias
parado, 810 tentativas do cron, continua `invoice_pending` porque ninguém emitiu a NF).
**CORREÇÃO 2026-12-07 (Sr Stark): quem emite a NF é o SELLER, nunca o fornecedor** — a
venda é na conta ML do seller e o ML exige a NF do CNPJ dele pra liberar a etiqueta; o
fornecedor só embala e posta. A doc e as telas diziam "fornecedor emitir", errado
(exceção: /fornecedor/meus-pedidos-ml, venda da conta ML do PRÓPRIO fornecedor — lá a NF
é dele mesmo e o texto sempre esteve certo). O
comentário em `lib/mercadoLivreApiClient.ts` já documentava que o ML **cancela o pedido**
quando a nota fiscal nunca sai — então deixar isso indistinguível de "só esperar" escondia
risco real de cancelamento.

Correção: toda função que já calculava `em_buffer` (`status='enviado' and canal_venda=
'mercado_livre' and sem etiqueta`) ganhou uma condição irmã `nota_fiscal_pendente` lendo
`pedidos.etiqueta_ml_ultimo_erro ilike '%invoice_pending%'` (coluna já existia, gravada pelo
cron, nunca tinha sido lida por nenhuma tela) — e `em_buffer` passou a **excluir**
explicitamente esse caso, pra não contar em dobro. Nova aba "Nota fiscal pendente" (badge
vermelho, mesma cor de "precisa agir" — erro_saldo/bloqueado) entre Buffer e Erro/Pendências
em 4 lugares:
- `fn_fornecedor_pedidos_lista` (`web/scripts/add-nota-fiscal-pendente-fornecedor-pedidos-
  lista.sql`) — ganhou `p_nota_fiscal` ("somente"/"excluir") e `total_count_nota_fiscal`;
  "Pra enviar" precisou ganhar `notaFiscal: "excluir"` no front também (antes só excluía
  buffer, achado real: sem isso a nota fiscal pendente vazava pra "Pra enviar").
- `fn_seller_pedidos_lista` (mesmo padrão, `add-nota-fiscal-pendente-seller-pedidos-
  lista.sql`) — aqui a aba fica entre Buffer e Pendências (seller não tem aba "Erro"
  separada).
- `fn_fornecedor_pedido_ml_listar` (Meus Pedidos) ganhou a mesma coluna derivada —
  `classificarAba` no front passou a checar isso antes de cair em "buffer".
- `fn_cd_despacho_lista` (fila de despacho do CD) — mesma lógica, aplicada na classificação
  por PACOTE (`bool_or` sobre as pernas) em vez de por pedido; achado ao testar ao vivo que
  o Djulios (`opera_no_cd=true`) tinha os mesmos pedidos reais aparecendo também aqui.

**Retry dedicado pra "Meus Pedidos"** (`web/lib/etiquetaMlRetryFornecedor.ts` +
`fn_fornecedor_pedido_ml_retry_candidatos`, `add-fornecedor-pedidos-ml-etiqueta-retry.sql`):
achado ao vivo que pedido travado em `fornecedor_pedidos_ml` só era rechecado quando o
fornecedor abria a tela e clicava "Atualizar" — sem cron nenhum por trás, diferente do
fluxo de `pedidos` que já tem `lib/etiquetaMlRetry.ts` rodando a cada 15min via pg_cron.
Nova coluna `fornecedor_pedidos_ml.etiqueta_tentativas`, mesmo teto de 1920 (~20 dias) do
retry de `pedidos` — mesmo buffer do Mercado Envios por trás dos dois, não tem motivo pra
ser diferente. Diferente do fluxo de seller, aqui **não tem lembrete recorrente de 6h** —
feature "Meus Pedidos" não tem essa infra e é baixo volume (fase de ajuda, sem cobrança) —
só 1 notificação pro admin quando o teto bate. Cron único (`/api/cron/etiqueta-ml-retry`)
roda os dois retries em paralelo agora.

**Notificação "esgotou" só pro admin, nunca pro seller/fornecedor** (pedido explícito do Sr
Stark: muito seller já pergunta demais sobre o alerta de API existente, não aumentar isso).
`lib/notifyAdminsEtiquetaMlEsgotada.ts` (tipo `etiqueta_ml_esgotada`) dispara quando a
tentativa que bate o teto de 1920 acontece — antes disso o pedido só **sumia calado** da
lista do cron de `pedidos` sem nenhum aviso diferente do lembrete rotineiro, ninguém sabia
que o sistema tinha desistido de vez. Achado no caminho: o tipo `etiqueta_ml_falha` (já
existia, já disparava) **nunca aparecia no sino do admin** — faltava no allowlist de
`lib/notificationContextFilter.ts` (`NOTIFICATION_TIPOS_POR_CONTEXTO.admin`); corrigido
junto com o `etiqueta_ml_esgotada` novo.

## Alertas via WhatsApp (API oficial da Meta) — canal genérico novo (2026-12-04)

Decisão do Sr Stark: hoje só existem 2 canais de notificação (sino in-app + espelho por
e-mail em `lib/notifyEmail.ts`, não universal — só parte dos ~28 `lib/notify*.ts` chama
ele). WhatsApp nasce como **3º canal genérico pro sistema inteiro**, infra primeiro,
auditoria de "quem recebe o quê" feita depois, notificador por notificador, em conjunto com
o Sr Stark (não decidido de uma vez nesta sessão). Plano completo:
`.claude/plans/adaptive-jumping-cascade.md` (fora do repo).

**API oficial da Meta (Graph API), não BSP** (Twilio etc.) — mensagem iniciada pela empresa
fora da janela de 24h de resposta do cliente exige **template pré-aprovado** (categoria
"Utility"), nunca texto livre proativo.

**Critério de destinatário = igual e-mail, sem opt-in separado** (pedido explícito do Sr
Stark, 2026-12-04: "igual funciona hoje o e-mail, porém via WhatsApp" — telefone cadastrado
é a própria autorização, não existe 2º passo de consentimento nem checkbox "quero receber").
Isso vale pras 3 classes de destinatário:
- **Fornecedor** — `fornecedores.telefone` (já existia no cadastro, nada novo construído).
- **Seller** — `sellers.telefone` (já existia no cadastro, nada novo construído).
- **Admin/colaborador DropCore** — `org_members.telefone` (coluna nova,
  `add-whatsapp-opt-in-org-members-admin.sql` — nome do script ficou de uma versão anterior
  com opt-in, mas o campo que sobrou é só `telefone`), 1 linha por colaborador com
  `role_base in (owner, admin)` e sem `fornecedor_id`/`seller_id` — mesmo recorte que
  `notifyAdminsEtiquetaMlEsgotada.ts` já usa pra achar quem notificar no sino. Diferente de
  `sellers`/`fornecedores`, `org_members` nunca teve coluna de perfil pessoal antes (achado
  ao explorar `app/org/meus-dados/page.tsx` — só editava nome de exibição/senha via
  Supabase Auth, nada gravado em `org_members`); por isso só essa classe ganhou UI nova —
  seção "Alerta por WhatsApp" na própria página, telefone **obrigatório** (sem opção de
  desativar, é alerta operacional interno, não marketing), via
  `app/api/org/meus-dados/route.ts` (GET/PATCH) chamando `fn_org_member_telefone_set`.

As colunas/funções com "opt_in" no nome (`add-whatsapp-opt-in-sellers-fornecedores.sql`,
`add-whatsapp-opt-in-org-members-admin.sql`) foram os scripts originais (opt-in explícito
por classe) — **corrigido na sessão seguinte**
(`simplifica-whatsapp-sem-opt-in-separado.sql`): removeu `whatsapp_opt_in`/
`whatsapp_opt_in_em` das 3 tabelas e recriou `fn_whatsapp_destinatario_por_user_id` pra
devolver só `telefone`. Seguro fazer isso porque nada em produção ainda dependia dessas
colunas (código novo, nunca deployado) — não repetir esse vaivém depois que o deploy
acontecer, nessa hora vira migração destrutiva de verdade (regra inegociável 10).

- `fn_whatsapp_destinatario_por_user_id(p_user_id) returns table(telefone text)` — resolve
  telefone a partir do `user_id`, via `org_members` (mesmo padrão de
  `notifyFornecedorPedidoParaPostar.ts`, só invertido), testado ao vivo com fornecedor real
  (Djulios) e devolvendo o telefone certo. `SECURITY DEFINER`, só `service_role`.
  **Corrigida em 2026-12-08** (`fix-fn-whatsapp-destinatario-seller-fallback.sql`): a
  versão original só olhava `org_members`, mas seller é vinculado por `sellers.user_id`
  direto (0 dos 15 sellers tinham `org_members.seller_id`) — TODO WhatsApp pra seller era
  pulado em silêncio. Agora resolve em ordem de prioridade explícita (fornecedor via
  org_members → seller via org_members → **seller via `sellers.user_id`** → admin/owner
  sem vínculo via `org_members.telefone`), ignorando telefone nulo/vazio pra cair no
  próximo candidato (UNION ALL + LIMIT sem ORDER BY não garantia ordem). Índices:
  `idx_sellers_user_id`, `idx_org_members_user_id`.
- Tabela nova `whatsapp_mensagens` (`create-whatsapp-mensagens.sql`) — log de envio +
  correlação com status de entrega que chega depois via webhook (`wamid` da Meta). RLS
  ligada, sem policy de leitura ampla ainda (só as 2 RPCs abaixo acessam): `fn_whatsapp_
  mensagem_registrar` (insere) e `fn_whatsapp_mensagem_atualizar_status` (usado pelo
  webhook, por `wa_message_id`).
- `lib/whatsappCloudApiClient.ts` — cliente fino da Graph API (`v21.0` fixado, nunca
  "latest"), só manda mensagem de template. `whatsappCloudApiConfigured` no padrão de
  `resendConfigured`.
- `lib/notifyUserWhatsApp.ts` — espelho de `notifyEmail.ts`, mesmo critério (telefone
  presente = manda), mas por template (`templateName`/`bodyParams` em vez de
  `titulo`/`mensagem` livres, pois proativo exige template aprovado); falha nunca derruba o
  fluxo principal, só loga. **Desde 2026-12-08 retorna `{ enviado: boolean }`**: quem
  controla cadência (ex. `fn_mensalidade_wa_marcar` em `notifyMensalidadeWhatsApp.ts`) só
  marca "avisado" quando `enviado === true` — pulado em silêncio (sem telefone) ou falha
  na Meta não contam como aviso (bug: 4 vencidas + 5 vencendo foram marcadas como
  cobradas em 07-08/12 sem nenhuma mensagem existir; marcações resetadas no banco).
- `app/api/webhooks/whatsapp/route.ts` — GET faz o handshake (`hub.verify_token`); POST
  valida `x-hub-signature-256` em `lib/whatsappWebhookSignature.ts`. **Diferente do Mercado
  Pago** (que assina um manifest textual construído a partir de id/ts — ver
  `lib/mercadoPagoWebhookSignature.ts`): a Meta assina o **corpo bruto inteiro** do POST via
  HMAC-SHA256 — não reaproveitar a lógica de manifest do MP, só o padrão "ler texto antes de
  parsear + comparação em tempo constante".
- Envs novas: `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`,
  `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` (`.env.example`).

**1º caso real ligado: mensalidade (2026-12-07).** O número usado é o OFICIAL do DropCore
(+55 62 9173-9631, phone_number_id 1203831466153378) — descoberta da sessão: ele já estava
na Cloud API em modo coexistência (app do celular + API ao mesmo tempo, conexão feita pelo
Atendro, parceiro com controle total na "Conta de mensagens" DropCore id 4356713827923490
do portfólio Creative Backstage). Nosso app foi adicionado via `POST /{id}/subscribed_apps`
(não remove o do Atendro) e o System User ganhou acesso total à conta — ver pegadinhas na
memória do projeto. Billing: cartão do Sr Stark direto na Meta (~R$0,04/alerta Utility).

Disparos de mensalidade (`lib/notifyMensalidadeWhatsApp.ts`, chamado SÓ pelo cron diário
`/api/cron/mensalidades-mes`, reagendado pra `0 11 * * *` UTC = 8h BRT em
`muda-cron-mensalidades-8h-brt.sql` — nunca pelo cron horário de inadimplência, pra alerta
não sair de madrugada):
- **vencendo** (template `dropcore_mensalidade_lembrete`): CONTAGEM REGRESSIVA nos dias
  7 → 3 → 2 → 1 → 0 antes do vencimento (`DIAS_LEMBRETE_VENCENDO`; pedido 2026-12-07 —
  dias 6-4 em silêncio de propósito, pressão diária só na reta final): "daqui a 7 dias"
  ... "amanhã" → "vence HOJE", embutida na variável da data (sem template novo).
  `wa_vencendo_enviado_em` virou "último envio" (trava 1x/dia), não mais envio único.
  A linha "Assinatura" detalha fornecedor extra do CD quando houver
  (`assinaturaDetalhada`: "R$ 197,90 (plano) + 1 fornecedor extra do CD (R$ 49,90)",
  recalculado com `qtdFornecedorCdExtraCobravel`; se não bater com o total cobrado,
  mostra só o total) — vale também pro template de vencida. Quem tem valor 0
  (fornecedor grátis, seller isento) nem gera linha de mensalidade
  (guard em `gerarMensalidadesCicloOrg.ts`), então nunca recebe nada.
- **vencida** (`dropcore_mensalidade_vencida`): toda inadimplente em aberto, cadência
  escalonada D0 → +3d → +7d → 1x/semana (controles `wa_vencida_envios` +
  `wa_vencida_ultimo_em`; decisão explícita: nunca diário infinito, pra não derrubar a
  qualidade do número oficial). 1º aviso independe de quando o cron horário marcou.
- **resumo pro admin** (`dropcore_inadimplentes_resumo`): 1 mensagem/dia por admin com TODOS
  os inadimplentes da org (lista + total — decisão explícita: nunca 1 alerta por seller).
  Trava diária via `fn_whatsapp_ultimo_envio` (RPC de leitura em `whatsapp_mensagens`,
  tabela pós-regra-9). Marcação de envio via `fn_mensalidade_wa_marcar`
  (`add-whatsapp-mensalidade-controles.sql`).
Templates com nome personalizado ({{1}}=primeiro nome), espelhando o formato de cobrança
que a operação já usava via app terceiro — MENOS a chave PIX estática (deliberado: o CTA
aponta pro painel, onde o PIX dinâmico do MP confirma e desbloqueia sozinho; chave solta
quebraria a conciliação automática).

**Alerta de nota fiscal pendente pro seller** (2026-12-07, template
`dropcore_nota_fiscal_pendente`, `lib/notifySellerNotaFiscalPendente.ts`, cron próprio
`/api/cron/nota-fiscal-pendente` às 9h BRT = 12:00 UTC em
`add-cron-nota-fiscal-pendente-9h-brt.sql`): seller com pedido ML `invoice_pending`
(mesma condição da aba "Nota fiscal pendente") recebe SINO + WHATSAPP, SEM e-mail
(decisão explícita) — 1 mensagem por seller agrupando todos os pedidos (cap 8 + "e mais
N"), deadline 12:30 BRT citado no texto, trava 1x/dia via `fn_whatsapp_ultimo_envio`
(tipo `nota_fiscal_pendente_seller`). Quem emite a NF é o SELLER (ver correção acima).

**Resumo de pedidos travados pros admins** (2026-12-07,
`lib/notifyAdminsPedidosTravadosResumo.ts`, roda dentro do MESMO cron 9h BRT de NF
pendente): pedidos ML sem etiqueta há 24h+ (idade = criado_em; não existe timestamp da
1ª falha), agrupados por causa — NF do seller (invoice_pending) vs falha técnica — com
nome do seller + nºs (cap 4 + "e mais N") e "mais antigo: há X dias". 1 mensagem única
por admin/dia (trava fn_whatsapp_ultimo_envio, tipo pedidos_travados_resumo), via
template genérico `dropcore_alerta` (texto na variável, linha única). Silêncio = nada
travado. Resposta direta ao caso dos 8 dias/13.852 sinos.

**Reforma do "pedido para postar" + lembrete de NF na venda** (2026-12-07):
`notifyFornecedorPedidoParaPostar` caso feliz agora é detalhado (produto, qtd via
pedido_itens, nº ML no título, seller, valor_fornecedor "(sua parte)") com DUAS variantes
— fornecedor normal ("imprima e despache") × `opera_no_cd` ("CD despacha, garanta
estoque") — e dispara junto `notifySellerEmitirNfVenda` (NOVO, sino tipo `emitir_nf_venda`
+ e-mail, só canal ML): seller lembrado NA HORA da venda de emitir a NF que libera a
etiqueta; 2ª camada é o alerta das 9h. Enriquecimento dentro do notificador (10 call
sites). Deep-links em tudo: seller/fornecedor `?destaque=<pedido_id>` (mecanismo que já
existia nas telas), admin `?busca=<marketplace_numero>` (tela já lia da URL) — e-mail de
etiqueta do admin agora mostra o nº ML em vez do uuid. Sem WhatsApp no pedido-pra-postar
(decisão: pulado por enquanto). Alerta de etiqueta (admin+seller) virou 1x por pedido com
e-mail junto ("email e sino por enquanto") — re-lembrete de 6h removido de
etiquetaMlRetry.ts (era 13.852+3.496 sinos/30d); cobrança recorrente = resumo diário
WhatsApp dos admins.

**Recalibragem dos alertas de sync ML** (2026-12-07, pedido Sr Stark "fica alarmando o
seller à toa"): rate limit → seller NÃO recebe mais NADA (antes: sino+e-mail a cada 2h,
307 avisos/30d, gerava "que erro é esse no sistema de vocês"); quebra REAL da conexão
dele → máx 1x/DIA (`JANELA_DEDUP_SELLER_HORAS=24` em mlSyncAlertaAdmin.ts), texto novo
"não é erro do DropCore, reconecte em 2 cliques" + CTA pra
/seller/integracoes-marketplace. Admins ganham WhatsApp NA HORA via `dropcore_alerta` nos
2 incidentes: conexão ML de seller quebrada (tipo `ml_sync_incidente`, dentro de
notifySellerMlSyncFalhaRecorrente, que agora exige org_id+seller_nome) e push sistêmico
do fornecedor falhando (tipo `ml_push_forn_incidente`, trava 1x/dia própria em
notifyAdminsFornecedorMlPushFalha). Rate limit nunca gera WhatsApp.

**Lembrete de contestações pendentes pros admins** (2026-12-07,
`lib/notifyAdminsContestacoesPendentesWhatsApp.ts`, mesmo cron 9h BRT): devoluções com
ledger EM_DEVOLUCAO + fornecedor_contestou_em, 1 mensagem agrupada/dia por admin via
`dropcore_alerta` (cap 5 + "e mais N"; nº pedido, fornecedor, dias parado, valor), até
decidir. 3º canal do lembrete que já existia em e-mail/sino — e TODOS os canais agora
apontam pro deep-link `/admin/pedidos?status=em_devolucao&contestadas=1` (correção do bug
de 22 dias: filtro de contestadas era client-side da página carregada; virou filtro no
servidor + contagem `abas.contestadas` na API /api/org/pedidos).

**Relatório de repasse pago** (2026-12-07, template `dropcore_repasse_pago` com 14
variáveis, `lib/notifyFornecedorRepassePago.ts`, gancho em
`repasse-fornecedor/[id]/marcar-pago`): quando o admin marca repasse como pago, o
fornecedor recebe WhatsApp-relatório NA HORA (sino mantido): pedidos+ticket médio, vendas
brutas, 📈 variação vs ciclo anterior (compara VENDA com VENDA, nunca valor pago — senão
semana de devolução mentiria), fulfillment CD, devoluções descontadas (janela ±24h do
criado_em do repasse), valor pago, banco+final da conta, débitos pendentes, ⚖️ disputas
em análise (ledger EM_DEVOLUCAO + fornecedor_contestou_em) e vendas já acumuladas pro
próximo ciclo. GUARDA: se bruto − fulfillment − devoluções ≠ valor_total (±R$0,05), cai
pro fallback resumido via `dropcore_alerta` — nunca mostrar conta que não fecha. Só
valores do fornecedor (regra 2 intacta).

**Rotina diária de código de devolução** (2026-12-07, template
`dropcore_devolucao_liberacao_dia` — texto "Opção A" aprovado pelo Sr Stark; a 1ª versão
em fila `dropcore_devolucao_rotina_diaria` foi descartada por ele ("ficou uma bota"),
`lib/notifySellerCodigoDevolucaoDiario.ts`, cron
`/api/cron/codigo-devolucao-diario` às 7:30 BRT = 10:30 UTC em
`add-cron-codigo-devolucao-730-brt.sql`): TODO seller ativo recebe todo dia, SÓ WhatsApp
(sem sino/e-mail), pedindo a "liberação de hoje" (= "Código de autorização para hoje" da
Central de Vendedores ML → Vendas, necessário pro CD receber devolução do dia; não dá pra
saber de quem chega, pede pra todos). O seller RESPONDE a mensagem com o código — cai no
WhatsApp da equipe via coexistência, resposta grátis. **LIÇÃO Meta**: template com
"código"/"autorização" no texto fixo = REJECTED INCORRECT_CATEGORY (filtro anti-phishing
de Autenticação; 2 rejeições: `dropcore_codigo_devolucao`,
`dropcore_devolucao_liberacao_diaria`) — "liberação de hoje" passou.

**Ainda pendente**: aprovação dos 4 templates na Meta (submetidos 2026-12-07), auditoria
dos demais ~28 `lib/notify*.ts` (decidir quem recebe o quê), OTP de login por WhatsApp
(categoria Autenticação — escopo confirmado pelo Sr Stark, template pré-pronto da Meta,
~R$0,15/envio), e Fase B (Business Verification com CNPJ pra expandir limites).

## Pendências conhecidas

- **SLA de despacho do Mercado Livre nunca funcionou** (achado 2026-12-04, investigando o
  caso da nota fiscal pendente): `calcularPrazoDespachoPedido` (`lib/pedidoSlaDespacho.ts`)
  chama `mlBuscarPrevisaoLiberacaoEtiqueta`, que lê `estimated_handling_limit.date` da
  resposta de `/shipments/{id}/lead_time` — mas esse campo **não existe** na resposta real
  da API do ML hoje (confirmado ao vivo, inclusive pra pedido 100% normal já com etiqueta: a
  chamada responde 200 só que sem esse campo, devolve só `null`). Resultado: `pedidos.
  sla_prazo_despacho` está vazio em **100% dos pedidos de ML no banco**, não só nos
  travados — o pedido nunca aparece em nenhum alerta de atraso pro canal ML. Catch
  silencioso (só `console.error`) escondeu isso desde que a função foi escrita. Não corrigido
  ainda — precisa achar o campo/endpoint certo que o ML usa hoje pra prazo de handling (a
  resposta real tem `estimated_delivery_time.handling` em horas, não uma data pronta).
- Leaked password protection (HaveIBeenPwned): **ativado** em 2026-07-09 no Supabase Auth (Sign In / Providers → Email → "Prevent use of leaked passwords").

## Créditos do seller — aceite retroativo + alertas de expiração (2026-12-08)

- **Contexto/auditoria:** 10 recargas lançadas manualmente pelo admin (Vinz Collection 6,
  Coimbra Company 4) nasceram sem `credito_aceite_em`/`credito_termos_versao` em
  `seller_depositos_pix` — o seller nunca aceitou formalmente as regras (validade 6 meses,
  sem reembolso). Caso vivo: Vinz com R$ 4.027,75 restantes expirando 12/05/2027. Achado
  na mesma auditoria: Majer aceitou a **v2** (12 meses) em 21/07 e o script
  `reduzir-validade-credito-6-meses.sql` (14/08) encurtou retroativamente pra 6 — decisão
  do Sr Stark em 2026-12-08: **manter 6 meses** e compensar avisando bem (e-mail+WhatsApp).
- **RPCs novas** (`add-fn-seller-creditos-aceite-retroativo.sql`, padrão regra 9 — só
  `service_role`, rota valida o dono):
  - `fn_seller_creditos_aceite_pendente(p_seller_id)` → depósitos `aprovado` com
    `credito_aceite_em is null` + validade/restante do lote (left join
    `seller_credit_lots`). Índice novo pro join: `idx_seller_credit_lots_deposito`.
  - `fn_seller_creditos_aceite_registrar(p_seller_id, p_versao)` → carimba
    `credito_termos_versao`/`credito_aceite_em = now()` em TODAS as pendentes, retorna
    quantas atualizou.
- **Rota** `app/api/seller/creditos/aceite/route.ts` (GET pendências / POST aceite) +
  modal bloqueante `components/seller/SellerCreditosAceiteModal.tsx` montado no
  `seller/dashboard` — lista as recargas (data, valor, validade), checkbox igual ao da
  recarga normal, sem fechar sem aceitar. Cobre também futuros depósitos force.
- **Alertas de expiração** (`lib/sellerCreditLots.ts`): 30d e 7d agora saem em 3 canais —
  sino (como antes) + e-mail (`notifyUserEmail`) + WhatsApp (template genérico
  `dropcore_alerta`, texto na variável, tipos `credito_expira_30d`/`credito_expira_7d`).
  No dia da expiração: sino + e-mail (sem WhatsApp de propósito — não há mais ação).
  Textos aprovados pelo Sr Stark em 2026-12-08.
- **Termos de uso** (`components/legal/content.tsx`): cláusula "Créditos DropCore" nova na
  seção 5 (uso exclusivo, sem saque/reembolso, validade 6 meses, expiração reverte ao
  DropCore, avisos 30/7d) — antes os termos institucionais não mencionavam expiração.
  `updatedAt` → 08/12/2026.

## Observabilidade dos avisos — email_logs, alerta de falha e placar diário (2026-12-08)

- **`email_logs`** (`add-email-logs-e-saude-envios.sql`): e-mail era o único canal sem
  rastro no banco (Resend fire-and-forget). Colunas: user_id, tipo (slug do alerta),
  assunto, destinatario, status (`enviado`/`falhou` + CHECK), erro, criado_em. RLS ligada
  SEM policy (só service_role via RPC). Índices: criado_em desc, (status, criado_em).
  `lib/notifyEmail.ts` ganhou param opcional `tipo` e registra todo envio via
  `fn_email_log_registrar`.
- **RPCs** (todas SECURITY DEFINER, só service_role): `fn_email_log_registrar(...)`
  (insert), `fn_envios_falhas_janela(p_desde)` (falhas agrupadas WhatsApp+e-mail —
  exclui tipo `envio_falhas_alerta` pra não retroalimentar o próprio alerta),
  `fn_envios_saude_resumo(p_desde, p_ate)` (contadores do placar). Índices novos em
  `whatsapp_mensagens`: criado_em desc e (status, criado_em) — só existia o composto
  (user_id, tipo, criado_em).
- **Alerta horário de falha de envio**: `lib/notifyAdminsSaudeEnvios.ts`
  (`whatsappAlertaEnvioFalhasAdmins`) + rota `app/api/cron/alertas-envio-falhas` +
  pg_cron `dropcore-alertas-envio-falhas` aos :10 de cada hora (agendado APÓS o deploy
  da rota — está no fim do script SQL). Agrupado (máx 3 grupos no texto), trava 55min
  por admin, template `dropcore_alerta`. Adicionado em CRONS_ESPERADOS do healthcheck.
- **Placar diário de saúde** (`whatsappSaudeDiariaAdmins`): 1 mensagem fixa por dia no
  cron das 8h (`mensalidades-mes`, fora do loop de orgs), janela "ontem" em BRT, trava
  1x/dia. SEMPRE sai (até zerado) — é o canário: placar não chegou = canal de aviso caiu.
  Não entrou no template `dropcore_inadimplentes_resumo` porque template da Meta é fixo
  (3 vars, sem linha extra); sai como mensagem própria via `dropcore_alerta` (~R$1,20/mês).
- Tipos novos em `whatsapp_mensagens.tipo`: `envio_falhas_alerta`, `saude_diaria`; em
  `email_logs.tipo`: `credito_expira_30d`/`_7d`/`credito_expirado`, `generico` (default).

## Correção: devolução pré-repasse estornava o seller EM DOBRO (2026-12-14)

Auditoria pedida pelo Sr Stark ("suspeito que estamos devolvendo o saldo errado")
confirmou: os 3 caminhos de liberação de devolução (`fn_devolucao_fornecedor_confirmar`,
`fn_devolucao_liberar_automatico` e o PATCH manual `/api/org/financial/ledger/[id]`)
marcam a linha original BLOQUEIO/VENDA como `DEVOLVIDO` **e** inserem linha tipo
`DEVOLUCAO` (+valor_total). Como `fn_seller_saldo_from_ledger` não subtraía linha
`DEVOLVIDO` de nada, virar `DEVOLVIDO` já devolvia o valor sozinho e a linha `DEVOLUCAO`
somava de novo → seller recebia 2x. O padrão da linha extra veio do pós-repasse (onde a
fonte fica `PAGO` e continua subtraindo — lá o crédito é o único estorno, correto).

- **Impacto medido**: 68 devoluções (11/11→14/12), R$ 2.615,80 a mais — Coimbra
  R$ 1.689,05, Felipão R$ 657,25, Vinz R$ 269,50. Nenhum tinha sacado o excedente.
- **Fix** (`fix-saldo-devolucao-estorno-dobro.sql`, aplicado em produção 2026-12-14):
  `fn_seller_saldo_from_ledger` passa a contar `DEVOLVIDO` como saída (balde junto com
  `PAGO`) — cada par "fonte DEVOLVIDO (−V) + linha DEVOLUCAO (+V)" vira estorno único.
  Retroativo: os 68 casos se corrigiram sozinhos (conferido 68↔68, cada fonte com
  exatamente 1 par). Script também re-sincroniza `sellers.saldo_atual/saldo_bloqueado/
  saldo_bloqueado_devolucao` (a trigger `fn_sync_seller_saldo_from_ledger` só dispara em
  escrita no ledger). Nenhum escritor mudou; zero deploy de código.
- **Regra daqui pra frente**: linha BLOQUEIO/VENDA que virar `DEVOLVIDO` TEM que ter a
  linha `DEVOLUCAO` par (todos os caminhos atuais criam) — status `DEVOLVIDO` sem par
  agora significa seller perdendo o estorno.
- **Auditado e OK (não mudou)**: `fn_org_dashboard_pro_30d`/`orgDashboardProLegacy.ts`
  (semântica própria), `fn_org_repasse_futuros_preview`, extrato `/api/seller/me`,
  fluxo de troca (`fn_troca_pendente_fornecedor_confirmar`: fonte `PAGO` + débito do
  fornecedor + pedido de reposição cobrado = consistente), pós-repasse DJULIOS (36/36
  devoluções reais com débito; 2 "sem débito" eram reversões propositais do Athos 07/12
  com estorno R$ 0), 67 liberações automáticas todas com entrega física confirmada
  pelo ML.
- **Pendências separadas**: 2 devoluções Vinz detectadas 10/11 com ledger `PAGO` nunca
  processadas no pós-repasse (claims ML 5605671551/5608503169) — conferir desfecho no ML;
  se devolvidas de verdade, Vinz tem R$ 77 a receber e DJULIOS R$ 70 a debitar.

## Robô auditor financeiro diário (2026-12-14)

Nascido da auditoria do estorno em dobro (seção acima): o bug rodou 33 dias porque nada
vigiava o financeiro. O robô recalcula invariantes 1x/dia (07:30 BRT) de forma
INDEPENDENTE do código auditado e alerta admins (sino + WhatsApp `dropcore_alerta`,
agrupado) se alguma conta não fechar. Só leitura + aviso — nunca corrige sozinho.

- **RPC** `fn_auditoria_financeira_diaria(p_org_id)` (`add-auditoria-financeira-diaria.sql`,
  `service_role` only) — 6 verificações, cada uma limitada a 10 amostras no retorno:
  1. `saldo_divergente` — `sellers.saldo_atual` ≠ recálculo direto do ledger;
  2. `devolvida_sem_par` — BLOQUEIO/VENDA `DEVOLVIDO` sem linha `DEVOLUCAO` par (pós-fix,
     par ausente = seller perde estorno);
  3. `estorno_orfao` — linha `DEVOLUCAO` com fonte inexistente ou fora de PAGO/DEVOLVIDO;
  4. `devolucao_paga_sem_lancamento` — detecção com ledger PAGO sem débito/troca (só
     `criado_em >= 2026-12-15`; anteriores decididas na mão);
  5. `debito_esquecido` — débito pendente com ciclo vencido há 14+ dias;
  6. `saldo_negativo_mascarado` — disponível bruto < 0 (o GREATEST da função oficial
     esconde).
  A fórmula do saldo é duplicada DE PROPÓSITO (reconciliação independente) — mudou
  `fn_seller_saldo_from_ledger`, muda aqui no mesmo commit.
- **Cron** `dropcore-auditoria-financeira` (pg_cron `30 10 * * *` UTC) →
  `/api/cron/auditoria-financeira` → `web/lib/auditoriaFinanceiraDiaria.ts` (itera orgs).
  Vigiado pelo cron-healthcheck (`CRONS_ESPERADOS` em `cronHealthCheck.ts`).
- **Alertas**: sino tipo `auditoria_financeira_alerta` (contexto admin em
  `notificationContextFilter.ts`; dedup 24h; some quando o problema é resolvido — padrão
  `cron_saude`) + WhatsApp `dropcore_alerta` com trava 1x/dia por admin. Tudo limpo =
  silêncio (canário de canal é o placar diário de saúde, não este robô).

## Relatórios de venda/devolução pros sellers — diário + semanal (2026-12-14)

Formato aprovado pelo Sr Stark em prévia visual. Decisões dele: diário SÓ em dia com
movimento (silêncio em dia zerado); canais do diário = e-mail rico + sino + WhatsApp de
1 linha; semanal = e-mail rico completo pro seller + consolidado da operação pros admins
(sempre sai, mesmo zerado). Critério de "venda" = o mesmo do dashboard (status fora de
cancelado/erro_saldo/pendente_estoque/bloqueado, e_teste=false). Janelas em BRT
resolvidas no TS (janelaOntemBrt/janelasSemanaPassadaBrt em relatorioSellersShared.ts).

- **RPCs** (`add-relatorios-sellers-rpcs.sql`, service_role only, jsonb pronto — regra 4):
  `fn_seller_relatorio_diario(org, seller, inicio, fim)`;
  `fn_seller_relatorio_semanal(org, seller, inicio, fim, prev_inicio, prev_fim)`;
  `fn_org_relatorio_semanal_admin(org, inicio, fim, prev_inicio, prev_fim)`.
  Devoluções: novas = em_devolucao_desde na janela; concluídas = linha DEVOLUCAO
  (valor>0) criada na janela; mantidas = referencia ILIKE '%venda mantida%' atualizada na
  janela. NF pendente = mesmo critério de notifySellerNotaFiscalPendente
  (invoice_pending). Créditos a expirar = seller_credit_lots ativo/valor_restante>0/
  expira_em ≤ 30d.
- **Crons** `dropcore-relatorio-diario-sellers` (10:40 UTC diário) e
  `dropcore-relatorio-semanal-sellers` (10:40 UTC segunda) → rotas
  `/api/cron/relatorio-{diario,semanal}-sellers` → `relatorioSellersDiario.ts` /
  `relatorioSellersSemanal.ts`. Ambos em CRONS_ESPERADOS do cron-healthcheck.
- **Sino**: tipo `relatorio_diario_seller` (contexto seller). Trava 1x/dia pros 3 canais
  via dedup na notifications (retry manual não duplica).
- **Insight do semanal (💡)**: regra fixa, sem IA — ≥2 devoluções do mesmo produto na
  semana → sugerir conferir tabela de medidas; senão taxa de devolução subiu >2pt → aviso.
- **WhatsApp diário**: template `dropcore_resumo_diario` (UTILITY, 2 variáveis, sem
  quebra de linha) — flag `WHATSAPP_RELATORIO_DIARIO_HABILITADO=false` em
  relatorioSellersDiario.ts até a Meta aprovar (evita falha diária disparando o alerta
  horário de falhas à toa); aprovou → flip + deploy.

## Incidente WhatsApp 14-15/12 + blindagens (2026-12-15)

**Incidente**: cartão MasterCard *5617 recusou cobrança de R$ 7,02 da Meta no domingo
14/12 ~08:00 → conta do WhatsApp Business RESTRITA → TODA entrega `failed` por 2 dias
(mensalidade, código devolução, alertas, repasse). Ninguém soube o motivo porque (a) o
webhook descartava o array `errors` da Meta e (b) o alerta de falhas de envio ia SÓ pelo
próprio WhatsApp caído. Diagnóstico via Business Manager no navegador; Sr Stark pagou o
devedor (R$ 6,21) e o canal voltou na hora (mensagens saem como
`held_for_quality_assessment` por um tempo pós-restrição, mas entregam).

Blindagens aplicadas (commit desta seção):
- `fn_whatsapp_mensagem_atualizar_status` ganhou `p_erro DEFAULT NULL`
  (`add-erro-fn-whatsapp-mensagem-atualizar-status.sql`, DROP+CREATE — default mantém
  compatível a chamada antiga); webhook (`/api/webhooks/whatsapp`) agora grava
  "código — título (detalhe)" do primeiro erro do status (`formatarErroStatus`);
  `delivered` posterior não apaga erro antigo (coalesce).
- `whatsappAlertaEnvioFalhasAdmins` passou a mandar E-MAIL de reserva junto do WhatsApp
  (tipo `envio_falhas_alerta` no email_logs) — aviso de canal quebrado não pode depender
  do canal quebrado.
- `WHATSAPP_RELATORIO_DIARIO_HABILITADO = true` — template `dropcore_resumo_diario`
  APROVADO pela Meta (UTILITY) em 15/12; resumo de 1 linha entra no diário dos sellers.

Descobertas de entregabilidade de e-mail (pendência aberta): Gmail classifica os e-mails
em Promoções (caso real: repasse pago na caixa do DJULIOS). DNS atual: DKIM Resend ok,
DMARC `p=none`, SEM SPF no domínio raiz; remetente `naoresponda@`. Plano combinado:
SPF + DMARC quarantine, trocar remetente pra endereço respondível (PRECISA existir caixa/
redirecionamento antes de trocar!), tirar emoji do assunto financeiro, dica de "adicionar
aos contatos" no onboarding.

## Código de devolução diário — dias úteis e só com devolução a caminho (2026-12-15)

`whatsappCodigoDevolucaoDiario` (cron 7:30 BRT) deixou de pedir a liberação do ML pra
TODOS os sellers todo dia (decisão de 2026-12-07, da época em que não dava pra saber de
quem chegaria devolução). Regras novas (decisão Sr Stark 2026-12-15): não roda
sábado/domingo (CD não recebe; guarda no TS, cron.schedule continua diário) e só pinga
seller com devolução A CAMINHO, enquanto em trânsito — 3 fontes: ledger EM_DEVOLUCAO sem
em_devolucao_entrega_confirmada_ml_em (para sozinho no dia seguinte à chegada), troca
pendente sem entrega confirmada, e pedidos em_devolucao/devolucao_sem_fornecedor
(devolução sem linha de ledger). Testes em notifySellerCodigoDevolucaoDiario.test.ts.

## Retry de etiqueta ML — envio programado não é falha (2026-12-15)

Falso positivo real 11-15/12: 8 pedidos (Noblesse, Felipão ×4, Vinz, Smooth, Coimbra) em
"envio programado" do ML (`NOT_PRINTABLE_STATUS` / "status is pending" — a etiqueta só
nasce na data que o ML define, tela do seller diz "poderá imprimir no dia X") geravam
alerta "etiqueta não chegou" (admin+seller) e marteladas de 15 em 15 min na API
(96 tentativas/dia/pedido → rate limit da Noblesse em 14/12). Era a lição da DJULIOS de
2026-12-08 ("pending + data futura = programado, não incidente") nunca aplicada ao robô.
Agora em `etiquetaMlRetry.ts`: `isEnvioProgramadoMl` (detecta NOT_PRINTABLE_STATUS no
etiqueta_ml_ultimo_erro) suprime o alerta, e `deveAguardarProgramado` aplica backoff de
6h (pula o pedido sem gastar chamada de API; summary ganhou `programados_aguardando`).
Alerta e ritmo de 15 min continuam intactos pra erro de verdade. Testes em
etiquetaMlRetry.test.ts (com o erro real de produção como fixture).

## Vigia de produção do fluxo de pedidos (2026-12-16)

Fecha os 2 últimos furos da pauta "alerta de erro de produção no celular" (incidentes
21/11, 23/11 e 24/11): `web/lib/monitorPedidosProducao.ts`, chamado no cron HORÁRIO
alertas-envio-falhas. (1) `producao_cancelamentos_alerta`: 3+ pedidos
cancelado/erro_saldo atualizados na última hora (normal ≈ 0,65/dia) — detector do caso
21/11 (pedido criado e cancelado em seguida, "zero pedido" nunca pegaria). (2)
`producao_zero_pedidos_alerta`: nenhum pedido novo (e_teste=false) há 20h+ — detector de
ingestão morta (caso 23/11); janela calibrada pro volume atual (~6/dia → seca de 20h tem
~1,8% de chance natural), apertar quando o volume crescer. Alerta admins por sino +
WhatsApp (dropcore_alerta) + e-mail, agrupado, trava de 6h por tipo via
fn_whatsapp_ultimo_envio. Tipos registrados no contexto admin de
notificationContextFilter.ts. Testes em monitorPedidosProducao.test.ts.

## TikTok Shop — Fase 1: conexão do seller (2026-12-16)

Espelho do trilho ML ("tem que funcionar do mesmo jeito do Mercado Livre"), app
"DropCore" do Partner Center (app_key `6m8h8tpfidnk1`, service_id `7719784281572820744`,
redirect `https://www.dropcore.com.br/seller/integracoes-marketplace`). Credenciais em
`TIKTOKSHOP_APP_KEY`/`TIKTOKSHOP_APP_SECRET` (.env.local + Vercel, nunca commitadas).

**Tabela `seller_tiktokshop_integrations`** (script
`create-seller-tiktokshop-integrations.sql`): 1 linha por seller (unique seller_id, FK
cascade), tokens cifrados com `SELLER_ERP_CREDENTIALS_KEY` (sellerErpSecretBox), RLS
deny-all. Diferenças vs ML: access_token ~7 dias e refresh_token ~30 dias (expirações
epoch→timestamptz nas DUAS colunas; refresh vencido = reautorizar), `tts_shop_cipher`
cacheado (obrigatório em toda chamada de loja) e `tts_shop_id` com índice único parcial
(webhook resolve o seller pela loja).

**RPCs (regra 9, service_role only, revoke de public/anon/authenticated):**
`fn_seller_tiktokshop_integracao_get` (com tokens, só servidor),
`_por_shop_id` (caminho do webhook), `_upsert` (callback OAuth),
`_tokens_update` (refresh automático), `_delete` (desconectar),
`_status` (card da tela, SEM tokens). Índice: unique(seller_id) da tabela +
`seller_tiktokshop_integrations_shop_id_key` cobrem todos os WHERE das RPCs.

**Libs:** `tiktokShopOAuth.ts` (link de autorização por service_id + state anti-CSRF com
prefixo `tts_` — desambigua do callback ML na mesma página; troca/refresh em
auth.tiktok-shops.com, envelope `{code:0,data}`) e `tiktokShopApiClient.ts`
(`tiktokShopSign` HMAC-SHA256 `secret+path+params ordenados+body+secret` excluindo
sign/access_token — testes com vetor fixo em tiktokShopApiClient.test.ts;
`getValidTiktokShopAccessToken` renova com 30min de folga persistindo via RPC;
`ttsGet`/`ttsPost` embutem shop_cipher; `ttsBuscarLojasAutorizadas` descobre
shop_id/cipher pós-OAuth). Formato da assinatura ainda PENDENTE de validação ao vivo
contra a Ferramenta de teste de API do Partner Center (fazer na Fase 2, antes do
primeiro seller real).

## TikTok Shop — Fase 3: venda entra no sistema (2026-12-16)

Espelho do trilho de ingestão do ML, mesmo motor financeiro (`submitSellerErpPedido` é
agnóstico de canal — zero mudança no financeiro). `web/lib/tiktokShopPedidoIngest.ts`:
webhook e cron usam o MESMO núcleo; referência externa `tts:{order_id}`; só ingere
status pago/pronto (AWAITING_SHIPMENT/PARTIALLY_SHIPPING/AWAITING_COLLECTION — UNPAID/
ON_HOLD ainda cancelável pelo comprador, ingerir cedo criaria bloqueio de saldo de venda
que nunca existiu); TikTok manda 1 line_item POR UNIDADE → `agruparLineItemsPorSku` soma
(testes); sem seller_sku → placeholder `anuncio_sem_sku` + aviso (mesmo caminho ML);
pedido anterior à conexão ignorado (lição ML 2026-09-26, usa created_at da integração).

**Webhook** `/api/webhooks/tiktokshop` (configurar em "Gerenciar webhook" no Partner
Center pós-deploy): TikTok ASSINA cada chamada (Authorization = HMAC-SHA256 de
app_key+corpo cru com app_secret) — `tiktokShopWebhookSignatureValida` descarta payload
inválido com 401 (ML não tem isso); responde 200 rápido e processa em `after()`; nunca
decide pelo payload, rebusca o pedido na API. CANCELLED →
`cancelamentoTiktokReconciliacao.ts` (espelho da lição ML 2026-10-09: confirma na API e
estorna via `cancelarPedidoEEstornar`, motivo_tecnico `tts_sem_sync`) — buraco do
"cancelamento zumbi" fechado desde o dia 1, sem esperar a Fase 7.

**Reconciliação** `tiktokShopPedidosReconciliacao.ts` + cron
`dropcore-tiktokshop-pedidos-reconciliacao` (15 min, janela 24h, máx 50/seller,
isolamento por seller e por pedido — lições ML 2026-10-24; registrado em
CRONS_ESPERADOS). SQL em `add-tiktokshop-pedidos-reconciliacao-cron.sql`: locks 913016,
cron, `fn_seller_tiktokshop_integracao_get` ganha created_at (DROP+CREATE),
`fn_seller_tiktokshop_integracoes_conectadas` nova (+ índice parcial), grants só
service_role. PENDENTE: validar assinatura HMAC e formatos reais na Ferramenta de teste
de API antes do 1º seller; falha de ingest ainda não alimenta ml_sync_falhas (tabela é
ML-específica — decidir na Fase 6 se generaliza ou cria tts_sync_falhas).

## TikTok Shop — Fase 4: mapa de SKU + push de estoque (2026-12-16)

**Tabela `seller_tiktokshop_sku_map`** (script `create-seller-tiktokshop-sku-map.sql`,
regra 9: acesso SÓ via RPC service_role — o mapa do ML é pré-regra-9 e segue .from()):
vínculo sku DropCore ↔ (tts_product_id, tts_sku_id); unique(seller_id, product, sku_id)
é a chave do upsert; índice (seller_id, sku) pro push. RPCs:
`fn_seller_tiktokshop_sku_map_upsert_lote` (jsonb), `_por_skus`, `_limpar` (remove tudo
fora da varredura completa — lição produto morto ML 2026-11-24), `_delete_product`.

**`tiktokShopSkuSync.ts`**: varre o catálogo (ACTIVATE + SELLER_DEACTIVATED, espelho de
"ativos+pausados" do ML), extrai seller_sku de cada SKU de produto, upsert em lote +
limpeza de morto; varredura que falha NÃO limpa o mapa (limparia vínculo vivo). Disparado
no callback OAuth (after(), mapa pronto antes da 1ª venda) e sob demanda pelo push.

**`tiktokShopSyncEstoque.ts`**: espelho de sellerMercadoLivreSyncEstoque — MESMA trava
`aplicarEstoqueSegurancaMl` (≤5 anuncia 0; decisão Sr Stark 2026-11-24, vale pra canal
externo em geral); SKU fora do mapa re-sincroniza SEMPRE (lição Felipão/DJU003031);
update por produto com warehouse de venda resolvido 1x por rodada; erro "produto não
existe" remove do mapa e para de tentar (lição MLB8008986354). Plugado em
`fornecedorEstoqueSyncOnChange` (syncEstoqueFornecedorSkus + Grupo) no MESMO gatilho do
ML, isolado por try/catch — falha num canal não derruba o outro; no-op silencioso pra
seller sem TikTok. PENDENTE Fase 6: TikTok não confirma valor final gravado (sem
conferência de divergência ainda) e falha não alimenta ml_sync_falhas.

## TikTok Shop — Fase 5: etiqueta de envio (2026-12-16)

ZERO SQL novo — decisão deliberada de REUSAR o que já existe: as colunas de etiqueta de
`pedidos` são genéricas (`etiqueta_pdf_base64`, `etiqueta_liberada_em`,
`etiqueta_tentativas`, `etiqueta_ultima_tentativa_em`, `etiqueta_alerta_enviado_em`;
`etiqueta_ml_ultimo_erro` guarda o erro DO CANAL DA LINHA — nome histórico, não renomear
sem migração destrutiva), então a tela do fornecedor baixa a etiqueta do TikTok sem
mudar uma linha. O cron também é o mesmo: `etiqueta-ml-retry` (15 min, lock existente)
agora roda `runEtiquetaTiktokRetry` em paralelo ao ML e ao fornecedor (chave `tiktok` no
JSON do cron).

`web/lib/etiquetaTiktokRetry.ts`: espelho do etiquetaMlRetry — mesma régua (teto 1920
tentativas ≈ 20 dias, alerta 1x por pedido, aviso de esgotamento só pro admin), filtro
`canal_venda=tiktok_shop` + `referencia_externa like 'tts:%'`; rede de segurança de
cancelamento (pedido CANCELLED na API estorna via cancelamentoTiktokReconciliacao);
SEM o backoff de "envio programado" (exclusividade do buffer do ML — se surgir padrão
equivalente no TikTok, aplicar a mesma lição Noblesse 14/12).
`ttsBuscarEtiquetaPdf` (tiktokShopApiClient): pedido → package_id →
`/fulfillment/202309/packages/{id}/shipping_documents?document_type=SHIPPING_LABEL` →
download do doc_url em base64 (45s timeout) — formato PENDENTE de validação na
Ferramenta de teste de API. `notifyAdminsEtiquetaMlFalha`/`Esgotada` ganharam
`canal_label` opcional (default "Mercado Livre", 100% compatível com chamadores atuais).

## TikTok Shop — Fase 6: multi-canal nos pontos hardcoded (2026-12-16)

Varredura dos `=== "mercado_livre"` do inventário. O que mudou:
1. **ml_sync_falhas multi-canal** (SQL `add-canal-ml-sync-falhas-tiktok.sql`): coluna
   `canal` default 'mercado_livre'; canal entra no índice único do ON CONFLICT e no
   resolver (falha do TikTok no SKU X nunca reincide/resolve na linha do ML do mesmo
   SKU); `fn_ml_sync_falha_registrar/_resolver` ganham p_canal com DEFAULT (código
   deployado antigo continua funcionando durante o deploy) e `_listar_pendentes` devolve
   canal (DROP+CREATE). `mlSyncRetry` agora reusa o pipeline DO CANAL da linha
   (tiktok → syncTiktokShopEstoqueSkusSeller / ingerirPedidoTiktokShopPorSeller).
   Pontas TikTok registram/resolvem: push de estoque (tiktokShopSyncEstoque, ml_item_id
   guarda tts_product_id — nome histórico) e ingest da reconciliação.
2. **Auto-postado TikTok** (`tiktokShopPostadoSync.ts`): IN_TRANSIT promove enviado →
   aguardando_repasse e DELIVERED/COMPLETED → entregue, pelo MESMO núcleo
   pedidoPostadoPromote do ML (claim atômico + trava BLOQUEADO→AGUARDANDO_REPASSE +
   repararExtratoBloqueado); eventos `pedido_postado_via_tts_status` /
   `pedido_entregue_via_tts_status`. Tempo real no webhook (STATUS_QUE_PROMOVEM) + rede
   de segurança na reconciliação de 15 min (idade mínima 30 min, summary
   promovidos_postado/entregue). Nunca confia no payload — rebusca status na API.
3. **Telas**: seller e fornecedor ganham badge/box "Etiqueta a caminho (TikTok)" (mesmo
   visual do buffer ML), pedido TikTok sem etiqueta fica FORA da seleção em lote e NÃO
   mostra o aviso/botão de etiqueta manual (ela chega sozinha). notifyFornecedorPedidoParaPostar
   com texto próprio do TikTok.
NÃO mudaram (ML-specific por desenho): buffer/previsão de etiqueta ML, nota fiscal
pendente (invoice_pending), normalização de PDF do ML nas etiquetas combinadas (TikTok
cai no fallback genérico que já existia), filtro admin "buffer ML", demo Segatto.

## TikTok Shop — Fase 7: devoluções (2026-12-16)

MESMO registro, trava e telas do ML: `seller_ml_devolucoes_detectadas` com
`ml_claim_id = 'tts:{return_id}'` e `criterio = 'tts_return'` (constraint ampliada em
`add-tts-devolucao-criterio.sql`); trava via `fn_devolucao_auto_travar`, repasse já pago
vira débito (`registrarDevolucaoPosRepasse`), avisos com os mesmos notifiers
(notifyAdminsDevolucaoMl ganhou criterio/título TikTok). **Blindagem cruzada**: as 3
varreduras do ML (reavaliar, entregas físicas, claims fechados) pulam `tts:%` — e a do
TikTok só olha `tts:%` — linha de um canal nunca é consultada na API do outro.

`tiktokShopDevolucaoDeteccao.ts`: detecção EXPLÍCITA (return_type REFUND/
RETURN_AND_REFUND da API — sem heurística), em tempo real pelo webhook tipo 2 +
desfechos na reconciliação de 15 min: peça voltou (RETURN_RECEIVED/SUCCESS com
RETURN_AND_REFUND) → `fn_devolucao_marcar_entrega_confirmada_ml` + aviso 72h do
fornecedor; negada/cancelada → `fn_devolucao_venda_mantida_liberar`. **Caso SEM desfecho
automático de propósito**: REFUND concluído sem a peça voltar — no ML a cobertura sai do
bolso do ML (venda mantida), no TikTok sai do settlement do seller; regra comercial a
definir pelo Sr Stark, até lá fica EM_DEVOLUCAO pro admin na tela. Formatos de
return_status PENDENTES de validação na Ferramenta de teste de API.

## Prazo de despacho ("despache até") — SLA visível e funcional — 2026-12-17

Correção da auditoria dos alertas mudos (aprovada pelo Sr Stark em 2026-12-17): nenhum
pedido ganhava `pedidos.sla_prazo_despacho` desde setembro porque o campo que o código
lia da API do ML (`estimated_handling_limit` do `/lead_time`) não existe mais na
resposta — sondado em produção com pedido pendente E postado.

- **Fonte nova do prazo ML**: `GET /shipments/{id}/sla` → `expected_date` (o mesmo
  "despache até" do painel do seller, com hora de corte da coleta) —
  `mlBuscarPrazoDespachoSla` em `web/lib/mercadoLivreApiClient.ts`. Preenchido no ingest
  (`mercadoLivrePedidoIngest`, fluxo normal E placeholder) e refeito a cada rodada do
  `etiquetaMlRetry` enquanto o pedido seguir sem etiqueta.
- **`mlBuscarPrevisaoLiberacaoEtiqueta` corrigida**: lê `buffering.date` (quando o ML
  libera a etiqueta do envio programado) — antes lia o campo extinto e devolvia null
  sempre (a "previsão de liberação" da tela de Pedidos nunca funcionou).
- **TikTok**: prazo (2 dias úteis) gravado quando a etiqueta baixa no
  `etiquetaTiktokRetry` — o bloco antigo calculava antes de existir etiqueta e era
  código morto.
- **RPCs** (script `add-sla-prazo-despacho-rpcs-telas-e-estoque-minimo-default.sql`,
  APLICADO em produção 2026-12-17): `fn_fornecedor_pedidos_lista` e
  `fn_cd_despacho_lista` devolvem `sla_prazo_despacho` (no CD: MIN() das pernas do
  pacote + o prazo de cada perna dentro do jsonb `pernas`). DROP+CREATE (RETURNS TABLE
  mudou), grants preservados (só service_role). Índice do cron já existia
  (`idx_pedidos_sla_prazo_despacho`, parcial).
- **Telas**: badge "Despachar até SEX 18/12 · 23:59" (âmbar; vermelho quando vencido) em
  `fornecedor/pedidos` e `admin/cd` — fonte única `web/lib/prazoDespachoBadge.ts`.
- **Etiqueta impressa**: carimbo `>>> DESPACHAR ATÉ SEXTA 18/12 23:59 <<<` no bloco de
  info/tabela de separação (`etiquetaInfoPagePdf.ts`, param `sla_prazo_despacho`) — sai
  nas duas rotas de impressão (fornecedor etiquetas-combinadas e CD pacotes).

## Estoque mínimo (aviso em 5) + trava de anúncio em 3 — 2026-12-17

Decisão do Sr Stark (2026-12-17), duas camadas de propósito distintas:

- **Aviso (repor)**: `skus.estoque_minimo` — todos os 243 SKUs sem valor receberam 5 e a
  coluna ganhou `DEFAULT 5` (mesmo script acima). Antes 0/243 tinham mínimo e o alerta
  `estoque_baixo` era impossível de disparar (últimas notificações: março/2026).
- **Bloqueio (anuncia 0)**: `ESTOQUE_SEGURANCA_ML_LIMITE` em
  `web/lib/skuGrupoEstoqueCalculo.ts` desceu de 5 pra 3 (vale ML e TikTok) — fornecedor
  é avisado com 5, se não repor a trava zera o anúncio com 3.
- **`notifyEstoqueBaixo`**: seller REMOVIDO dos destinatários (decisão: estoque não é
  dele, quem repõe é o fornecedor; na prática seller nunca recebeu — resolvia via
  `org_members.seller_id`, que tem 0 vínculos).

## Alertas de liberação antecipada + mudança de permissão — 2026-12-17

Retomada dos "alertas mudos" (textos aprovados pelo Sr Stark em 2026-12-17):

- **Liberação antecipada** (`notifySellerLiberacaoAntecipada`): seller recebe sino +
  e-mail + WhatsApp (template `dropcore_liberacao_antecipada`, UTILITY, params nome +
  dias) quando o admin concede `fornecedor_desvinculo_liberado`. Antes era só e-mail.
- **Mudança de papel** (`notifyPermissaoMembroAlterada`, chamada pelo set-role):
  QUALQUER mudança (antes só promoção a admin/owner) → aviso de segurança pros demais
  owners/admins (sino tipo `permissao_membro_alterada` + e-mail + WhatsApp template
  `dropcore_permissao_alterada`, params e-mail do membro + papel) e aviso ao próprio
  membro (sino tipo `permissao_propria_alterada` + e-mail).
- **Staff operacional incluído no WhatsApp** (script
  `fix-whatsapp-staff-operacional-telefone.sql`, APLICADO em produção 2026-12-17):
  `fn_org_member_telefone_set` e `fn_whatsapp_destinatario_por_user_id` (prioridade 4)
  aceitam `role_base operacional`; rota/tela "Meus dados" do org liberadas pro
  operacional cadastrar o próprio telefone. Antes a Geovana (operacional) não conseguia
  cadastrar nem receberia.
- Templates novos submetidos na Meta em 2026-12-17 (WABA 4356713827923490):
  `dropcore_liberacao_antecipada` (id 2372843866801445) e `dropcore_permissao_alterada`
  (id 1513395350896275) — PENDING na criação; os 4 templates antigos que estavam
  PENDING desde 2026-12-07 constam todos APPROVED.

## KITS — venda de produto composto (lógica UpSeller) — 2026-12-17

Pedido do Sr Stark: seller vender "Kit 2 Camisas" e o sistema abater as 2 peças físicas.
Convenção de SKU travada com ele: **PREFIXO-KIT-PPPVVV** (DIE-KIT-001001 = kit-produto
001, variante 001) — bloco do produto muda por kit, bloco da variante por cor/tamanho,
espelho do SKU físico (DIE001001).

- **`skus.kit_componentes` jsonb** — a receita: `[{"sku":"DIE001001","quantidade":2}]`.
  NULL = produto físico normal. Kit é linha comum de skus (catálogo, custo, foto), mas:
  `estoque_minimo = 0` (alerta de repor é do componente) e **estoque_atual é DERIVADO,
  nunca editar na mão**.
- **Trigger `trg_skus_kit_estoque_recalc`** (fn_skus_kit_estoque_recalc): qualquer
  mudança de estoque_atual/estoque_reservado de produto físico recalcula o estoque de
  todo kit que o referencia: `min(floor((estoque − reservado) ÷ qtd))`. Materializado =
  telas/syncs ML+TTS/trava ≤3 funcionam sem mudança (kit é um SKU comum pro resto).
  Kit não dispara recálculo (aninhamento proibido) — sem recursão.
- **RPC `fn_sku_kit_criar_familia`** (service_role only): cria a família inteira de
  variantes numa transação; aloca o nº do kit-produto com advisory lock; valida
  componente ativo/mesmo fornecedor/não-kit; estoque inicial calculado.
  Rota: POST /api/org/kits (requireOrgPermission "catalogo.editar").
- **Motor (`submitSellerErpPedido`)**: item com SKU de kit expande nos componentes
  (`parseKitComponentes`, lib/kitComponentes.ts) ANTES de débito/pedido_itens — etiqueta,
  devolução, repasse e os tryPromote* só enxergam componentes. Componente sumido ou kit
  aninhado → placeholder produto_nao_vinculado (racional Galileus). **Decisão v1: valor
  cobrado = SEMPRE soma dos componentes no preço normal** (preço promocional de kit fica
  pra v2 — os promotes recomputam do catálogo e perderiam preço escalado).
- Índices (checklist RPC índice, EXPLAIN conferido: Index Scan):
  `idx_skus_kit_por_fornecedor` (parcial) e `idx_skus_fornecedor_sku_upper`
  (fornecedor_id, upper(sku)) — o ux_skus_org_sku não atende upper().
- Script: `add-kit-componentes-skus-trigger-e-rpc-criar-familia.sql` (APLICADO em
  produção 2026-12-17; validado ao vivo: família DIE-KIT-001001..004 criada, trigger
  recalculou 49→48 na venda simulada, depois kits de teste REMOVIDOS — não recriar até
  o deploy do motor, senão venda de kit debita errado).

### Correção kits 2026-12-17 (mesma data): pai + SKU sem hífen

Formato DIE-KIT-001001 quebrava o agrupador das telas (regex `^[A-Z]+\d{3}\d{3}$` no
paiKey) — cada variante virava card solto. **Convenção FINAL: PREFIXOKITpppvvv, ex
DIEKIT001001, pai DIEKIT001000** (sem cor/tamanho, criado pela RPC junto com os filhos;
receita do pai aponta pro pai físico DIE001000 quando existir). Script corretivo
`fix-fn-sku-kit-criar-familia-pai-e-sku-sem-hifen.sql` APLICADO; kits DIE-KIT-001%
antigos deletados e família recriada: DIEKIT001000..004 (Diego, Kit 2 Camisas Dunas).

## Propagação de campos compartilhados entre variantes da família (2026-12-24)

Bug sistêmico fechado (caso real Consenso/Diego): editar descrição, categoria ML,
fiscal ou dimensão numa variante só atualizava AQUELA linha de `skus` — pai e irmãos
ficavam defasados ("filho pobre"), e kit criado referenciando um filho pobre herdava
dado incompleto. Além da edição, `grupo-adicionar-variantes` criava filho novo herdando
só 8 campos do pai (sem categoria/marca/fiscal/`detalhes_produto_json`/data) — era a
fábrica do problema, confirmada nos dados (DJU001049+, DJU003017+, LAR002006+ etc.).

- **RPC `fn_sku_propagar_campos_compartilhados(p_org_id uuid, p_sku_id uuid, p_campos
  text[])`** (service_role only, SECURITY DEFINER, search_path=public): copia da linha
  JÁ GRAVADA pros irmãos (mesmo fornecedor, mesmo prefixo de SKU menos 3 dígitos, mesmo
  comprimento) SOMENTE os campos pedidos em `p_campos`, filtrados por whitelist interna:
  descricao, marca, categoria, ncm, origem, cest, cfop, comprimento/largura/altura_cm,
  peso_kg, peso_liquido/bruto_kg, dimensoes_pacote, data_lancamento,
  expedicao_override_linha, detalhes_produto_json. Proteções: json propagado preserva
  `infoBasica.nomeProduto` de cada destino; fonte com json NULL não apaga o json dos
  irmãos; SKU fora de `^[A-Z]+[0-9]{6}$` → no-op. **Fora da lista de propósito:**
  `nome_produto` (título pode divergir por variante) e `link_fotos` (por design só o
  pai guarda o link da pasta — filhos nascem null em toda rota de criação).
- **Chamada por** (interseção calculada com `lib/skuCamposCompartilhados.ts`, mesma
  whitelist — defesa em profundidade): `app/api/fornecedor/produtos/[id]/route.ts`
  (branch admin + publicação do `detalhes_produto_json`, que substituiu a antiga cópia
  manual filho→pai), `app/api/org/alteracoes-pendentes/[id]/aprovar/route.ts` e
  `app/api/org/catalogo/search/update/route.ts`. `update-grupo` já propagava via
  `.like` (mantido); `bulk-update`/import tocam campos por variante ou são ferramenta
  em massa com planilha como fonte (fora, intencional).
- **`grupo-adicionar-variantes`**: INSERT agora herda o conjunto COMPLETO de campos
  compartilhados do pai (variante nova não nasce mais pobre).
- **Índice novo `idx_skus_fornecedor_sku_upper_pattern`** (fornecedor_id, upper(sku)
  text_pattern_ops): o LIKE de prefixo não aproveitava btree em collation linguística
  (EXPLAIN 2026-12-24: LIKE caía em Filter) — com o novo, Index Cond
  `~>=~ 'CON001' AND ~<~ 'CON002'`. Checklist RPC índice conferido de verdade.
- **Backfills executados em produção 2026-12-24**: null-only filho←pai (86 linhas,
  `backfill-variantes-null-herdar-do-pai.sql` — coalesce, nunca sobrescreve não-null);
  re-execução do backfill de kits (kits do Consenso herdaram do componente curado);
  patch pontual explícito descricao CON001000→CON001001..005 (valor não-null genérico,
  decisão do Sr Stark).
- **Limitação consciente (possível fase 2)**: editar dimensões/peso do produto físico
  NÃO recalcula os kits que o referenciam (kit guarda dimensões escaladas da criação).
- Scripts: `fn-sku-propagar-campos-compartilhados.sql` (APLICADO) e
  `backfill-variantes-null-herdar-do-pai.sql` (EXECUTADO).

## Medidas CORPORAIS (padrão guia de tamanhos do ML) + fix kit combo sem filho (2026-12-25)

**Kit combo (off-by-one) corrigido**: a RPC `fn_sku_kit_criar_familia` usava a 1ª
variante da lista pra gerar o PAI e só criava filhos da 2ª em diante — combo único
criava kit SEM filho (caso real CONKIT002000 no 1º teste ponta-a-ponta do "Cores
variadas"); com N variantes a última nunca virava filho. Script
`fix-fn-sku-kit-criar-familia-filho-para-toda-variante.sql` (APLICADO): pai continua
herdando a receita da 1ª variante mas sem consumi-la — toda variante vira filho
001..N (loop WITH ORDINALITY; ord=1 insere pai E filho). Validado ao vivo:
CONKIT002000 (pai) + CONKIT002001 "Preto e Vermelho · ÚNICO" (receita 1× CON001001 +
1× CON001002, estoque 62 = min dos componentes, herança completa).

**Tamanho de variante: UMA forma só, sempre MAIÚSCULO.** Dado curado em produção
(14 linhas: "Único"→"ÚNICO" ×2, "UN"→"ÚNICO" ×12 — decisão do Sr Stark: vence a forma
majoritária, mesmo SKU, nada mais muda) + causa raiz blindada: rotas de EDIÇÃO
passavam tamanho por `toTitleCase` enquanto o wizard grava upper. Helper único
`normalizeTamanhoSku` (lib/formatText.ts) aplicado nas 6 rotas que gravam
`skus.tamanho` (PATCH produto + comparação de mudança, aprovar alteração, admin
catálogo update, import planilha, criação avulsa, bulk-update). Modal de kit também
deduplica cor/tamanho sem case (`dedupeSemCase` + `filhoPorCorTamanho` sem case em
web/app/fornecedor/produtos/page.tsx — "Único"/"ÚNICO" deixava todo combo "sem SKU
nesse tamanho"). PENDENTE de decisão: produto_tabela_medidas LAR005000 tem chaves
"UN" e "ÚNICO" com MEDIDAS DIFERENTES (busto 60/cintura 140 vs 30/120) — qual vale é
decisão do dono do dado, não fundir automaticamente.

**Medidas corporais** — o ML usa 2 guias: da PEÇA (CLOTHING_MEASURE, GARMENT_*_FROM,
valor único — já coberto) e CORPORAL (BODY_MEASURE, faixas de–até do corpo de quem
veste — era o que faltava). Estrutura confirmada lendo guia corporal REAL em produção
(chart 20025581 "Vestidos Consenso Feminino"): CHEST/WAIST/HIP_CIRCUMFERENCE_FROM/TO
+ PERSON_HEIGHT_FROM/TO.
- **Coluna nova `produto_tabela_medidas.medidas_corporais jsonb`** (script
  `add-medidas-corporais-produto-tabela-medidas.sql`, APLICADO):
  `{ "P": {"busto_de":78,"busto_ate":86,"cintura_de":..,"quadril_de":..,"altura_de":..} }`
  — chaves de tamanho MAIÚSCULAS. Espelho em `detalhes_produto_json.medidas.corporais`
  no pai (é de onde a publicação lê).
- **lib/medidasCorporais.ts**: tipos, parse/validação, mapeamento
  campo↔atributo ML (`ATRIBUTO_ML_CORPORAL`), `corporalLinhaCompletaParaMl` (as 4
  faixas completas com de ≤ até). Testes em medidasCorporais.test.ts.
- **Wizard (criar-variantes)**: aba Medidas (movida pra DEPOIS de Variações/Lista —
  passo 5) tem 2 grades, peça e corporal, com chips compactos de NAVEGAÇÃO (não é
  escolha persistida — modelo final 2026-12-25: **quem manda é o preenchimento**;
  preencher só peça, só corporal ou ambas funciona; validação exige UMA completa
  quando a categoria ML pede guia). Linhas de tamanho travadas nas Variações (sem
  Adicionar/Remover manual quando há tamanhos — matou o bug de apagar linha da peça
  sumir a corporal junto); tópicos da peça vêm AUTOMÁTICOS do domínio da categoria ML
  (`TOPICOS_POR_DOMINIO_ML`, espelho do mapa da publicação; preset manual só sem
  categoria). Corporal entra no rascunho (`medidasCorporais`) e na edição.
- **Fluxo de escrita**: `TabelaMedidasPayload.medidas_corporais` transita por
  multivariante/PATCH produto/PUT tabela-medidas/aprovar → `upsertProdutoTabelaMedidas`
  (só toca a coluna quando o payload traz o campo — payload antigo não apaga).
- **Publicação ML**: `mlCriarGuiaMedidasCorporal` (BODY_MEASURE) em
  mercadoLivreApiClient.ts; publicar-anuncio sobe a guia CORPORAL quando as faixas
  estão completas pra todos os tamanhos (é a do "descubra seu tamanho"; se ambas
  preenchidas, corporal vence — decisão 2026-12-25), senão guia da peça como sempre.
  `mlGuiaMedidasCompleta` reconhece chart BODY (senão guia corporal cacheada seria
  "incompleta" pro conjunto da peça e recriada a cada publicação). Mapa da peça
  ganhou PANTS (igual SHORTS/SKIRTS; validar no 1º caso real de calça).
- **Telas (seller/fornecedor)**: `TabelaMedidasTabela` mostra o que EXISTE — só peça,
  só corporal (faixas de–até) ou as duas com títulos; rotas GET
  (`fornecedor/produtos/tabela-medidas`, `seller/catalogo/tabela-medidas`) devolvem
  `medidas_corporais`, e a do seller devolve o produto mesmo quando só a corporal
  está preenchida (antes, peça vazia = tabela nenhuma).

### Equivalência de tamanhos (coluna "Equivalências" da guia do ML) — 2026-12-25

Coluna **`produto_tabela_medidas.equivalencias jsonb`** (`{ "ÚNICO": "P-GG" }`, script
`add-equivalencias-produto-tabela-medidas.sql`, APLICADO): o fornecedor digita a
equivalência por tamanho direto na tabela corporal do wizard (coluna "Equivalência"
logo após "Tamanho", igual ao layout do ML — só aparece pra tamanho fora do padrão de
letras: ÚNICO, numérico). `lib/equivalenciaTamanhoMl.ts` expande "P-GG"/"P,M,G" pra
lista na publicação e vira os values (MULTIVALOR) do `FILTRABLE_SIZE` — substitui o
"M" fixo provisório de 2026-11-25; a guia manual real da Consenso no ML já usava
"PP,P,M,G,GG". Espelho em `detalhes_produto_json.medidas.equivalencias` (publicação
lê de lá); transita no payload `tabela_medidas.equivalencias` por todas as rotas e
entra no rascunho (`equivalenciasTamanho`). Sem equivalência digitada → comportamento
histórico (match direto ou "M").
