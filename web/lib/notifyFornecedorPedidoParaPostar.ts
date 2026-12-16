/**
 * Notifica o fornecedor (portal DropCore) de novo pedido aguardando postagem.
 * Usado após venda do seller — valor exibido é só valor_fornecedor.
 * Reforma 2026-12-07 (texto aprovado pelo Sr Stark): o caso feliz ("postar") agora é
 * detalhado — produto, quantidade, nº do pedido, seller, link direto (?destaque=) — com
 * DUAS variantes: fornecedor normal ("imprima e despache") × fornecedor do CD
 * (opera_no_cd: quem despacha é a equipe do CD, ele só garante estoque). No mesmo
 * momento, o SELLER é lembrado de emitir a NF (notifySellerEmitirNfVenda, só canal ML) —
 * sem a NF dele ninguém consegue despachar. Enriquecimento feito AQUI dentro de
 * propósito: são 10 pontos de chamada espalhados, um lugar só cobre todos.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserEmail } from "@/lib/notifyEmail";
import { notifySellerEmitirNfVenda } from "@/lib/notifySellerEmitirNfVenda";

export async function notifyFornecedorPedidoParaPostar(params: {
  org_id: string;
  fornecedor_id: string;
  pedido_id: string;
  valor_fornecedor: number;
  motivo?: "postar" | "estoque" | "bloqueado";
  motivo_bloqueio?: string | null;
}): Promise<void> {
  let memberUserId: string | null = null;

  const { data: member } = await supabaseAdmin
    .from("org_members")
    .select("user_id")
    .eq("org_id", params.org_id)
    .eq("fornecedor_id", params.fornecedor_id)
    .limit(1)
    .maybeSingle();

  memberUserId = member?.user_id ?? null;

  if (!memberUserId) {
    const { data: fallback } = await supabaseAdmin
      .from("org_members")
      .select("user_id")
      .eq("fornecedor_id", params.fornecedor_id)
      .limit(1)
      .maybeSingle();
    memberUserId = fallback?.user_id ?? null;
  }

  if (!memberUserId) return;

  const valorBRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    params.valor_fornecedor,
  );
  const ctaUrl = `https://www.dropcore.com.br/fornecedor/pedidos?destaque=${params.pedido_id}`;

  if (params.motivo === "estoque" || params.motivo === "bloqueado") {
    const { tipo, titulo, mensagem } =
      params.motivo === "estoque"
        ? {
            tipo: "pedido_pendente_estoque",
            titulo: "Pedido aguardando estoque",
            mensagem: `Pedido de ${valorBRL} importado, mas o estoque no DropCore está zerado. Reposição necessária antes do envio.`,
          }
        : {
            tipo: "pedido_bloqueado",
            titulo: "Pedido bloqueado",
            mensagem: params.motivo_bloqueio?.trim() || `Pedido de ${valorBRL} foi bloqueado e precisa de atenção.`,
          };
    // Estoque/bloqueado continuam só no painel (decisão explícita do Sr Stark, 2026-09-25).
    await supabaseAdmin.from("notifications").insert({
      user_id: memberUserId,
      tipo,
      titulo,
      mensagem,
      metadata: { pedido_id: params.pedido_id, url: ctaUrl },
    });
    return;
  }

  // Caso feliz — busca os detalhes do pedido pra mensagem deixar de ser genérica.
  const [{ data: pedido }, { data: itens }] = await Promise.all([
    supabaseAdmin
      .from("pedidos")
      .select("nome_produto, marketplace_numero, seller_id, canal_venda")
      .eq("id", params.pedido_id)
      .maybeSingle(),
    supabaseAdmin.from("pedido_itens").select("quantidade").eq("pedido_id", params.pedido_id),
  ]);
  const qtd = (itens ?? []).reduce((s, i) => s + Number(i.quantidade ?? 0), 0) || 1;
  const produto = pedido?.nome_produto?.trim() || "Produto";
  const num = pedido?.marketplace_numero ? `#${pedido.marketplace_numero}` : "";
  const canalMl = pedido?.canal_venda === "mercado_livre";
  const canalTts = pedido?.canal_venda === "tiktok_shop";

  const [{ data: sellerRow }, { data: fornRow }] = await Promise.all([
    pedido?.seller_id
      ? supabaseAdmin.from("sellers").select("nome").eq("id", pedido.seller_id).maybeSingle()
      : Promise.resolve({ data: null as { nome: string | null } | null }),
    supabaseAdmin.from("fornecedores").select("opera_no_cd").eq("id", params.fornecedor_id).maybeSingle(),
  ]);
  const sellerNome = sellerRow?.nome?.trim() || "seller";
  const operaNoCd = Boolean(fornRow?.opera_no_cd);

  const resumoVenda = `${produto} (${qtd} un) — ${valorBRL} (sua parte). Venda do seller ${sellerNome}${canalMl ? " no Mercado Livre" : canalTts ? " no TikTok Shop" : ""}.`;
  const { titulo, mensagem, ctaLabel } = operaNoCd
    ? {
        titulo: `Novo pedido do seu produto — despacho pelo CD DropCore ${num}`.trim(),
        mensagem: `${resumoVenda} Você não precisa postar nada: a equipe do CD separa e despacha assim que a etiqueta liberar${canalMl ? " (depende da nota fiscal do seller)" : ""}. Só garanta que o produto tem estoque no CD.`,
        ctaLabel: "Ver pedido",
      }
    : {
        titulo: `Novo pedido para postar ${num}`.trim(),
        mensagem: canalMl
          ? `${resumoVenda} A etiqueta de envio libera assim que o seller emitir a nota fiscal da venda — o sistema busca sozinho a cada 15 min e ela aparece no seu painel pronta pra imprimir. Despache dentro do prazo pra não derrubar a reputação da conta.`
          : canalTts
            ? `${resumoVenda} A etiqueta de envio chega sozinha no seu painel (o sistema busca a cada 15 min) — imprima e despache dentro do prazo pra não derrubar a reputação da loja.`
            : `${resumoVenda} Imprima a etiqueta no painel e despache dentro do prazo.`,
        ctaLabel: "Ver pedido e etiqueta",
      };

  await supabaseAdmin.from("notifications").insert({
    user_id: memberUserId,
    tipo: "pedido_para_postar",
    titulo,
    mensagem,
    metadata: { pedido_id: params.pedido_id, url: ctaUrl },
  });

  await notifyUserEmail({
    userId: memberUserId,
    subject: `📦 ${titulo}`,
    titulo,
    mensagem,
    ctaUrl,
    ctaLabel,
  });

  // Par do aviso: seller é lembrado NA HORA de emitir a NF (só venda ML — é ela que trava
  // a etiqueta). Nunca derruba o fluxo (engolido lá dentro).
  if (canalMl && pedido?.seller_id) {
    await notifySellerEmitirNfVenda({
      seller_id: pedido.seller_id,
      pedido_id: params.pedido_id,
      marketplace_numero: pedido.marketplace_numero ?? null,
      nome_produto: pedido.nome_produto ?? null,
      quantidade: qtd,
    });
  }
}
