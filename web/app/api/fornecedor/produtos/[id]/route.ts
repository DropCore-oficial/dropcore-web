/**
 * PATCH /api/fornecedor/produtos/[id] — edita produto do fornecedor (nome, cor, tamanho, link_fotos, etc.)
 */
import { NextResponse } from "next/server";
import { resolverFornecedorContexto } from "@/lib/fornecedorAuth";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { toTitleCase, normalizeTamanhoSku } from "@/lib/formatText";
import { mergeDetalhesProdutoJson } from "@/lib/detalhesProdutoJson";
import { parseTabelaMedidasRecord } from "@/lib/fornecedorTabelaMedidas";
import { upsertProdutoTabelaMedidas } from "@/lib/produtoTabelaMedidasDb";
import { notifyAdminsAlteracaoProdutoPendente } from "@/lib/notifyAdminsAlteracaoProduto";
import { dispararSyncEstoqueFornecedorSkus } from "@/lib/fornecedorEstoqueSyncOnChange";
import { PESO_KG_MIN_PLAUSIVEL, PESO_KG_MAX_PLAUSIVEL } from "@/lib/skuPesoPlausivel";
import { parseDataImageUrl, BUCKET_PRODUTO_IMAGENS } from "@/lib/fornecedorImagemDataUrl";
import { optimizeImageBuffer } from "@/lib/imageOptimize";
import { camposCompartilhadosTocados } from "@/lib/skuCamposCompartilhados";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SKU_FIELDS = `
  id, sku, nome_produto, cor, tamanho, status, fornecedor_id, fornecedor_org_id, org_id,
  estoque_atual, estoque_minimo, custo_base, peso_kg, categoria,
  dimensoes_pacote, comprimento_cm, largura_cm, altura_cm, link_fotos, imagem_url, imagens_extra, descricao,
  ncm, origem, cest, peso_liquido_kg, peso_bruto_kg, criado_em,
  expedicao_override_linha, detalhes_produto_json
`;

function valorNormalizadoComparacao(k: string, v: unknown): unknown {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return null;
    if (k === "tamanho") return normalizeTamanhoSku(s);
    if (["nome_produto", "categoria", "cor", "dimensoes_pacote"].includes(k)) {
      return toTitleCase(s);
    }
    return s;
  }
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return null;
    }
  }
  return v;
}

/** SKU pai do bloco multivariante (ex.: DJU001001 → DJU001000). */
function skuPaiDoBloco(sku: string): string {
  const s = (sku || "").trim().toUpperCase();
  const m = s.match(/^([A-Z]+)(\d{3})(\d{3})$/);
  if (!m) return s;
  return `${m[1]}${m[2]}000`;
}

