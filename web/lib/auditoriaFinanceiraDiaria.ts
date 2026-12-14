/**
 * Robô auditor financeiro diário (2026-12-14, aprovado pelo Sr Stark depois do incidente
 * do estorno em dobro — 33 dias / R$ 2.615,80 sem ninguém ver). Chama a RPC
 * fn_auditoria_financeira_diaria (6 invariantes recalculados de forma independente) e,
 * se alguma conta não fechar, avisa os admins por sino + WhatsApp (template dropcore_alerta,
 * agrupado, nunca 1 mensagem por problema — regra de alto volume do Sr Stark).
 * Tudo limpo → silêncio (o canário de canal é o placar diário de saúde, não este robô;
 * o próprio robô é vigiado pelo cron-healthcheck via CRONS_ESPERADOS).
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";

const TIPO = "auditoria_financeira_alerta";
const ADMIN_URL = "https://www.dropcore.com.br/admin";

const ROTULOS: Record<string, string> = {
  saldo_divergente: "saldo divergente",
  devolvida_sem_par: "devolvida sem estorno",
  estorno_orfao: "estorno órfão",
  devolucao_paga_sem_lancamento: "devolução paga sem lançamento",
  debito_esquecido: "débito esquecido",
  saldo_negativo_mascarado: "saldo negativo",
};

export type AuditoriaResultado = Record<string, unknown[]>;

/** "🚨 Auditoria financeira: 3 problema(s) — saldo divergente ×2; débito esquecido ×1. Conferir: ..." */
export function montarTextoAlerta(resultado: AuditoriaResultado): string | null {
  const grupos = Object.entries(ROTULOS)
    .map(([chave, rotulo]) => ({ rotulo, qtd: Array.isArray(resultado[chave]) ? resultado[chave].length : 0 }))
    .filter((g) => g.qtd > 0);
  if (!grupos.length) return null;

  const total = grupos.reduce((acc, g) => acc + g.qtd, 0);
  const lista = grupos.map((g) => `${g.rotulo} ×${g.qtd}`).join("; ");
  return `🚨 Auditoria financeira: ${total} problema${total > 1 ? "s" : ""} — ${lista}. Conferir: ${ADMIN_URL}`;
}

async function adminsDaPlataforma(): Promise<{ todos: string[]; comTelefone: string[] }> {
  const { data } = await supabaseAdmin
    .from("org_members")
    .select("user_id, telefone")
    .in("role_base", ["owner", "admin"])
    .is("fornecedor_id", null)
    .is("seller_id", null);
  const rows = data ?? [];
  return {
    todos: [...new Set(rows.map((a) => a.user_id as string).filter(Boolean))],
    comTelefone: [...new Set(rows.filter((a) => a.telefone).map((a) => a.user_id as string).filter(Boolean))],
  };
}

export async function auditoriaFinanceiraOrg(orgId: string): Promise<{ problemas: number; texto: string | null }> {
  const { data, error } = await supabaseAdmin.rpc("fn_auditoria_financeira_diaria", { p_org_id: orgId });
  if (error) throw new Error(`fn_auditoria_financeira_diaria: ${error.message}`);

  const resultado = (data ?? {}) as AuditoriaResultado;
  const texto = montarTextoAlerta(resultado);
  const { todos, comTelefone } = await adminsDaPlataforma();

  if (!texto) {
    // Tudo limpo: remove o alerta do sino (mesmo padrão sync do cron_saude/inadimplentes —
    // problema resolvido não fica mofando como notificação velha).
    for (const userId of todos) {
      await supabaseAdmin.from("notifications").delete().eq("user_id", userId).eq("tipo", TIPO);
    }
    return { problemas: 0, texto: null };
  }

  const desde = new Date();
  desde.setHours(desde.getHours() - 24);

  for (const userId of todos) {
    const { data: jaExiste } = await supabaseAdmin
      .from("notifications")
      .select("id")
      .eq("user_id", userId)
      .eq("tipo", TIPO)
      .gte("criado_em", desde.toISOString())
      .limit(1)
      .maybeSingle();
    if (!jaExiste) {
      await supabaseAdmin.from("notifications").insert({
        user_id: userId,
        tipo: TIPO,
        titulo: "Auditoria financeira encontrou problemas",
        mensagem: texto,
        metadata: { detalhe: resultado, org_id: orgId },
      });
    }
  }

  const inicioHoje = new Date();
  inicioHoje.setHours(0, 0, 0, 0);
  for (const userId of comTelefone) {
    // Trava 1x/dia por admin (o cron é diário; protege contra re-execução manual).
    const { data: ultimo } = await supabaseAdmin.rpc("fn_whatsapp_ultimo_envio", {
      p_user_id: userId,
      p_tipo: TIPO,
    });
    if (ultimo && new Date(ultimo as string) >= inicioHoje) continue;

    await notifyUserWhatsApp({
      userId,
      tipo: TIPO,
      templateName: "dropcore_alerta",
      languageCode: "pt_BR",
      bodyParams: [texto],
    });
  }

  const problemas = Object.values(resultado).reduce(
    (acc, v) => acc + (Array.isArray(v) ? v.length : 0),
    0
  );
  return { problemas, texto };
}
