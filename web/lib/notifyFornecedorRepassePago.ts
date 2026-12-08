/**
 * Relatório de repasse pago via WhatsApp pro fornecedor (template `dropcore_repasse_pago`,
 * 14 variáveis — texto aprovado pelo Sr Stark em 2026-12-07). Dispara NA HORA em que o
 * admin marca o repasse como pago (gancho em marcar-pago/route.ts), junto do sino que já
 * existia. Regras:
 * - Só valores do fornecedor (valor_fornecedor/fulfillment) — a taxa DropCore NUNCA aparece
 *   (regra inegociável 2).
 * - 📈 compara VENDAS brutas com o ciclo anterior (não o valor pago, que mistura desconto
 *   e enganaria em semana de devolução).
 * - GUARDA DE CONSISTÊNCIA: o detalhamento é recalculado aqui; se bruto − fulfillment −
 *   devoluções não bater (±R$ 0,05) com o valor_total realmente pago, cai pro fallback
 *   resumido via `dropcore_alerta` (já APPROVED) — nunca mostrar conta que não fecha.
 * - Falha aqui nunca derruba o fluxo de marcar pago (tudo engolido).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";
import { notifyUserEmail } from "@/lib/notifyEmail";
import { semPedidosDeTeste } from "@/lib/pedidoTesteFilter";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const LANG = "pt_BR";

function primeiroNomeCapitalizado(nomeCompleto: string): string {
  const primeiro = nomeCompleto.trim().split(/\s+/)[0] || "";
  return primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase();
}

function ddmm(d: Date): string {
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** "01/12 a 07/12" — semana de vendas é a anterior à segunda-feira do ciclo de pagamento. */
function labelCicloVendas(cicloYmd: string): string {
  const segunda = new Date(`${cicloYmd}T00:00:00Z`);
  const inicio = new Date(segunda);
  inicio.setUTCDate(inicio.getUTCDate() - 7);
  const fim = new Date(segunda);
  fim.setUTCDate(fim.getUTCDate() - 1);
  return `${ddmm(inicio)} a ${ddmm(fim)}`;
}

