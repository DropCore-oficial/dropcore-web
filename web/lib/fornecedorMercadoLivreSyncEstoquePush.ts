/**
 * Push DIRETO de estoque DropCore→Mercado Livre do PRÓPRIO FORNECEDOR — fecha o gap que o
 * pull (fornecedorMercadoLivreSyncEstoque.ts) não cobre: até aqui, quando o seller vendia um
 * SKU, a baixa só era empurrada pro ML do seller (sellerMercadoLivreSyncEstoque.ts), nunca
 * pro próprio anúncio ML do fornecedor. Se o fornecedor vende o mesmo SKU direto no próprio
 * anúncio, ficava uma janela de overselling até o próximo pull
 * (até 5min, ou o webhook do fornecedor perceber a venda dele mesmo).
 *
 * Usa o vínculo sku↔anúncio em `fornecedor_mercadolivre_sku_map`, repopulado a cada rodada
 * do pull — não tenta resync on-miss (diferente de sellerMercadoLivreSyncEstoque.ts): aqui o
 * mapa já é atualizado a cada 5min/webhook pelo próprio pull, então um SKU sem entrada no
 * mapa é tratado como "sem correspondência agora" e se autocorrige no próximo ciclo.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { mlAtualizarEstoque, type MercadoLivreEstoqueAtualizacao } from "@/lib/mercadoLivreApiClient";
import { getValidMercadoLivreAccessTokenFornecedor } from "@/lib/mercadoLivreApiClientFornecedor";
import { estoqueDisponivelParaVenda, aplicarEstoqueSegurancaMl } from "@/lib/skuGrupoEstoqueCalculo";
import { notifyAdminsFornecedorMlPushFalha } from "@/lib/notifyAdminsFornecedorMlPushFalha";

const API_PAUSE_MS = 220;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type LinhaMapaSku = { sku: string; ml_item_id: string; ml_variation_id: number };

export type PushFornecedorMercadoLivreResult = {
  conectado: boolean;
  itens_atualizados: number;
  falhas: number;
};

const VAZIO: PushFornecedorMercadoLivreResult = { conectado: false, itens_atualizados: 0, falhas: 0 };

/** Empurra o saldo disponível pros anúncios do ML do fornecedor vinculados a esses SKUs.
 * Silenciosamente não faz nada se o fornecedor não tiver ML conectado ou nenhum SKU
 * mapeado — não é erro, é o caso normal de fornecedor sem ML ou sem anúncio desse SKU. */
