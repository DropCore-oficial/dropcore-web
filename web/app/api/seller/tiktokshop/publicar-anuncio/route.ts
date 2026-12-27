/**
 * POST /api/seller/tiktokshop/publicar-anuncio — publica no TikTok Shop, com 1 clique,
 * o produto do catálogo de um fornecedor conectado. Espelho do publicar do ML
 * (`/api/seller/mercadolivre/publicar-anuncio`), com as diferenças do modelo TikTok:
 * - UM produto com N variantes (skus + sales_attributes Cor/Tamanho em texto livre) —
 *   não existe o "pai com filhos" do ML.
 * - Categoria é RECOMENDADA pela própria TikTok a partir do título (sem aba de cadastro
 *   por fornecedor, diferente do ML).
 * - Toda imagem precisa subir pro acervo do TikTok antes (uri) — URL externa não vale.
 * - O produto nasce "Em análise" no TikTok (auditoria deles) antes de ir ao ar.
 * O vínculo SKU↔produto é gravado no sku map na hora — anúncio criado por aqui já nasce
 * com estoque sincronizado (a causa-raiz das divergências achadas ao vivo em 26/12 era
 * justamente anúncio criado à mão com estoque digitado).
 */
import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getSellerFromToken } from "@/lib/sellerSessionAuth";
import {
  getValidTiktokShopAccessToken,
  ttsRecomendarCategoriaId,
  ttsUploadImagemProduto,
  ttsCriarProduto,
  ttsBuscarWarehouseVendaId,
  ttsUploadImagemBytes,
  type TtsNovoProdutoSku,
} from "@/lib/tiktokShopApiClient";
import { sellerCustoTotalPagoUnitario } from "@/lib/sellerCustoTotalPago";
import { aplicarEstoqueSegurancaMl } from "@/lib/skuGrupoEstoqueCalculo";
import { calcularPrecoAncora } from "@/lib/margemCalculo";
import { grupoKeyFromSku, resolverDetalhesProdutoJson } from "@/lib/detalhesProdutoJson";
import { extrairTabelaMedidas, gerarTabelaMedidasPng } from "@/lib/tiktokShopTabelaMedidasImagem";
import { PESO_KG_MIN_PLAUSIVEL, PESO_KG_MAX_PLAUSIVEL } from "@/lib/skuPesoPlausivel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Upload de até ~9 fotos principais + 1 por cor antes do create — folga acima dos 60s do ML.
export const maxDuration = 120;

/** Mesmo racional do ML (2,5x o custo — ver MULTIPLICADOR_PRECO_ANCORA_ML): preço âncora
 * com margem pra promoção; o seller ajusta depois no Seller Center se quiser. */
const MULTIPLICADOR_PRECO_ANCORA_TIKTOK = 150;

/** Limites do título de produto do TikTok (doc create product). */
const TITULO_MIN = 25;
const TITULO_MAX = 255;

type SkuRow = {
  sku: string;
  nome_produto: string | null;
  cor: string | null;
  tamanho: string | null;
  estoque_atual: number | null;
  custo_base: number | null;
  custo_dropcore: number | null;
  imagem_url: string | null;
  imagens_extra: string[] | null;
  descricao: string | null;
  fornecedor_id: string;
  peso_kg: number | null;
  comprimento_cm: number | null;
  largura_cm: number | null;
  altura_cm: number | null;
  detalhes_produto_json: unknown;
};