/** Prefixo de 6 caracteres do bloco (ex.: DJU001) para listar variantes do mesmo grupo. */
function skuPrefix6(sku: string): string | null {
  const s = (sku || "").trim().toUpperCase();
  const m = s.match(/^([A-Z]+)(\d{3})\d{3}$/);
  return m ? `${m[1]}${m[2]}` : null;
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await resolverFornecedorContexto(req);
    if (!ctx) {
      return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });
    }

    const { id: skuId } = await params;
    if (!skuId) return NextResponse.json({ error: "ID do produto é obrigatório." }, { status: 400 });

    const body = await req.json().catch(() => ({}));
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
    }

    const allowed = [
      "nome_produto",
      "cor",
      "tamanho",
      "descricao",
      "imagem_url",
      "peso_kg",
      "estoque_atual",
      "custo_base",
      "categoria",
      "dimensoes_pacote",
      "comprimento_cm",
      "largura_cm",
      "altura_cm",
      "link_fotos",
      "ncm",
      "origem",
      "cest",
      "peso_liquido_kg",
      "peso_bruto_kg",
      "expedicao_override_linha",
      "detalhes_produto_json",
      "imagens_extra",
    ] as const;

    const clean: Record<string, unknown> = {};
    const textFields = [
      "nome_produto",
      "categoria",
      "cor",
      "tamanho",
      "dimensoes_pacote",
      "link_fotos",
      "imagem_url",
      "descricao",
      "ncm",
      "origem",
      "cest",
      "expedicao_override_linha",
    ] as const;
    const numFields = ["comprimento_cm", "largura_cm", "altura_cm", "peso_kg", "peso_liquido_kg", "peso_bruto_kg", "estoque_atual", "custo_base"] as const;

    for (const k of allowed) {
      if (!(k in body)) continue;
      const v = body[k];
      if (textFields.includes(k as typeof textFields[number]) && (typeof v === "string" || v == null)) {
        // `descricao` é texto livre do fornecedor (tópicos, quebra de linha) — `toTitleCase`
        // faz `split(/\s+/)` e junta com 1 espaço só, destruindo quebra de linha e forçando
        // Maiúscula Em Cada Palavra até no meio da frase (achado real 2026-11-18: descrição
        // em tópicos da Smooth virou um parágrafo só, "misturada", depois de salvar).
        const trimOnly = ["link_fotos", "imagem_url", "descricao", "ncm", "origem", "cest", "expedicao_override_linha"];
        clean[k] =
          v == null || v === ""
            ? null
            : k === "tamanho"
              ? normalizeTamanhoSku(v)
              : trimOnly.includes(k as typeof trimOnly[number])
                ? v.trim() || null
                : toTitleCase(v);
      } else if (numFields.includes(k as typeof numFields[number])) {
        if (v == null || v === "") clean[k] = null;
        else if (typeof v === "number" && Number.isFinite(v)) clean[k] = v;
        else if (typeof v === "string") {
          const n = parseFloat(v.replace(",", "."));
          clean[k] = Number.isFinite(n) ? n : null;
        } else clean[k] = null;
      } else if (k === "detalhes_produto_json" && (v == null || (typeof v === "object" && !Array.isArray(v)))) {
        clean[k] = v ?? null;
      } else if (k === "imagens_extra") {
        // Já chega como URL pública (upload feito antes, 1 por vez, via foto-upload/route.ts)
        // — nunca base64 aqui, por isso não precisa do mesmo tratamento de decodificar/subir.
        if (v == null) {
          clean[k] = null;
        } else if (Array.isArray(v)) {
          const urls = v
            .filter((u): u is string => typeof u === "string" && (u.startsWith("http://") || u.startsWith("https://")))
            .slice(0, 7);
          clean[k] = urls.length > 0 ? urls : null;
        }
      }
    }

    // `imagem_url` base64 cru (achado ao vivo 2026-11-16: 38 SKUs do mesmo produto ficaram
    // assim, publicação no ML falhando com "Invalid value source. Maximum length is 1024" —
    // essa rota nunca tinha o mesmo tratamento que `multivariante/route.ts` já tem pra criação
    // de produto novo). Sobe pro storage e troca pela URL pública antes de salvar.
    if (typeof clean.imagem_url === "string" && clean.imagem_url.startsWith("data:image/")) {
      const parsed = parseDataImageUrl(clean.imagem_url);
      if (parsed) {
        const path = `${ctx.fornecedor_id}/editar-produto/${Date.now()}-${skuId.replace(/[^a-z0-9]/gi, "")}.${parsed.ext}`;
        const otimizado = await optimizeImageBuffer(parsed.buffer, parsed.contentType);
        const { error: uploadErr } = await supabaseAdmin.storage
          .from(BUCKET_PRODUTO_IMAGENS)
          .upload(path, otimizado, { upsert: true, contentType: parsed.contentType });
        if (!uploadErr) {
          const { data: urlData } = supabaseAdmin.storage.from(BUCKET_PRODUTO_IMAGENS).getPublicUrl(path);
          clean.imagem_url = urlData.publicUrl;
        } else {
          return NextResponse.json({ error: `Falha ao subir a foto: ${uploadErr.message}` }, { status: 502 });
        }
      } else {
        return NextResponse.json({ error: "Não consegui ler essa imagem — use JPEG, PNG, WebP ou GIF." }, { status: 400 });
      }
    }

    const tabelaMedidas = parseTabelaMedidasRecord(body.tabela_medidas);

    const pesoEditado = clean.peso_kg;
    if (typeof pesoEditado === "number" && pesoEditado > 0 && pesoEditado < PESO_KG_MIN_PLAUSIVEL) {
      return NextResponse.json({
        error: `Peso "${pesoEditado}kg" parece errado (menos de 10g) — confira se não digitou grama no lugar de quilo.`,
      }, { status: 400 });
    }
    // Erro inverso (caso real Consenso 2026-12-27: grama digitada como quilo, "250 kg").
    if (typeof pesoEditado === "number" && pesoEditado > PESO_KG_MAX_PLAUSIVEL) {
      return NextResponse.json({
        error: `Peso "${pesoEditado}kg" parece errado (mais de ${PESO_KG_MAX_PLAUSIVEL}kg) — confira se não digitou grama no lugar de quilo (ex.: 250g = 0,25).`,
      }, { status: 400 });
    }

    // Verificar se o SKU existe e pertence ao fornecedor
    const { data: sku, error: skuErr } = await supabaseAdmin
      .from("skus")
      .select(
        "id, sku, nome_produto, cor, tamanho, descricao, imagem_url, imagens_extra, peso_kg, estoque_atual, custo_base, categoria, dimensoes_pacote, comprimento_cm, largura_cm, altura_cm, link_fotos, ncm, origem, cest, peso_liquido_kg, peso_bruto_kg, expedicao_override_linha, detalhes_produto_json"
      )
      .eq("id", skuId)
      .eq("org_id", ctx.org_id)
      .eq("fornecedor_id", ctx.fornecedor_id)
      .single();

    if (skuErr || !sku) {
      return NextResponse.json({ error: "Produto não encontrado ou não pertence a você." }, { status: 404 });
    }

    // Só persiste campos realmente alterados (evita pendências "falsas" com valor igual).
    const dadosPropostos: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(clean)) {
      const atual = (sku as Record<string, unknown>)[k];
      const atualNorm = valorNormalizadoComparacao(k, atual);
      const propostoNorm = valorNormalizadoComparacao(k, v);
      if (atualNorm !== propostoNorm) {
        dadosPropostos[k] = v;
      }
    }
    /** Estoque: aplica na hora, fora da fila de aprovação — diferente de preço/custo (onde
     * fraude/erro de precificação merece revisão humana), baixa de estoque atrasada pelo
     * admin aprovar gera overselling real no ML (o anúncio continua vendendo com o
     * número antigo enquanto a pendência espera). Mesmo tratamento que o import em massa
     * (import-estoque/route.ts) já dá. */
    let estoquePublicado = false;
    if ("estoque_atual" in dadosPropostos) {
      const novoEstoque = dadosPropostos.estoque_atual as number | null;
      const { error: estErr } = await supabaseAdmin
        .from("skus")
        .update({ estoque_atual: novoEstoque })
        .eq("id", skuId)
        .eq("org_id", ctx.org_id);
      if (estErr) return NextResponse.json({ error: estErr.message }, { status: 500 });
      delete dadosPropostos.estoque_atual;
      estoquePublicado = true;

      const skuCode = String(sku.sku ?? "").trim().toUpperCase();
      if (skuCode) {
        dispararSyncEstoqueFornecedorSkus({
          orgId: ctx.org_id,
          fornecedorId: ctx.fornecedor_id,
          skuCodes: [skuCode],
        });
      }
    }

    /** Tabela de medidas: grava na hora em `produto_tabela_medidas` (seller e resumo leem daqui). */
    let tabelaPublicada = false;
    if (tabelaMedidas) {
      const gk = skuPaiDoBloco(String(sku.sku ?? ""));
      await upsertProdutoTabelaMedidas(supabaseAdmin, gk, tabelaMedidas, {
        org_id: ctx.org_id,
        fornecedor_id: ctx.fornecedor_id,
      });
      tabelaPublicada = true;
    }

    /** Características / formulário completo: visíveis ao seller na hora (sem esperar admin). */
    let detalhesPublicados = false;
    if ("detalhes_produto_json" in dadosPropostos) {
      const mergedDetalhes = mergeDetalhesProdutoJson(
        (sku as Record<string, unknown>).detalhes_produto_json,
        dadosPropostos.detalhes_produto_json
      );
      const { error: pubErr } = await supabaseAdmin
        .from("skus")
        .update({ detalhes_produto_json: mergedDetalhes })
        .eq("id", skuId)
        .eq("org_id", ctx.org_id);
      if (pubErr) return NextResponse.json({ error: pubErr.message }, { status: 500 });

      // Família inteira (pai + irmãos) recebe o mesmo json — antes só copiava filho→pai e
      // os irmãos ficavam defasados (caso real Consenso: kit referenciando filho sem
      // categoria ML). A RPC preserva o nome_produto de cada destino dentro do json.
      await supabaseAdmin.rpc("fn_sku_propagar_campos_compartilhados", {
        p_org_id: ctx.org_id,
        p_sku_id: skuId,
        p_campos: ["detalhes_produto_json"],
      });
      delete dadosPropostos.detalhes_produto_json;
      detalhesPublicados = true;
    }

    if (Object.keys(dadosPropostos).length === 0) {
      const msgs: string[] = [];
      if (estoquePublicado) msgs.push("Estoque atualizado.");
      if (tabelaPublicada) msgs.push("Tabela de medidas salva.");
      if (detalhesPublicados) msgs.push("Características e dados do formulário publicados.");
      return NextResponse.json({
        ok: true,
        mensagem:
          msgs.length > 0
            ? msgs.join(" ")
            : "Nenhuma alteração detectada.",
        _estoque_publicado: estoquePublicado,
        _detalhes_publicados: detalhesPublicados,
        _tabela_publicada: tabelaPublicada,
      });
    }

    /** Admin agindo em nome do fornecedor é quem aprovaria mesmo — pedir aprovação pra si
     * mesmo não faz sentido (achado/decisão 2026-11-25, mesmo padrão já aplicado em
     * solicitar-exclusao-grupo/route.ts pro fluxo de exclusão). Aplica direto, sem passar
     * por sku_alteracoes_pendentes. */
    if (ctx.via === "admin") {
      const { error: updErr } = await supabaseAdmin
        .from("skus")
        .update(dadosPropostos)
        .eq("id", skuId)
        .eq("org_id", ctx.org_id);
      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      const compartilhados = camposCompartilhadosTocados(dadosPropostos);
      if (compartilhados.length > 0) {
        await supabaseAdmin.rpc("fn_sku_propagar_campos_compartilhados", {
          p_org_id: ctx.org_id,
          p_sku_id: skuId,
          p_campos: compartilhados,
        });
      }

      const { data: skuAtualAdmin } = await supabaseAdmin
        .from("skus")
        .select(SKU_FIELDS)
        .eq("id", skuId)
        .single();

      const msgsAdmin: string[] = [];
      if (estoquePublicado) msgsAdmin.push("Estoque atualizado.");
      if (tabelaPublicada) msgsAdmin.push("Tabela de medidas salva.");
      if (detalhesPublicados) msgsAdmin.push("Características e dados do formulário publicados.");
      msgsAdmin.push("Alterações salvas.");

      return NextResponse.json({
        ...skuAtualAdmin,
        _enviado_para_analise: false,
        _estoque_publicado: estoquePublicado,
        mensagem: msgsAdmin.join(" "),
      });
    }

    // Se já existe pendência: mescla em dados_propostos (fornecedor pode corrigir antes do admin analisar)
    const { data: existente } = await supabaseAdmin
      .from("sku_alteracoes_pendentes")
      .select("id, dados_propostos")
      .eq("sku_id", skuId)
      .eq("fornecedor_id", ctx.fornecedor_id)
      .eq("org_id", ctx.org_id)
      .eq("status", "pendente")
      .maybeSingle();

    if (existente) {
      const prev = (existente.dados_propostos as Record<string, unknown> | null) ?? {};
      const merged: Record<string, unknown> = { ...prev, ...dadosPropostos };
      if ("detalhes_produto_json" in merged) delete merged.detalhes_produto_json;
      if ("tabela_medidas" in merged) delete merged.tabela_medidas;
      const { error: updErr } = await supabaseAdmin
        .from("sku_alteracoes_pendentes")
        .update({ dados_propostos: merged })
        .eq("id", existente.id)
        .eq("org_id", ctx.org_id);
      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
    } else {
      const { data: criada, error: insErr } = await supabaseAdmin
        .from("sku_alteracoes_pendentes")
        .insert({
          sku_id: skuId,
          fornecedor_id: ctx.fornecedor_id,
          org_id: ctx.org_id,
          dados_propostos: dadosPropostos,
          status: "pendente",
        })
        .select("id")
        .single();
      if (insErr) return NextResponse.json({ error: insErr.message }, { status: 500 });

      const { data: fornNome } = await supabaseAdmin
        .from("fornecedores")
        .select("nome")
        .eq("id", ctx.fornecedor_id)
        .maybeSingle();
      const nomeForn = (fornNome?.nome as string | undefined)?.trim() || "Fornecedor";
      const rotulo = sku.nome_produto ? `«${sku.nome_produto}»` : `SKU ${sku.sku ?? ""}`;

      await notifyAdminsAlteracaoProdutoPendente({
        org_id: ctx.org_id,
        titulo: "Alteração de produto para analisar",
        mensagem: `${nomeForn} enviou alterações em ${rotulo}. Revise em Alterações de produtos.`,
        metadata: {
          alteracao_id: criada?.id,
          sku_id: skuId,
        },
      });
    }

    const { data: pendenteAtual } = await supabaseAdmin
      .from("sku_alteracoes_pendentes")
      .select("dados_propostos")
      .eq("sku_id", skuId)
      .eq("fornecedor_id", ctx.fornecedor_id)
      .eq("org_id", ctx.org_id)
      .eq("status", "pendente")
      .maybeSingle();

    const propostosExibicao =
      (pendenteAtual?.dados_propostos as Record<string, unknown> | null | undefined) ?? dadosPropostos;

    const { data: skuAtual } = await supabaseAdmin
      .from("skus")
      .select(SKU_FIELDS)
      .eq("id", skuId)
      .single();

    const skuExibicao = skuAtual
      ? (() => {
          const base = { ...(skuAtual as Record<string, unknown>) };
          for (const [k, v] of Object.entries(propostosExibicao)) {
            if (k === "detalhes_produto_json") {
              base[k] = mergeDetalhesProdutoJson(base[k], v);
            } else if (k !== "tabela_medidas") {
              base[k] = v;
            }
          }
          return base;
        })()
      : skuAtual;

    const mensagemAnalise = existente
      ? "Alteração atualizada e segue em análise. O admin verá a última versão em Alterações de produtos."
      : "Alteração enviada para análise. O admin verá em Alterações de produtos.";

    return NextResponse.json({
      ...skuExibicao,
      _enviado_para_analise: true,
      _alteracao_atualizada: !!existente,
      _estoque_publicado: estoquePublicado,
      mensagem: estoquePublicado ? `Estoque atualizado. ${mensagemAnalise}` : mensagemAnalise,
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

/**
 * DELETE /api/fornecedor/produtos/[id] — remove um SKU do fornecedor.
 * Não permite excluir o SKU pai (...000) se ainda existir outra variante no mesmo bloco.
 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await resolverFornecedorContexto(req);
    if (!ctx) {
      return NextResponse.json({ error: "Não autenticado como fornecedor." }, { status: 401 });
    }

    const { id: skuId } = await params;
    if (!skuId) return NextResponse.json({ error: "ID do produto é obrigatório." }, { status: 400 });

    const { data: row, error: skuErr } = await supabaseAdmin
      .from("skus")
      .select("id, sku")
      .eq("id", skuId)
      .eq("org_id", ctx.org_id)
      .eq("fornecedor_id", ctx.fornecedor_id)
      .single();

    if (skuErr || !row?.sku) {
      return NextResponse.json({ error: "Produto não encontrado ou não pertence a você." }, { status: 404 });
    }

    const skuU = String(row.sku).trim().toUpperCase();
    const parentSku = skuPaiDoBloco(skuU);
    const prefix6 = skuPrefix6(skuU);

    if (prefix6 && skuU === parentSku) {
      const { count, error: cntErr } = await supabaseAdmin
        .from("skus")
        .select("id", { count: "exact", head: true })
        .eq("org_id", ctx.org_id)
        .eq("fornecedor_id", ctx.fornecedor_id)
        .like("sku", `${prefix6}%`)
        .neq("id", skuId);

      if (cntErr) return NextResponse.json({ error: cntErr.message }, { status: 500 });
      if ((count ?? 0) > 0) {
        return NextResponse.json(
          {
            error:
              "Não é possível excluir o SKU pai (produto base) enquanto existirem outras variantes neste grupo. Exclua primeiro as variantes ou desative a categoria inteira.",
          },
          { status: 400 }
        );
      }
    }

    const { error: delErr } = await supabaseAdmin.from("skus").delete().eq("id", skuId).eq("org_id", ctx.org_id).eq("fornecedor_id", ctx.fornecedor_id);

    if (delErr) {
      return NextResponse.json(
        { error: delErr.message.includes("violates") ? "Não foi possível excluir (pode haver pedidos ou vínculos)." : delErr.message },
        { status: 500 }
      );
    }

    return NextResponse.json({ ok: true, mensagem: "Variante excluída do catálogo." });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
