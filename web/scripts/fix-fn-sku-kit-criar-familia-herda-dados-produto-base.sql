-- 2026-12-24 — KIT: herda do produto base tudo que hoje nasce em branco.
-- Achado ao vivo (Sr Stark testando "Cores variadas" local): o kit copiava só
-- `categoria` (texto simples) e `imagem_url` — Mercado Livre (categoria+atributos),
-- descrição, marca, fiscal (NCM/CEST/origem/CFOP), fotos extra e dimensão de caixa
-- ficavam null, obrigando reconfigurar tudo de novo mesmo quando o produto base já
-- estava 100% pronto pra publicar (ex: DIE001000 tinha MLB107292/Camisas completo,
-- DIEKIT001000 nasceu com detalhes_produto_json inteiro null).
--
-- Decisões (aprovadas pelo Sr Stark em conversa):
--   - peso_kg/peso_liquido_kg/peso_bruto_kg: soma por componente × quantidade (já
--     existia pra peso_kg, estendido pros outros dois).
--   - comprimento_cm/largura_cm/altura_cm: escala pela RAIZ CÚBICA da quantidade
--     total de peças da variante, aplicada nos 3 lados igualmente — mantém a
--     proporção da caixa e faz o volume crescer proporcional à quantidade (2 peças
--     = 2x volume, não 8x como dobrar os 3 lados faria). Ele rejeitou "só a altura
--     dobra, comprimento/largura ficam iguais" porque pra vestido (saquinho sob
--     medida) 2 peças não cabem no mesmo saquinho de 1 — a base também cresce.
--     Exemplo real conferido: camisa 15×20×5cm vira ~19×25×6cm num kit de 2;
--     vestido 20×15×5cm vira ~25×19×6cm. Segue sendo editável na tela depois.
--   - Resto (detalhes_produto_json, descricao, marca, ncm/origem/cest/cfop,
--     link_fotos, imagens_extra, expedicao_override_linha, data_lancamento,
--     dimensoes_pacote): copia direto do 1º componente, mesmo padrão que já
--     existia pra categoria/imagem_url — não depende de quantidade.
--   - Dentro do detalhes_produto_json copiado, sobrescreve infoBasica.nomeProduto
--     e infoBasica.categoria pro nome/categoria do KIT (não do componente), pra
--     nenhum fluxo que leia esse JSON direto mostrar o nome da peça avulsa.
--
-- DROP explícito (mesma assinatura da versão anterior) antes de criar.
-- Kits já criados continuam funcionando sem alteração — o formato de
-- skus.kit_componentes não muda; só muda o que a função grava a partir de agora.

drop function if exists public.fn_sku_kit_criar_familia(uuid, uuid, text, text, jsonb, numeric);

create function public.fn_sku_kit_criar_familia(
  p_org_id uuid,
  p_fornecedor_id uuid,
  p_prefixo text,
  p_nome_produto text,
  p_variantes jsonb, -- [{cor, tamanho, componentes: [{sku, quantidade}]}]
  p_custo_base_kit numeric default null
)
returns table(sku text, cor text, tamanho text, estoque_atual int, custo_base numeric)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_base text;
  v_num_kit int;
  v_variante jsonb;
  v_componentes jsonb;
  v_componente jsonb;
  v_idx int := 0;
  v_comp public.skus%rowtype;
  v_sku_novo text;
  v_estoque int;
  v_custo numeric;
  v_peso numeric;
  v_peso_liquido numeric;
  v_peso_bruto numeric;
  v_receita jsonb;
  v_categoria text;
  v_imagem text;
  v_fornecedor_org_id uuid;
  v_qtd int;
  v_qtd_total int;
  v_estoque_item int;
  v_descricao text;
  v_marca text;
  v_ncm text;
  v_origem text;
  v_cest text;
  v_cfop text;
  v_link_fotos text;
  v_imagens_extra text[];
  v_expedicao_override text;
  v_data_lancamento date;
  v_dimensoes_pacote text;
  v_comprimento numeric;
  v_largura numeric;
  v_altura numeric;
  v_detalhes jsonb;
  v_fator numeric;
