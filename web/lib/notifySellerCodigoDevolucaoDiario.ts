/**
 * Rotina diária (cron 7:30 BRT) pedindo a TODO seller ativo a "liberação de hoje" do
 * Mercado Livre (o "Código de autorização para hoje" da Central de Vendedores → Vendas) —
 * necessário pro CD conseguir receber devolução que chegue no dia; como não dá pra saber
 * de quem vai chegar devolução, pede pra todos (decisão Sr Stark 2026-12-07).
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

function primeiroNomeCapitalizado(nomeCompleto: string): string {
  const primeiro = nomeCompleto.trim().split(/\s+/)[0] || "";
  return primeiro.charAt(0).toUpperCase() + primeiro.slice(1).toLowerCase();
}

/** Dispara pra todos os sellers ativos (telefone é resolvido pelo notifyUserWhatsApp —
 * quem não tem cadastrado é pulado lá dentro, sem erro). Retorna quantos foram avisados. */
export async function whatsappCodigoDevolucaoDiario(): Promise<number> {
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
