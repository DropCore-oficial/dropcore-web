/**
 * Notifica owners/admins da org quando o push de estoque DropCore → anúncio ML do PRÓPRIO
 * FORNECEDOR (pushEstoqueToFornecedorMercadoLivre) falha de forma sistêmica (rodada inteira
 * sem nenhum sucesso) — achado no incidente 2026-11-28 (fornecedor DJULIOS): esse push nunca
 * tinha alerta nenhum, só console.error, e ficou dias quebrado (permissão do app Mercado
 * Livre virou só-Leitura) sem ninguém saber.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserEmail } from "@/lib/notifyEmail";

const TIPO = "fornecedor_ml_push_falha_sistemica_admin" as const;

async function destinatariosAdmin(orgId: string): Promise<string[]> {
  const { data } = await supabaseAdmin
    .from("org_members")
    .select("user_id")
    .eq("org_id", orgId)
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .in("role_base", ["owner", "admin"]);
  return (data ?? [])
    .map((a) => (a as { user_id: string | null }).user_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

export async function notifyAdminsFornecedorMlPushFalha(params: {
  org_id: string;
  fornecedor_id: string;
  fornecedor_nome?: string | null;
  falhas_consecutivas: number;
  ultimo_erro: string | null;
}): Promise<void> {
  const destinatarios = await destinatariosAdmin(params.org_id);
  if (destinatarios.length === 0) return;

  const quem = params.fornecedor_nome ?? params.fornecedor_id;
  const titulo = "Push de estoque pro próprio ML do fornecedor está 100% falhando";
  const mensagem = `Fornecedor ${quem}: as últimas ${params.falhas_consecutivas} tentativas de atualizar o estoque direto no Mercado Livre dele falharam por completo (nenhum anúncio atualizado). Último erro: "${params.ultimo_erro ?? "sem detalhe"}". Provavelmente a autorização ou a permissão do app com o Mercado Livre precisa ser revista — confira em Integrações desse fornecedor.`;

  await supabaseAdmin.from("notifications").insert(
    destinatarios.map((userId) => ({
      user_id: userId,
      tipo: TIPO,
      titulo,
      mensagem,
      metadata: {
        fornecedor_id: params.fornecedor_id,
        falhas_consecutivas: params.falhas_consecutivas,
        ultimo_erro: params.ultimo_erro,
      },
    })),
  );

  await Promise.all(
    destinatarios.map((userId) => notifyUserEmail({ userId, subject: `🚨 ${titulo}`, titulo, mensagem })),
  );
}

export { TIPO as NOTIFICACAO_TIPO_FORNECEDOR_ML_PUSH_FALHA_SISTEMICA_ADMIN };
