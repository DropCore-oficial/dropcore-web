/**
 * Rotina diária (cron 7:30 BRT) pedindo ao seller a "liberação de hoje" do Mercado Livre
 * (o "Código de autorização para hoje" da Central de Vendedores → Vendas) — necessário
 * pro CD conseguir receber devolução que chegue no dia.
 *
 * Regras (decisão Sr Stark 2026-12-15, substitui o "pede pra todos" de 2026-12-07):
 * - SÓ dia útil — CD não recebe devolução sábado/domingo (guarda aqui no TS, não no
 *   cron.schedule, pra valer também em reexecução manual).
 * - SÓ seller com devolução A CAMINHO, enquanto ela estiver em trânsito (3 fontes):
 *   1. financial_ledger EM_DEVOLUCAO sem em_devolucao_entrega_confirmada_ml_em — a
 *      coluna é carimbada quando o ML confirma a chegada física, então o ping para
 *      sozinho no dia seguinte à entrega;
 *   2. financial_troca_pendente sem entrega confirmada (peça de troca voltando pro CD);
 *   3. pedidos em em_devolucao/devolucao_sem_fornecedor — cobre devolução detectada SEM
 *      linha de ledger (produto fora do catálogo).
 *
 * SÓ WhatsApp, sem sino e sem e-mail — o seller RESPONDE a própria mensagem com o código
 * (número oficial em coexistência: a resposta cai no WhatsApp da equipe, e resposta de
 * cliente é grátis + abre janela de 24h). ATENÇÃO template: a Meta rejeita por
 * INCORRECT_CATEGORY qualquer texto fixo com "código"/"autorização" (filtro anti-phishing
 * de Autenticação — 2 rejeições em 2026-12-07); o texto final aprovado pelo Sr Stark
 * (Opção A) fala "liberação de devoluções de hoje" e manteve o exemplo DC459D6D.
 * Trava 1x/dia via fn_whatsapp_ultimo_envio.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";

const TIPO = "codigo_devolucao_diario";
const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

function primeiroNomeCapitalizado(nomeCompleto: string): string {
  const primeiro = nomeCompleto.trim().split(/\s+/)[0] || "";
  return primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase();
}

/** Fim de semana no fuso BRT (UTC-3 fixo, sem horário de verão desde 2019). */
export function eFimDeSemanaBrt(agoraMs: number = Date.now()): boolean {
  const dia = new Date(agoraMs - BRT_OFFSET_MS).getUTCDay();
  return dia === 0 || dia === 6;
}

/** seller_ids com devolução a caminho do CD (em trânsito, ainda não entregue). */
async function sellersComDevolucaoACaminho(): Promise<Set<string>> {
  const ids = new Set<string>();

  const { data: ledger } = await supabaseAdmin
    .from("financial_ledger")
    .select("seller_id")
    .in("tipo", ["BLOQUEIO", "VENDA"])
    .eq("status", "EM_DEVOLUCAO")
    .is("em_devolucao_entrega_confirmada_ml_em", null);
  for (const r of ledger ?? []) if (r.seller_id) ids.add(r.seller_id as string);

  const { data: trocas } = await supabaseAdmin
    .from("financial_troca_pendente")
    .select("seller_id")
    .is("entrega_confirmada_em", null)
    .neq("status", "confirmado");
  for (const r of trocas ?? []) if (r.seller_id) ids.add(r.seller_id as string);

  const { data: pedidos } = await supabaseAdmin
    .from("pedidos")
    .select("seller_id")
    .in("status", ["em_devolucao", "devolucao_sem_fornecedor"]);
  for (const r of pedidos ?? []) if (r.seller_id) ids.add(r.seller_id as string);

  return ids;
}

/** Dispara só pros sellers ativos com devolução a caminho, em dia útil (telefone é
 * resolvido pelo notifyUserWhatsApp — quem não tem cadastrado é pulado lá dentro, sem
 * erro). Retorna quantos foram avisados. */
export async function whatsappCodigoDevolucaoDiario(): Promise<number> {
  if (eFimDeSemanaBrt()) return 0;

  const comDevolucao = await sellersComDevolucaoACaminho();
  if (comDevolucao.size === 0) return 0;

  const { data: sellers } = await supabaseAdmin
    .from("sellers")
    .select("id, user_id, nome, nome_responsavel")
    .eq("status", "ativo")
    .not("user_id", "is", null);
  if (!sellers?.length) return 0;

  const inicioHoje = new Date();
  inicioHoje.setHours(0, 0, 0, 0);

  let avisados = 0;
  for (const s of sellers) {
    if (!comDevolucao.has(s.id as string)) continue;
    const userId = s.user_id as string;

    const { data: ultimo } = await supabaseAdmin.rpc("fn_whatsapp_ultimo_envio", {
      p_user_id: userId,
      p_tipo: TIPO,
    });
    if (ultimo && new Date(ultimo as string) >= inicioHoje) continue;

    await notifyUserWhatsApp({
      userId,
      tipo: TIPO,
      templateName: "dropcore_devolucao_liberacao_dia",
      languageCode: "pt_BR",
      bodyParams: [primeiroNomeCapitalizado(s.nome_responsavel?.trim() || s.nome || "Seller")],
    });
    avisados++;
  }
  return avisados;
}
