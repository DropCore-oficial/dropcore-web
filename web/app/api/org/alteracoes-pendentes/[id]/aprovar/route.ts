/**
 * POST /api/org/alteracoes-pendentes/[id]/aprovar — aprova alterações e aplica no SKU
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireMePermission, OrgAuthError, orgErrorHttpStatus } from "@/lib/apiOrgAuth";
import { toTitleCase, normalizeTamanhoSku } from "@/lib/formatText";
import { notifyEstoqueBaixo } from "@/lib/notifyEstoqueBaixo";
import { upsertProdutoTabelaMedidas } from "@/lib/produtoTabelaMedidasDb";
import { grupoKeyFromSkuString } from "@/lib/skuGrupoEstoqueCalculo";
import { dispararSyncEstoqueFornecedorGrupo } from "@/lib/fornecedorEstoqueSyncOnChange";
import { camposCompartilhadosTocados } from "@/lib/skuCamposCompartilhados";
import { parseMedidasCorporaisRecord } from "@/lib/medidasCorporais";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const TEXT_FIELDS = [
  "nome_produto",
  "categoria",
  "cor",
  "tamanho",
  "link_fotos",
  "imagem_url",
  "descricao",
  "ncm",
  "origem",
  "cest",
  "cfop",
  "expedicao_override_linha",
] as const;
const NUM_FIELDS = ["comprimento_cm", "largura_cm", "altura_cm", "peso_kg", "peso_liquido_kg", "peso_bruto_kg", "estoque_atual", "estoque_minimo", "custo_base", "custo_dropcore"] as const;

function paiKey(sku: string): string {
  const s = (sku || "").trim().toUpperCase();
  const m = s.match(/^([A-Z]+)(\d{3})(\d{3})$/);
  if (!m) return s;
  return `${m[1]}${m[2]}000`;
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { org_id } = await requireMePermission(req, "catalogo.aprovar_alteracao");
    const { id } = await params;
    const { data: alteracao, error: fetchErr } = await supabaseAdmin
      .from("sku_alteracoes_pendentes")
      .select("id, sku_id, fornecedor_id, org_id, dados_propostos, status")
      .eq("id", id)
      .eq("org_id", org_id)
      .single();

    if (fetchErr || !alteracao) {
      return NextResponse.json({ error: "Solicitação não encontrada." }, { status: 404 });
    }
    if (alteracao.status !== "pendente") {
      return NextResponse.json({ error: "Esta solicitação já foi analisada." }, { status: 400 });
    }

    const dados = alteracao.dados_propostos as Record<string, unknown>;

    /** Exclusão de grupo inteiro — só após aprovação explícita da DropCore (admin). */
    if (dados._solicitacao_dropcore === "exclusao_grupo" && typeof dados.grupo_key === "string") {
      await requireMePermission(req, "catalogo.aprovar_em_massa");
      const gk = dados.grupo_key.trim().toUpperCase();
      const { data: skusGrupo, error: sgErr } = await supabaseAdmin
        .from("skus")
        .select("id, sku")
        .eq("org_id", org_id)
        .eq("fornecedor_id", alteracao.fornecedor_id);

      if (sgErr) return NextResponse.json({ error: sgErr.message }, { status: 500 });

      const ids = (skusGrupo ?? [])
        .filter((s) => paiKey(s.sku) === gk || String(s.sku).toUpperCase() === gk)
        .map((s) => s.id);

      if (ids.length === 0) {
        return NextResponse.json({ error: "Nenhum SKU encontrado para este grupo." }, { status: 404 });
      }

      const { data: forn } = await supabaseAdmin
        .from("org_members")
        .select("user_id")
        .eq("org_id", org_id)
        .eq("fornecedor_id", alteracao.fornecedor_id)
        .limit(1)
        .maybeSingle();
      const fornecedorUserId = forn?.user_id;

      const { error: delErr } = await supabaseAdmin
        .from("skus")
        .delete()
        .in("id", ids)
        .eq("org_id", org_id)
        .eq("fornecedor_id", alteracao.fornecedor_id);

      if (delErr) {
        return NextResponse.json(
          {
            error: delErr.message.includes("violates")
              ? "Não foi possível excluir (pode haver pedidos ou vínculos)."
              : delErr.message,
          },
          { status: 500 }
        );
      }

      if (fornecedorUserId) {
        await supabaseAdmin.from("notifications").insert({
          user_id: fornecedorUserId,
          tipo: "alteracao_aprovada",
          titulo: "Exclusão aprovada",
          mensagem: `A DropCore aprovou a exclusão do produto (${gk}).`,
          metadata: { alteracao_id: id, grupo_key: gk },
        });
      }

      const { data: ownerMember } = await supabaseAdmin
        .from("org_members")
        .select("user_id")
        .eq("org_id", org_id)
        .eq("role_base", "owner")
        .limit(1)
        .maybeSingle();

      // Achado na auditoria de backend do admin (2026-10-13): esse branch excluía o grupo mas
      // nunca fechava a solicitação — ficava "pendente" pra sempre, reaparecendo na lista mesmo
      // já resolvida.
      const { error: statusErrExclusao } = await supabaseAdmin
        .from("sku_alteracoes_pendentes")
        .update({
          status: "aprovado",
          analisado_em: new Date().toISOString(),
          analisado_por: ownerMember?.user_id ?? null,
        })
        .eq("id", id)
        .eq("org_id", org_id);

      if (statusErrExclusao) {
        return NextResponse.json({ error: statusErrExclusao.message }, { status: 500 });
      }

      return NextResponse.json({ ok: true, mensagem: "Grupo excluído do catálogo." });
    }

    const clean: Record<string, unknown> = {};

    for (const k of [...TEXT_FIELDS, ...NUM_FIELDS]) {
      if (!(k in dados)) continue;
      const v = dados[k];
      if (TEXT_FIELDS.includes(k as typeof TEXT_FIELDS[number]) && (typeof v === "string" || v == null)) {
        const trimOnly = ["link_fotos", "imagem_url", "descricao", "ncm", "origem", "cest", "cfop", "expedicao_override_linha"];
        clean[k] =
          v == null || v === ""
            ? null
            : k === "tamanho"
              ? normalizeTamanhoSku(v)
              : trimOnly.includes(k)
                ? String(v).trim() || null
                : toTitleCase(String(v));
      } else if (NUM_FIELDS.includes(k as typeof NUM_FIELDS[number])) {
        if (v == null || v === "") clean[k] = null;
        else if (typeof v === "number" && Number.isFinite(v)) clean[k] = v;
        else if (typeof v === "string") {
          const n = parseFloat(v.replace(",", "."));
          clean[k] = Number.isFinite(n) ? n : null;
        } else clean[k] = null;
      }
    }
    if ("detalhes_produto_json" in dados) {
      const v = dados.detalhes_produto_json;
      if (v == null || (typeof v === "object" && !Array.isArray(v))) {
        clean.detalhes_produto_json = v ?? null;
      }
    }
    // `imagens_extra` não é texto nem número — ficava fora de TEXT_FIELDS/NUM_FIELDS e por
    // isso NUNCA era aplicado no SKU mesmo com a pendência marcada "aprovado" (achado real
    // 2026-11-18: 39/39 variantes da Smooth tinham pendência de imagens_extra aprovada, mas a
    // coluna continuava null — a publicação no ML só pegava a foto de capa).
    if ("imagens_extra" in dados) {
      const v = dados.imagens_extra;
      if (v == null) {
        clean.imagens_extra = null;
      } else if (Array.isArray(v)) {
        const urls = v
          .filter((u): u is string => typeof u === "string" && (u.startsWith("http://") || u.startsWith("https://")))
          .slice(0, 7);
        clean.imagens_extra = urls.length > 0 ? urls : null;
      }
    }

    if (Object.keys(clean).length > 0) {
      const { data: skuAtual, error: updErr } = await supabaseAdmin
        .from("skus")
        .update(clean)
        .eq("id", alteracao.sku_id)
        .eq("org_id", org_id)
        .eq("fornecedor_id", alteracao.fornecedor_id)
        .select("id, sku, nome_produto, estoque_atual, estoque_minimo")
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });

      // Campo compartilhado aprovado vale pra família inteira (pai + irmãos), não só
      // pra linha da pendência — mesma regra do PATCH direto do admin.
      const compartilhados = camposCompartilhadosTocados(clean);
      if (compartilhados.length > 0) {
        await supabaseAdmin.rpc("fn_sku_propagar_campos_compartilhados", {
          p_org_id: org_id,
          p_sku_id: alteracao.sku_id,
          p_campos: compartilhados,
        });
      }

      const atualizaEstoque = "estoque_atual" in clean || "estoque_minimo" in clean;
      if (atualizaEstoque && skuAtual) {
        const atual = skuAtual.estoque_atual != null ? Number(skuAtual.estoque_atual) : null;
        const min = skuAtual.estoque_minimo != null ? Number(skuAtual.estoque_minimo) : null;
        if (min != null && atual != null && atual < min) {
          await notifyEstoqueBaixo({
            org_id,
            fornecedor_id: alteracao.fornecedor_id,
            produtos: [{ sku: skuAtual.sku ?? "", nome: skuAtual.nome_produto ?? undefined }],
          });
        }
        if ("estoque_atual" in clean && skuAtual.sku) {
          dispararSyncEstoqueFornecedorGrupo({
            orgId: org_id,
            fornecedorId: alteracao.fornecedor_id,
            grupoKey: grupoKeyFromSkuString(String(skuAtual.sku)),
          });
        }
      }
    }

    // Aplicar tabela de medidas no grupo (produto_tabela_medidas)
    const tabelaMedidas = dados.tabela_medidas as
      | { tipo_produto?: string; medidas?: Record<string, Record<string, number>>; medidas_corporais?: unknown }
      | undefined;
    if (tabelaMedidas?.medidas != null && typeof tabelaMedidas.medidas === "object") {
      const { data: skuRow } = await supabaseAdmin
        .from("skus")
        .select("sku")
        .eq("id", alteracao.sku_id)
        .single();
      const skuStr = (skuRow?.sku ?? "") as string;
      const grupoSku = (() => {
        const s = skuStr.trim().toUpperCase();
        const m = s.match(/^([A-Z]+)(\d{3})(\d{3})$/);
        return m ? `${m[1]}${m[2]}000` : s;
      })();
      const tipoProduto = typeof tabelaMedidas.tipo_produto === "string" ? tabelaMedidas.tipo_produto.trim() || "generico" : "generico";
      try {
        await upsertProdutoTabelaMedidas(
          supabaseAdmin,
          grupoSku,
          {
            tipo_produto: tipoProduto,
            medidas: tabelaMedidas.medidas as Record<string, Record<string, number>>,
            // Só mexe no bloco corporal quando a pendência o traz (pendência antiga sem
            // o campo não apaga um corporal já salvo) — mesmo contrato do upsert.
            ...("medidas_corporais" in tabelaMedidas
              ? { medidas_corporais: parseMedidasCorporaisRecord(tabelaMedidas.medidas_corporais) }
              : {}),
          },
          { org_id, fornecedor_id: alteracao.fornecedor_id }
        );
      } catch (upsertErr) {
        return NextResponse.json(
          { error: upsertErr instanceof Error ? upsertErr.message : "Erro ao salvar tabela de medidas." },
          { status: 500 }
        );
      }
    }

    const { data: member } = await supabaseAdmin
      .from("org_members")
      .select("user_id")
      .eq("org_id", org_id)
      .eq("role_base", "owner")
      .limit(1)
      .maybeSingle();
    const analisadoPor = member?.user_id ?? null;

    const { error: statusErr } = await supabaseAdmin
      .from("sku_alteracoes_pendentes")
      .update({
        status: "aprovado",
        analisado_em: new Date().toISOString(),
        analisado_por: analisadoPor,
      })
      .eq("id", id)
      .eq("org_id", org_id);

    if (statusErr) return NextResponse.json({ error: statusErr.message }, { status: 500 });

    const { data: forn } = await supabaseAdmin
      .from("org_members")
      .select("user_id")
      .eq("org_id", org_id)
      .eq("fornecedor_id", alteracao.fornecedor_id)
      .limit(1)
      .maybeSingle();
    const fornecedorUserId = forn?.user_id;

    if (fornecedorUserId) {
      await supabaseAdmin.from("notifications").insert({
        user_id: fornecedorUserId,
        tipo: "alteracao_aprovada",
        titulo: "Alterações aprovadas",
        mensagem: "Suas alterações no produto foram aprovadas e já estão em vigor.",
        metadata: { alteracao_id: id, sku_id: alteracao.sku_id },
      });
    }

    return NextResponse.json({ ok: true, mensagem: "Alterações aprovadas e aplicadas." });
  } catch (e: unknown) {
    if (e instanceof OrgAuthError) return NextResponse.json({ error: e.message }, { status: e.statusCode });
    const msg = e instanceof Error ? e.message : "Erro inesperado";
    return NextResponse.json({ error: msg }, { status: orgErrorHttpStatus(e) });
  }
}