function escapeHtml(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export async function POST(req: Request) {
  const seller = await getSellerFromToken(req);
  if (!seller) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as { sku?: string };
  const skuClicado = body.sku?.trim().toUpperCase();
  if (!skuClicado) {
    return NextResponse.json({ error: "sku é obrigatório." }, { status: 400 });
  }

  const grupoKey = grupoKeyFromSku(skuClicado);
  const grupoPrefixo = grupoKey.slice(0, -3);

  const { data: linhasGrupo } = await supabaseAdmin
    .from("skus")
    .select(
      "sku, nome_produto, cor, tamanho, estoque_atual, custo_base, custo_dropcore, imagem_url, imagens_extra, descricao, fornecedor_id, peso_kg, comprimento_cm, largura_cm, altura_cm, detalhes_produto_json"
    )
    .eq("org_id", seller.org_id)
    .ilike("sku", `${grupoPrefixo}%`)
    .ilike("status", "ativo")
    .returns<SkuRow[]>();
  if (!linhasGrupo || linhasGrupo.length === 0) {
    return NextResponse.json({ error: "Produto não encontrado no seu catálogo." }, { status: 404 });
  }

  const pai = linhasGrupo.find((r) => r.sku === grupoKey) ?? null;
  const filhos = linhasGrupo.filter((r) => r.sku !== grupoKey);
  const base = pai ?? linhasGrupo[0];

  const ctx = await getValidTiktokShopAccessToken(seller.id);
  if (!ctx) {
    return NextResponse.json({ error: "Conecte sua conta do TikTok Shop antes de publicar." }, { status: 422 });
  }

  // Mesmo filtro do ML: variante com estoque acima da trava + foto + custo. A trava aqui
  // é a mesma da sincronização (aplicarEstoqueSegurancaMl) — nunca publica o que o sync
  // zeraria logo em seguida.
  const candidatas = (filhos.length > 0 ? filhos : [base]).filter((r) => {
    const estoque = aplicarEstoqueSegurancaMl(Number(r.estoque_atual ?? 0));
    const custo = sellerCustoTotalPagoUnitario(r.custo_base, r.custo_dropcore);
    return estoque > 0 && Boolean(r.imagem_url?.trim()) && Boolean(custo && custo > 0);
  });
  if (candidatas.length === 0) {
    return NextResponse.json(
      { error: "Nenhuma variante deste produto tem estoque acima da margem de segurança + foto + custo ao mesmo tempo — não há o que publicar." },
      { status: 422 }
    );
  }

  // Já tem vínculo no TikTok? Não duplica — o modelo é 1 produto por grupo; se algum SKU
  // já está mapeado (publicado por aqui antes OU anúncio manual do seller), criar outro
  // produto geraria anúncio duplicado e briga de sync.
  const { data: mapData } = await supabaseAdmin.rpc("fn_seller_tiktokshop_sku_map_por_skus", {
    p_seller_id: seller.id,
    p_skus: candidatas.map((r) => r.sku),
  });
  const jaMapeados = (mapData ?? []) as Array<{ sku: string }>;
  if (jaMapeados.length > 0) {
    return NextResponse.json(
      {
        error: `Este produto já tem anúncio vinculado no TikTok Shop (${[...new Set(jaMapeados.map((m) => m.sku))].slice(0, 5).join(", ")}${jaMapeados.length > 5 ? "…" : ""}). Gerencie o anúncio existente no Seller Center — publicar de novo criaria duplicado.`,
      },
      { status: 409 }
    );
  }

  const tituloBase = (pai?.nome_produto ?? base.nome_produto ?? skuClicado).trim() || skuClicado;
  let titulo = tituloBase;
  if (titulo.length < TITULO_MIN) titulo = `${titulo} - ${grupoKey}`;
  titulo = titulo.slice(0, TITULO_MAX);

  const categoria = await ttsRecomendarCategoriaId(titulo, ctx);
  if (!categoria) {
    return NextResponse.json(
      { error: "O TikTok não conseguiu recomendar uma categoria pra esse título de produto. Ajuste o nome do produto no cadastro e tente de novo." },
      { status: 422 }
    );
  }

  const warehouseId = await ttsBuscarWarehouseVendaId(ctx);

  // Fotos principais: foto do pai/base + extras, sem repetir, máx. 9 (limite do TikTok).
  // Cache de upload por URL — a mesma foto usada como principal e como foto da cor sobe
  // uma vez só.
  const uploadCache = new Map<string, string>();
  async function uploadComCache(url: string): Promise<string | null> {
    const limpa = url.trim();
    if (!limpa) return null;
    const cacheada = uploadCache.get(limpa);
    if (cacheada) return cacheada;
    const r = await ttsUploadImagemProduto(limpa, ctx!);
    if (!r.ok) {
      console.error("[tiktokshop publicar-anuncio] upload de imagem falhou:", limpa.slice(0, 120), r.erro);
      return null;
    }
    uploadCache.set(limpa, r.uri);
    return r.uri;
  }

  const urlsPrincipais = [
    ...new Set(
      [base.imagem_url, ...(base.imagens_extra ?? []), ...candidatas.map((r) => r.imagem_url)]
        .map((u) => u?.trim() ?? "")
        .filter(Boolean)
    ),
  ].slice(0, 9);
  const imagensUri: string[] = [];
  for (const url of urlsPrincipais) {
    const uri = await uploadComCache(url);
    if (uri) imagensUri.push(uri);
  }
  if (imagensUri.length === 0) {
    return NextResponse.json(
      { error: "Nenhuma foto do produto pôde ser enviada pro TikTok — confira as imagens do cadastro." },
      { status: 502 }
    );
  }

  // Variantes: Cor/Tamanho em texto livre. TODAS as variantes do mesmo produto precisam
  // ter a MESMA estrutura de atributos — quem não tiver um campo que as outras têm fica
  // de fora (ignorada com motivo), não derruba o grupo inteiro.
  const algumaTemCor = candidatas.some((r) => Boolean(r.cor?.trim()));
  const algumaTemTamanho = candidatas.some((r) => Boolean(r.tamanho?.trim()));
  const publicaveis: Array<{ row: SkuRow; atributos: Array<{ nome: string; valor: string }> }> = [];
  const ignoradas: { sku: string; motivo: string }[] = [];
  // Combinação Cor+Tamanho repetida derruba o produto INTEIRO no TikTok ("Resource
  // Already Exists" — caso real CONKIT002005 × 002011, 27/12: mesma "Caramelo e Amarelo
  // ÚNICO" duas vezes no cadastro). Publica a 1ª e ignora a repetida com aviso, em vez
  // de falhar tudo.
  const comboVisto = new Map<string, string>();
  for (const r of candidatas) {
    const atributos: Array<{ nome: string; valor: string }> = [];
    if (algumaTemCor) {
      const cor = r.cor?.trim();
      if (!cor) {
        ignoradas.push({ sku: r.sku, motivo: "sem cor cadastrada (as outras variantes têm cor)" });
        continue;
      }
      atributos.push({ nome: "Cor", valor: cor });
    }
    if (algumaTemTamanho) {
      const tamanho = r.tamanho?.trim();
      if (!tamanho) {
        ignoradas.push({ sku: r.sku, motivo: "sem tamanho cadastrado (as outras variantes têm tamanho)" });
        continue;
      }
      atributos.push({ nome: "Tamanho", valor: tamanho });
    }
    const combo = atributos.map((a) => `${a.nome}=${a.valor.toUpperCase()}`).join("|");
    const skuOriginal = comboVisto.get(combo);
    if (skuOriginal) {
      ignoradas.push({
        sku: r.sku,
        motivo: `combinação de cor/tamanho repetida com ${skuOriginal} — o TikTok exige combinação única; corrija a cor desse SKU no cadastro`,
      });
      continue;
    }
    comboVisto.set(combo, r.sku);
    publicaveis.push({ row: r, atributos });
  }
  if (publicaveis.length === 0) {
    return NextResponse.json({ error: "Nenhuma variante ficou publicável.", ignoradas }, { status: 422 });
  }

  // Descrição: texto livre do fornecedor (mesma decisão do ML: campo único, do pai) em
  // parágrafos HTML + garantia fixa de 7 dias.
  const descricaoTexto = (base.descricao?.trim() || tituloBase).trim();
  const descricaoHtml =
    descricaoTexto
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => `<p>${escapeHtml(l)}</p>`)
      .join("") + "<p>Garantia do vendedor: 7 dias</p>";

  // Tabela de medidas em IMAGEM — exigência do TikTok em vestuário ("size chart image is
  // empty", erro real da 1ª tentativa 2026-12-27). Gerada automaticamente das medidas que
  // o fornecedor já cadastrou (corporais ou da peça) — nada novo é pedido a ninguém.
  let sizeChartUri: string | null = null;
  const detalhes = resolverDetalhesProdutoJson(pai?.detalhes_produto_json, base.detalhes_produto_json);
  const tabelaMedidas = extrairTabelaMedidas((detalhes as { medidas?: unknown } | null)?.medidas);
  if (tabelaMedidas) {
    try {
      const png = await gerarTabelaMedidasPng(tabelaMedidas);
      const up = await ttsUploadImagemBytes(png, "image/png", "SIZE_CHART_IMAGE", ctx);
      if (up.ok) sizeChartUri = up.uri;
      else console.error("[tiktokshop publicar-anuncio] upload tabela de medidas:", grupoKey, up.erro);
    } catch (e: unknown) {
      console.error("[tiktokshop publicar-anuncio] gerar tabela de medidas:", grupoKey, e);
    }
  }

  const skusPayload: TtsNovoProdutoSku[] = [];
  for (const { row, atributos } of publicaveis) {
    const custoTotal = sellerCustoTotalPagoUnitario(row.custo_base, row.custo_dropcore)!;
    const imagemUri = row.imagem_url ? await uploadComCache(row.imagem_url) : null;
    skusPayload.push({
      sellerSku: row.sku,
      precoBrl: calcularPrecoAncora(custoTotal, MULTIPLICADOR_PRECO_ANCORA_TIKTOK),
      quantidade: Math.floor(aplicarEstoqueSegurancaMl(Number(row.estoque_atual ?? 0))),
      atributosVenda: atributos,
      imagemUri,
    });
  }

  // Peso implausível (grama digitada na coluna de quilo — caso real Consenso 2026-12-27:
  // 250/500 "kg") nunca vai cru pro TikTok: ele recusa acima de 30 kg com erro em inglês.
  // Fora da faixa plausível, publica SEM peso e avisa no resultado — melhor anúncio sem
  // peso (TikTok usa o padrão da loja) do que publicação travada ou frete absurdo.
  const pesoPlausivel =
    base.peso_kg != null && base.peso_kg >= PESO_KG_MIN_PLAUSIVEL && base.peso_kg <= PESO_KG_MAX_PLAUSIVEL;
  const avisoPeso = !pesoPlausivel && base.peso_kg != null
    ? ` Atenção: o peso cadastrado (${base.peso_kg} kg) parece errado (grama no lugar de quilo?) e NÃO foi enviado — corrija o cadastro do produto.`
    : "";

  const resultado = await ttsCriarProduto(
    {
      titulo,
      descricaoHtml,
      categoryId: categoria.id,
      imagensUri,
      skus: skusPayload,
      warehouseId,
      pesoKg: pesoPlausivel ? base.peso_kg : null,
      dimensoesCm: { comprimento: base.comprimento_cm, largura: base.largura_cm, altura: base.altura_cm },
      sizeChartUri,
    },
    ctx
  );
  if (!resultado.ok) {
    // Categoria de vestuário exige a tabela e o produto não tem medida nenhuma
    // cadastrada — mensagem acionável em vez do inglês cru da API.
    if (/size\s*chart/i.test(resultado.erro) && !sizeChartUri) {
      return NextResponse.json(
        {
          error:
            "O TikTok exige tabela de medidas nessa categoria e esse produto não tem nenhuma medida cadastrada (nem corporal, nem da peça). Peça ao fornecedor pra preencher as medidas no cadastro do produto e tente de novo.",
          ignoradas,
        },
        { status: 422 }
      );
    }
    return NextResponse.json({ error: `TikTok Shop recusou: ${resultado.erro}`, ignoradas }, { status: 502 });
  }

  // Vínculo gravado NA HORA — é isso que faz o anúncio nascer sincronizado (estoque de
  // venda/reposição passa a alcançá-lo sem esperar o re-scan do catálogo).
  const linhasMapa = resultado.skus
    .filter((s) => s.seller_sku)
    .map((s) => ({ sku: s.seller_sku!, tts_product_id: resultado.productId, tts_sku_id: s.id }));
  if (linhasMapa.length > 0) {
    const { error: mapErr } = await supabaseAdmin.rpc("fn_seller_tiktokshop_sku_map_upsert_lote", {
      p_seller_id: seller.id,
      p_linhas: linhasMapa,
    });
    if (mapErr) console.error("[tiktokshop publicar-anuncio] sku_map_upsert_lote:", resultado.productId, mapErr.message);
  }

  return NextResponse.json({
    ok: true,
    tts_product_id: resultado.productId,
    categoria: { id: categoria.id, nome: categoria.nome },
    publicadas: publicaveis.map(({ row }) => ({ sku: row.sku })),
    ignoradas,
    aviso: `O anúncio foi enviado e fica "Em análise" no TikTok antes de ir ao ar — acompanhe no Seller Center.${avisoPeso}`,
  });
}