function cicloVizinho(cicloYmd: string, dias: number): string {
  const d = new Date(`${cicloYmd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

type LedgerRow = { pedido_id: string | null; valor_fornecedor: number; valor_fulfillment_dropcore: number | null };

async function vendasDoCiclo(orgId: string, fornecedorId: string, cicloYmd: string) {
  // Só linha PAGA: o ciclo pode ter linha bloqueada/cancelada/em devolução que não entra
  // no valor pago — contar essas fazia a guarda nunca fechar pra fornecedor com volume
  // (DJULIOS caía sempre no fallback resumido) e inflava as "vendas brutas" do relatório.
  const { data } = await supabaseAdmin
    .from("financial_ledger")
    .select("pedido_id, valor_fornecedor, valor_fulfillment_dropcore")
    .eq("org_id", orgId)
    .eq("fornecedor_id", fornecedorId)
    .eq("ciclo_repasse", cicloYmd)
    .eq("status", "PAGO")
    .in("tipo", ["BLOQUEIO", "VENDA"]);
  const rows = (await semPedidosDeTeste((data ?? []) as LedgerRow[])) as LedgerRow[];
  const bruto = rows.reduce((s, r) => s + Number(r.valor_fornecedor ?? 0), 0);
  const fulfillment = rows.reduce((s, r) => s + Number(r.valor_fulfillment_dropcore ?? 0), 0);
  return { qtd: rows.length, bruto, fulfillment };
}

export async function notifyFornecedorRepassePago(params: {
  org_id: string;
  fornecedor_id: string;
  user_id: string;
  ciclo_repasse: string;
  valor_pago: number;
  repasse_criado_em: string;
}): Promise<void> {
  try {
    const { org_id, fornecedor_id, user_id, ciclo_repasse, valor_pago } = params;

    const { data: forn } = await supabaseAdmin
      .from("fornecedores")
      .select("nome, nome_banco, conta")
      .eq("id", fornecedor_id)
      .maybeSingle();
    const nome = primeiroNomeCapitalizado(forn?.nome || "Fornecedor");
    const contaDigitos = (forn?.conta ?? "").replace(/\D/g, "");
    const contaLabel =
      forn?.nome_banco && contaDigitos.length >= 4
        ? `${forn.nome_banco.trim()} •••${contaDigitos.slice(-4)}`
        : "sua conta cadastrada";

    const atual = await vendasDoCiclo(org_id, fornecedor_id, ciclo_repasse);
    const anterior = await vendasDoCiclo(org_id, fornecedor_id, cicloVizinho(ciclo_repasse, -7));

    // Devoluções descontadas NESTE repasse: aplicadas na mesma rodada que criou a linha do
    // repasse (descontado_em ≈ criado_em do repasse — janela de ±24h cobre a rodada).
    const criadoMs = new Date(params.repasse_criado_em).getTime();
    const jan = 24 * 60 * 60 * 1000;
    const { data: descontadosRaw } = await supabaseAdmin
      .from("financial_debito_descontar")
      .select("pedido_id, valor_fornecedor, descontado_em")
      .eq("org_id", org_id)
      .eq("fornecedor_id", fornecedor_id)
      .eq("descontado", true)
      .gte("descontado_em", new Date(criadoMs - jan).toISOString())
      .lte("descontado_em", new Date(criadoMs + jan).toISOString());
    const descontados = (descontadosRaw ?? []).map((d) => Number(d.valor_fornecedor ?? 0));
    const devQtd = descontados.length;
    const devValor = descontados.reduce((s, v) => s + v, 0);

    // GUARDA: a conta mostrada tem que fechar com o que foi pago de verdade.
    const esperado = atual.bruto - atual.fulfillment - devValor;
    if (Math.abs(esperado - valor_pago) > 0.05 || atual.qtd === 0) {
      const resumoCurto = `💰 Seu repasse DropCore do ciclo ${labelCicloVendas(ciclo_repasse)} foi PAGO: ${BRL.format(valor_pago)}. Extrato completo no painel`;
      await notifyUserEmail({
        userId: user_id,
        subject: `💰 Repasse pago — ${BRL.format(valor_pago)}`,
        titulo: `Repasse pago — ciclo ${labelCicloVendas(ciclo_repasse)}`,
        mensagem: resumoCurto,
        ctaUrl: "https://www.dropcore.com.br/fornecedor/dashboard",
        ctaLabel: "Ver extrato completo",
        tipo: "repasse_pago",
      });
      await notifyUserWhatsApp({
        userId: user_id,
        tipo: "repasse_pago",
        templateName: "dropcore_alerta",
        languageCode: LANG,
        bodyParams: [resumoCurto],
      });
      return;
    }

    // Pendências futuras: débitos ainda não descontados + disputas em análise + acumulado.
    const { data: pendentesRaw } = await supabaseAdmin
      .from("financial_debito_descontar")
      .select("valor_fornecedor")
      .eq("org_id", org_id)
      .eq("fornecedor_id", fornecedor_id)
      .eq("descontado", false);
    const pendValores = (pendentesRaw ?? []).map((d) => Number(d.valor_fornecedor ?? 0));
    const pendLabel = pendValores.length
      ? `${pendValores.length} (−${BRL.format(pendValores.reduce((s, v) => s + v, 0))})`
      : "nenhuma ✅";

    const { data: disputasRaw } = await supabaseAdmin
      .from("financial_ledger")
      .select("valor_fornecedor")
      .eq("org_id", org_id)
      .eq("fornecedor_id", fornecedor_id)
      .eq("status", "EM_DEVOLUCAO")
      .not("fornecedor_contestou_em", "is", null);
    const dispValores = (disputasRaw ?? []).map((d) => Number(d.valor_fornecedor ?? 0));
    const dispLabel = dispValores.length
      ? `${dispValores.length} (${BRL.format(dispValores.reduce((s, v) => s + v, 0))})`
      : "nenhuma ✅";

    const { data: futurosRaw } = await supabaseAdmin
      .from("financial_ledger")
      .select("pedido_id, valor_fornecedor, valor_fulfillment_dropcore")
      .eq("org_id", org_id)
      .eq("fornecedor_id", fornecedor_id)
      .gt("ciclo_repasse", ciclo_repasse)
      .in("tipo", ["BLOQUEIO", "VENDA"])
      .in("status", ["ENTREGUE", "AGUARDANDO_REPASSE"]);
    const futuros = (await semPedidosDeTeste((futurosRaw ?? []) as LedgerRow[])) as LedgerRow[];
    const acumulado = futuros.reduce((s, r) => s + Number(r.valor_fornecedor ?? 0), 0);

    const variacao =
      anterior.bruto > 0
        ? `${atual.bruto >= anterior.bruto ? "+" : ""}${Math.round(((atual.bruto - anterior.bruto) / anterior.bruto) * 100)}%`
        : "primeiro ciclo 🎉";

    // Espelho por e-mail do mesmo relatório (decisão 2026-12-08: sino + e-mail + WhatsApp).
    // E-mail não depende de template aprovado na Meta — é o canal que nunca falha por fila
    // de aprovação. Mesmos valores das 14 variáveis do template `dropcore_repasse_pago`.
    await notifyUserEmail({
      userId: user_id,
      subject: `💰 Repasse pago — ciclo ${labelCicloVendas(ciclo_repasse)}: ${BRL.format(valor_pago)}`,
      titulo: `💰 REPASSE PAGO — DropCore`,
      mensagem: [
        `Olá, ${nome}! Fechamento do seu ciclo ${labelCicloVendas(ciclo_repasse)}:`,
        ``,
        `📊 RESUMO DO CICLO`,
        `🧾 Pedidos: ${atual.qtd} (ticket médio ${BRL.format(atual.qtd ? atual.bruto / atual.qtd : 0)})`,
        `💵 Vendas (sua parte): ${BRL.format(atual.bruto)}`,
        `📈 Vendas vs ciclo anterior: ${variacao}`,
        ``,
        `➖ DESCONTOS`,
        `📦 Fulfillment CD: −${BRL.format(atual.fulfillment)}`,
        `↩️ Devoluções (${devQtd}): −${BRL.format(devValor)}`,
        ``,
        `✅ VALOR PAGO: ${BRL.format(valor_pago)}`,
        `🏦 Conta: ${contaLabel}`,
        ``,
        `⏳ FICA DE OLHO — PRÓXIMO CICLO`,
        `• Devolução pendente de desconto: ${pendLabel}`,
        `• ⚖️ Disputa em análise: ${dispLabel}`,
        `• Vendas acumuladas até agora: ${BRL.format(acumulado)}`,
      ].join("\n"),
      ctaUrl: "https://www.dropcore.com.br/fornecedor/dashboard",
      ctaLabel: "Ver extrato completo",
      tipo: "repasse_pago",
    });

    await notifyUserWhatsApp({
      userId: user_id,
      tipo: "repasse_pago",
      templateName: "dropcore_repasse_pago",
      languageCode: LANG,
      bodyParams: [
        nome,
        labelCicloVendas(ciclo_repasse),
        String(atual.qtd),
        BRL.format(atual.qtd ? atual.bruto / atual.qtd : 0),
        BRL.format(atual.bruto),
        variacao,
        BRL.format(atual.fulfillment),
        String(devQtd),
        BRL.format(devValor),
        BRL.format(valor_pago),
        contaLabel,
        pendLabel,
        dispLabel,
        BRL.format(acumulado),
      ],
    });
  } catch (e: unknown) {
    console.error("[repasse-pago-whatsapp] falha (fluxo principal não afetado):", e);
  }
}
