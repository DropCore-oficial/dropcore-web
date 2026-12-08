/**
 * Lembrete pro SELLER emitir a nota fiscal NA HORA da venda ML (sino + e-mail) — par do
 * aviso "pedido para postar" do fornecedor (2026-12-07): sem a NF do seller o ML não
 * libera a etiqueta, nem fornecedor nem CD conseguem despachar e o ML pode cancelar.
 * 2ª camada continua sendo o alerta das 9h (notifySellerNotaFiscalPendente) se ele
 * enrolar. Chamado por notifyFornecedorPedidoParaPostar (caso feliz, canal ML) — falha
 * aqui nunca derruba o fluxo do pedido.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserEmail } from "@/lib/notifyEmail";

export async function notifySellerEmitirNfVenda(params: {
  seller_id: string;
  pedido_id: string;
  marketplace_numero: string | null;
  nome_produto: string | null;
  quantidade: number;
}): Promise<void> {
  try {
    const { data: seller } = await supabaseAdmin
      .from("sellers")
      .select("user_id")
      .eq("id", params.seller_id)
      .maybeSingle();
    const userId = (seller?.user_id as string | null) ?? null;
    if (!userId) return;

    const num = params.marketplace_numero ? `#${params.marketplace_numero}` : "";
    const produto = params.nome_produto?.trim() || "Produto";
    const titulo = "Venda feita! Emita a nota fiscal pra liberar o envio";
    const mensagem = `Pedido ${num} — ${produto} (${params.quantidade} un). O Mercado Livre só libera a etiqueta de envio depois que você emitir a nota fiscal desta venda. Sem a NF, o despacho não acontece, o prazo estoura e o ML pode até cancelar a venda. Emita agora na sua conta do Mercado Livre (Vendas → este pedido → Emitir NF-e) — leva 1 minuto e o envio destrava sozinho.`;
    const ctaUrl = `https://www.dropcore.com.br/seller/pedidos?destaque=${params.pedido_id}`;

    await supabaseAdmin.from("notifications").insert({
      user_id: userId,
      tipo: "emitir_nf_venda",
      titulo,
      mensagem,
      metadata: { pedido_id: params.pedido_id, url: ctaUrl },
    });

    await notifyUserEmail({
      userId,
      subject: `🧾 ${titulo} — ${num}`,
      titulo,
      mensagem,
      ctaUrl,
      ctaLabel: "Acompanhar pedido",
    });
  } catch (e: unknown) {
    console.error("[emitir-nf-venda] falha (fluxo principal não afetado):", e);
  }
}
