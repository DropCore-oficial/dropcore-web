/**
 * Cria notificação de estoque baixo para o FORNECEDOR (quem repõe).
 * Usado quando estoque_atual < estoque_minimo (ao editar produto ou ao debitar via pedido).
 *
 * Decisão Sr Stark 2026-12-17: seller NÃO recebe este alerta — o estoque não é dele e
 * ele não tem o que repor ("não existe isso"). A versão antiga notificava sellers via
 * org_members.seller_id, que tem 0 vínculos (mesmo bug do WhatsApp mudo de 2026-12-08),
 * então na prática o seller nunca recebeu mesmo — a remoção só torna isso intencional.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";

type ProdutoAbaixo = { sku: string; nome?: string };

export async function notifyEstoqueBaixo(params: {
  org_id: string;
  fornecedor_id: string;
  produtos: ProdutoAbaixo[];
}): Promise<void> {
  const { org_id, fornecedor_id, produtos } = params;
  if (produtos.length === 0) return;

  const qtd = produtos.length;
  const titulo = qtd === 1 ? "Estoque abaixo do mínimo" : `${qtd} produtos com estoque abaixo do mínimo`;
  const mensagemForn =
    qtd === 1
      ? `${produtos[0].nome ?? produtos[0].sku} está com estoque abaixo do mínimo. Reponha para evitar rupturas.`
      : `${qtd} produtos estão com estoque abaixo do mínimo. Verifique e reponha.`;

  const toInsert: { user_id: string; titulo: string; mensagem: string }[] = [];

  const { data: fornMember } = await supabaseAdmin
    .from("org_members")
    .select("user_id")
    .eq("org_id", org_id)
    .eq("fornecedor_id", fornecedor_id)
    .limit(1)
    .maybeSingle();
  if (fornMember?.user_id) {
    toInsert.push({ user_id: fornMember.user_id, titulo, mensagem: mensagemForn });
  }

  if (toInsert.length === 0) return;

  await supabaseAdmin.from("notifications").insert(
    toInsert.map((r) => ({
      user_id: r.user_id,
      tipo: "estoque_baixo",
      titulo: r.titulo,
      mensagem: r.mensagem,
      metadata: {},
    }))
  );
}