export async function pushEstoqueToFornecedorMercadoLivre(opts: {
  orgId: string;
  fornecedorId: string;
  skuCodes: string[];
  /** Saldo já calculado por quem chama (evita reconsultar `skus`) — chave = SKU em upper-case. */
  saldoOverrides?: Map<string, number>;
}): Promise<PushFornecedorMercadoLivreResult> {
  const codes = [...new Set(opts.skuCodes.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  if (codes.length === 0) return VAZIO;

  const ctx = await getValidMercadoLivreAccessTokenFornecedor(opts.fornecedorId);
  if (!ctx) return VAZIO;

  const { data: mapRows, error: mapErr } = await supabaseAdmin.rpc("fn_fornecedor_mercadolivre_sku_map_get", {
    p_fornecedor_id: opts.fornecedorId,
    p_skus: codes,
  });
  if (mapErr) {
    console.error("[pushEstoqueToFornecedorMercadoLivre] sku_map_get:", opts.fornecedorId, mapErr.message);
    return { conectado: true, itens_atualizados: 0, falhas: 0 };
  }
  const linhas = (mapRows ?? []) as LinhaMapaSku[];
  if (linhas.length === 0) return { conectado: true, itens_atualizados: 0, falhas: 0 };

  const saldoPorSku = new Map(opts.saldoOverrides ?? []);
  const faltando = codes.filter((c) => !saldoPorSku.has(c));
  if (faltando.length > 0) {
    const { data: skuRows } = await supabaseAdmin
      .from("skus")
      .select("sku, estoque_atual, estoque_reservado")
      .eq("org_id", opts.orgId)
      .eq("fornecedor_id", opts.fornecedorId)
      .in("sku", faltando);
    for (const row of skuRows ?? []) {
      const sku = String((row as { sku?: string }).sku ?? "").toUpperCase();
      if (!sku) continue;
      saldoPorSku.set(
        sku,
        estoqueDisponivelParaVenda(
          (row as { estoque_atual?: unknown }).estoque_atual,
          (row as { estoque_reservado?: unknown }).estoque_reservado
        )
      );
    }
  }

  // Mesmo sku pode estar em >1 anúncio (produto republicado) — agrupa por item_id pra
  // mandar 1 PUT por anúncio, cada um com o MESMO saldo final (é o mesmo estoque físico).
  const porItem = new Map<string, MercadoLivreEstoqueAtualizacao[]>();
  for (const linha of linhas) {
    const sku = linha.sku.toUpperCase();
    const saldoReal = saldoPorSku.get(sku);
    if (saldoReal == null) continue;
    const saldo = aplicarEstoqueSegurancaMl(saldoReal);
    const lista = porItem.get(linha.ml_item_id) ?? [];
    lista.push({ variationId: Number(linha.ml_variation_id ?? 0), availableQuantity: saldo });
    porItem.set(linha.ml_item_id, lista);
  }

  const result: PushFornecedorMercadoLivreResult = { conectado: true, itens_atualizados: 0, falhas: 0 };
  const itens = [...porItem.entries()];
  let ultimoErro: string | null = null;
  // Sequencial com pausa entre chamadas (não dispara tudo de uma vez pro ML) — se o mesmo
  // SKU estiver em muitos anúncios, erro em 1 não trava os demais.
  for (let i = 0; i < itens.length; i++) {
    const [itemId, atualizacoes] = itens[i]!;
    try {
      const r = await mlAtualizarEstoque(itemId, atualizacoes, ctx);
      if (r.ok) {
        result.itens_atualizados += 1;
      } else {
        result.falhas += 1;
        ultimoErro = r.erro;
        console.error("[pushEstoqueToFornecedorMercadoLivre]", opts.fornecedorId, itemId, r.erro);
      }
    } catch (e: unknown) {
      result.falhas += 1;
      ultimoErro = e instanceof Error ? e.message : String(e);
      console.error("[pushEstoqueToFornecedorMercadoLivre]", opts.fornecedorId, itemId, e);
    }
    if (i + 1 < itens.length) await sleep(API_PAUSE_MS);
  }

  if (itens.length > 0) {
    await registrarResultadoERalertarSeNecessario({
      orgId: opts.orgId,
      fornecedorId: opts.fornecedorId,
      falhouTudo: result.itens_atualizados === 0 && result.falhas > 0,
      ultimoErro,
    });
  }

  return result;
}

const LIMITE_FALHAS_CONSECUTIVAS_ALERTA = 3;
const JANELA_DEDUP_ALERTA_HORAS = 2;

/** Rodada inteira sem nenhum sucesso é o sinal de bloqueio sistêmico (conta/app do próprio
 * fornecedor no ML) — diferente de falha pontual de 1 item (ex.: "not_modifiable"), que
 * convive com sucesso nos outros itens da mesma rodada e não deve gerar alarme. Achado real
 * 2026-11-28 (DJULIOS): esse push nunca tinha alerta nenhum, só console.error — ficou dias
 * 100% quebrado (permissão do app virou só-Leitura) sem ninguém saber. */
async function registrarResultadoERalertarSeNecessario(params: {
  orgId: string;
  fornecedorId: string;
  falhouTudo: boolean;
  ultimoErro: string | null;
}): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin.rpc("fn_fornecedor_mercadolivre_push_falha_registrar", {
      p_fornecedor_id: params.fornecedorId,
      p_org_id: params.orgId,
      p_falhou: params.falhouTudo,
      p_erro: params.ultimoErro,
    });
    if (error) {
      console.error("[registrarResultadoERalertarSeNecessario] rpc:", params.fornecedorId, error.message);
      return;
    }
    const row = Array.isArray(data) ? data[0] : data;
    const falhasConsecutivas = Number((row as { falhas_consecutivas?: number } | undefined)?.falhas_consecutivas ?? 0);
    const ultimoAlertaEm = (row as { ultimo_alerta_em?: string | null } | undefined)?.ultimo_alerta_em ?? null;

    if (falhasConsecutivas < LIMITE_FALHAS_CONSECUTIVAS_ALERTA) return;

    const dedupOk =
      !ultimoAlertaEm ||
      Date.now() - new Date(ultimoAlertaEm).getTime() > JANELA_DEDUP_ALERTA_HORAS * 60 * 60 * 1000;
    if (!dedupOk) return;

    const { data: fornecedorRow } = await supabaseAdmin
      .from("fornecedores")
      .select("nome")
      .eq("id", params.fornecedorId)
      .maybeSingle();

    await notifyAdminsFornecedorMlPushFalha({
      org_id: params.orgId,
      fornecedor_id: params.fornecedorId,
      fornecedor_nome: (fornecedorRow as { nome?: string } | null)?.nome ?? null,
      falhas_consecutivas: falhasConsecutivas,
      ultimo_erro: params.ultimoErro,
    });

    await supabaseAdmin.rpc("fn_fornecedor_mercadolivre_push_alerta_marcar", {
      p_fornecedor_id: params.fornecedorId,
      p_org_id: params.orgId,
    });
  } catch (e: unknown) {
    console.error("[registrarResultadoERalertarSeNecessario]", params.fornecedorId, e);
  }
}
