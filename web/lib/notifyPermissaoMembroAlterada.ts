/**
 * Mudança de papel de um membro staff (set-role) → aviso de segurança pros DEMAIS
 * owners/admins (sino + e-mail + WhatsApp, template `dropcore_permissao_alterada`) e
 * aviso simples pro PRÓPRIO membro afetado (sino + e-mail). Textos aprovados pelo Sr
 * Stark em 2026-12-17. Antes só existia e-mail pros owners e só em PROMOÇÃO a
 * admin/owner — agora qualquer mudança de papel notifica (rebaixamento também é evento
 * de segurança). Evento raro, mensagem individual ok. Falha nunca derruba o set-role.
 */
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { notifyUserEmail } from "@/lib/notifyEmail";
import { notifyUserWhatsApp } from "@/lib/notifyUserWhatsApp";

const TIPO_SEGURANCA = "permissao_membro_alterada" as const;
const TIPO_PROPRIO = "permissao_propria_alterada" as const;

const PAPEL_LABEL: Record<string, string> = {
  owner: "dono (owner)",
  admin: "administrador",
  operacional: "operacional",
};

export async function notifyPermissaoMembroAlterada(params: {
  orgId: string;
  /** Quem fez a mudança — não recebe o próprio aviso de segurança. */
  actorUserId: string;
  memberUserId: string;
  memberEmail: string;
  papelNovo: string;
}): Promise<void> {
  const papel = PAPEL_LABEL[params.papelNovo] ?? params.papelNovo;

  // 1. Aviso de segurança pros demais owners/admins staff da org.
  try {
    const { data: staff } = await supabaseAdmin
      .from("org_members")
      .select("user_id")
      .eq("org_id", params.orgId)
      .is("fornecedor_id", null)
      .is("seller_id", null)
      .in("role_base", ["owner", "admin"])
      .neq("user_id", params.actorUserId);

    const titulo = "Permissão de acesso alterada";
    const mensagem = `${params.memberEmail} agora é ${papel} na sua organização DropCore. Se você não reconhece essa mudança, revise os membros no painel.`;

    for (const s of staff ?? []) {
      if (!s.user_id || s.user_id === params.memberUserId) continue;
      await supabaseAdmin.from("notifications").insert({
        user_id: s.user_id,
        tipo: TIPO_SEGURANCA,
        titulo,
        mensagem,
        metadata: { member_user_id: params.memberUserId, papel_novo: params.papelNovo },
      });
      await notifyUserEmail({
        userId: s.user_id,
        subject: "Permissão de acesso alterada na sua organização DropCore",
        titulo,
        mensagem,
      });
      await notifyUserWhatsApp({
        userId: s.user_id,
        tipo: TIPO_SEGURANCA,
        templateName: "dropcore_permissao_alterada",
        languageCode: "pt_BR",
        bodyParams: [params.memberEmail, papel],
      });
    }
  } catch (e: unknown) {
    console.error("[notifyPermissaoMembroAlterada] aviso de segurança:", e);
  }

  // 2. Aviso simples pro membro afetado (sino + e-mail, sem WhatsApp).
  try {
    const titulo = "Seu acesso mudou";
    const mensagem = `Seu papel na organização DropCore agora é ${papel}. Suas permissões no painel já refletem isso.`;
    await supabaseAdmin.from("notifications").insert({
      user_id: params.memberUserId,
      tipo: TIPO_PROPRIO,
      titulo,
      mensagem,
      metadata: { papel_novo: params.papelNovo },
    });
    await notifyUserEmail({
      userId: params.memberUserId,
      subject: "Seu acesso na DropCore mudou",
      titulo,
      mensagem,
    });
  } catch (e: unknown) {
    console.error("[notifyPermissaoMembroAlterada] aviso ao afetado:", e);
  }
}