begin
  if p_variantes is null or jsonb_array_length(p_variantes) = 0 then
    raise exception 'p_variantes vazio';
  end if;
  if p_prefixo is null or btrim(p_prefixo) = '' then
    raise exception 'p_prefixo obrigatório';
  end if;

  v_base := upper(regexp_replace(p_prefixo, '[^A-Za-z]', '', 'g')) || 'KIT';

  perform pg_advisory_xact_lock(hashtext(p_fornecedor_id::text || '-kit'));

  select coalesce(max((regexp_match(s.sku, '^' || v_base || '(\d{3})\d{3}$'))[1]::int), 0) + 1
    into v_num_kit
  from public.skus s
  where s.fornecedor_id = p_fornecedor_id
    and s.kit_componentes is not null;

  -- Validação de TUDO antes de inserir qualquer coisa (falha limpa, sem família pela metade).
  for v_variante in select * from jsonb_array_elements(p_variantes)
  loop
    v_componentes := v_variante->'componentes';
    if v_componentes is null or jsonb_array_length(v_componentes) = 0 or jsonb_array_length(v_componentes) > 6 then
      raise exception 'Cada variante precisa de 1 a 6 componentes';
    end if;
    for v_componente in select * from jsonb_array_elements(v_componentes)
    loop
      v_qtd := (v_componente->>'quantidade')::int;
      if v_qtd is null or v_qtd < 1 or v_qtd > 6 then
        raise exception 'Quantidade do componente % deve ser entre 1 e 6', v_componente->>'sku';
      end if;
      select * into v_comp
      from public.skus c
      where c.org_id = p_org_id
        and c.fornecedor_id = p_fornecedor_id
        and upper(c.sku) = upper(v_componente->>'sku')
        and c.status = 'ativo'
      limit 1;
      if v_comp.id is null then
        raise exception 'Componente % não encontrado/ativo neste fornecedor', v_componente->>'sku';
      end if;
      if v_comp.kit_componentes is not null then
        raise exception 'Componente % é um kit — kit de kit não é permitido', v_comp.sku;
      end if;
    end loop;
  end loop;

  -- Loop único: idx=0 gera o PAI (cor/tamanho null, mesma receita da 1ª variante da
  -- lista — simplificação segura: comprar o "pai" do kit debita o mesmo que a 1ª opção
  -- do anúncio), idx=1..N gera as variantes filhas. Mesmo cálculo pros dois.
  for v_variante in select * from jsonb_array_elements(p_variantes)
  loop
    v_receita := '[]'::jsonb;
    v_estoque := null;
    v_custo := 0;
    v_peso := 0;
    v_peso_liquido := 0;
    v_peso_bruto := 0;
    v_qtd_total := 0;
    v_categoria := null;
    v_imagem := null;
    v_descricao := null;
    v_marca := null;
    v_ncm := null;
    v_origem := null;
    v_cest := null;
    v_cfop := null;
    v_link_fotos := null;
    v_imagens_extra := null;
    v_expedicao_override := null;
    v_data_lancamento := null;
    v_dimensoes_pacote := null;
    v_comprimento := null;
    v_largura := null;
    v_altura := null;
    v_detalhes := null;

    for v_componente in select * from jsonb_array_elements(v_variante->'componentes')
    loop
      select * into v_comp
      from public.skus c
      where c.org_id = p_org_id
        and c.fornecedor_id = p_fornecedor_id
        and upper(c.sku) = upper(v_componente->>'sku')
        and c.status = 'ativo'
      limit 1;

      -- Copiado do 1º componente só — não depende de quantidade.
      if v_categoria is null then
        v_categoria := v_comp.categoria;
        v_imagem := v_comp.imagem_url;
        v_fornecedor_org_id := v_comp.fornecedor_org_id;
        v_descricao := v_comp.descricao;
        v_marca := v_comp.marca;
        v_ncm := v_comp.ncm;
        v_origem := v_comp.origem;
        v_cest := v_comp.cest;
        v_cfop := v_comp.cfop;
        v_link_fotos := v_comp.link_fotos;
        v_imagens_extra := v_comp.imagens_extra;
        v_expedicao_override := v_comp.expedicao_override_linha;
        v_data_lancamento := v_comp.data_lancamento;
        v_dimensoes_pacote := v_comp.dimensoes_pacote;
        v_comprimento := v_comp.comprimento_cm;
        v_largura := v_comp.largura_cm;
        v_altura := v_comp.altura_cm;
        if v_comp.detalhes_produto_json is not null then
          v_detalhes := jsonb_set(
            jsonb_set(v_comp.detalhes_produto_json, '{infoBasica,nomeProduto}', to_jsonb(p_nome_produto), true),
            '{infoBasica,categoria}', to_jsonb(v_comp.categoria), true
          );
        end if;
      end if;

      v_qtd := (v_componente->>'quantidade')::int;
      v_qtd_total := v_qtd_total + v_qtd;
      v_estoque_item := greatest(
        floor(greatest(coalesce(v_comp.estoque_atual,0) - greatest(coalesce(v_comp.estoque_reservado,0),0), 0)::numeric
              / v_qtd)::int, 0);
      v_estoque := least(coalesce(v_estoque, v_estoque_item), v_estoque_item);
      v_custo := v_custo + v_comp.custo_base * v_qtd;
      if v_comp.peso_kg is not null then v_peso := v_peso + v_comp.peso_kg * v_qtd; end if;
      if v_comp.peso_liquido_kg is not null then v_peso_liquido := v_peso_liquido + v_comp.peso_liquido_kg * v_qtd; end if;
      if v_comp.peso_bruto_kg is not null then v_peso_bruto := v_peso_bruto + v_comp.peso_bruto_kg * v_qtd; end if;
      v_receita := v_receita || jsonb_build_object('sku', v_comp.sku, 'quantidade', v_qtd);
    end loop;

    -- Dimensão da caixa: escala os 3 lados pela raiz cúbica da quantidade total de
    -- peças — volume cresce proporcional à quantidade, mantendo a proporção da caixa
    -- (não é "só a altura dobra": pra vestido o saquinho é sob medida, a base também
    -- precisa crescer). Decisão do Sr Stark 2026-12-24.
    v_fator := power(greatest(v_qtd_total, 1)::numeric, 1.0/3.0);
    if v_comprimento is not null then v_comprimento := round(v_comprimento * v_fator, 1); end if;
    if v_largura is not null then v_largura := round(v_largura * v_fator, 1); end if;
    if v_altura is not null then v_altura := round(v_altura * v_fator, 1); end if;

    if v_idx = 0 then
      v_sku_novo := v_base || lpad(v_num_kit::text, 3, '0') || '000';
    else
      v_sku_novo := v_base || lpad(v_num_kit::text, 3, '0') || lpad(v_idx::text, 3, '0');
    end if;

    insert into public.skus (
      org_id, fornecedor_id, fornecedor_org_id, sku, nome_produto, cor, tamanho,
      categoria, status, custo_base, custo_dropcore,
      estoque_atual, estoque_reservado, estoque_minimo,
      peso_kg, imagem_url, kit_componentes,
      peso_liquido_kg, peso_bruto_kg, descricao, marca, ncm, origem, cest, cfop,
      link_fotos, imagens_extra, expedicao_override_linha, data_lancamento,
      dimensoes_pacote, comprimento_cm, largura_cm, altura_cm, detalhes_produto_json
    ) values (
      p_org_id, p_fornecedor_id, v_fornecedor_org_id, v_sku_novo, p_nome_produto,
      case when v_idx = 0 then null else v_variante->>'cor' end,
      case when v_idx = 0 then null else v_variante->>'tamanho' end,
      v_categoria, 'ativo', coalesce(p_custo_base_kit, v_custo), null,
      v_estoque, 0, 0,
      nullif(v_peso, 0), v_imagem, v_receita,
      nullif(v_peso_liquido, 0), nullif(v_peso_bruto, 0), v_descricao, v_marca, v_ncm, v_origem, v_cest, v_cfop,
      v_link_fotos, v_imagens_extra, v_expedicao_override, v_data_lancamento,
      v_dimensoes_pacote, v_comprimento, v_largura, v_altura, v_detalhes
    );

    sku := v_sku_novo;
    cor := case when v_idx = 0 then null else v_variante->>'cor' end;
    tamanho := case when v_idx = 0 then null else v_variante->>'tamanho' end;
    estoque_atual := v_estoque;
    custo_base := coalesce(p_custo_base_kit, v_custo);
    return next;

    v_idx := v_idx + 1;
  end loop;
end;
$$;

revoke all on function public.fn_sku_kit_criar_familia(uuid, uuid, text, text, jsonb, numeric) from public;
grant execute on function public.fn_sku_kit_criar_familia(uuid, uuid, text, text, jsonb, numeric) to service_role;
