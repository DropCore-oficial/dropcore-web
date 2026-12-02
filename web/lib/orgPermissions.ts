/**
 * Catálogo de permissões granulares pra colaborador da org (role_base='operacional') — molde
 * inspirado no "Tipos de acesso" do Mercado Livre, adaptado às telas reais do DropCore
 * (inventário completo feito em 2026-12-01, 3 passadas de auditoria). Fica em código (não em
 * tabela) de propósito: adicionar permissão nova é 1 linha aqui, não uma migração de banco.
 *
 * Owner e admin SEMPRE têm acesso completo, sem depender deste catálogo — isso só existe pra
 * limitar o que um colaborador (`operacional`) pode fazer. `org_members.access_type_id`
 * aponta pra um `org_access_types.permissoes` (array de `key` daqui).
 *
 * "Equipe/Acesso: mudar papel e redefinir senha" e "Visão da plataforma (MRR)" ficam DE
 * PROPÓSITO fora deste catálogo — nunca são atribuíveis a um tipo de acesso, só owner faz
 * essas 2 coisas (trava contra auto-escalonamento de privilégio).
 */

export type PermissaoKey =
  | "pedidos.ver"
  | "pedidos.confirmar_entrega"
  | "pedidos.resolver_sku"
  | "pedidos.criar_manual"
  | "cd.estoque.ver"
  | "cd.remessa.conferir"
  | "cd.remessa.lancar"
  | "cd.baixa_manual"
  | "cd.despacho.ver"
  | "cd.despacho.executar"
  | "cd.devolucao.ver"
  | "cd.devolucao.confirmar"
  | "cd.devolucao.contestar"
  | "disputas.ver"
  | "disputas.registrar_devolucao"
  | "disputas.confirmar_devolucao"
  | "disputas.manter_venda"
  | "disputas.debito_pos_repasse"
  | "disputas.arbitrar"
  | "financeiro.ver"
  | "financeiro.ver_relatorio"
  | "financeiro.ver_repasses"
  | "financeiro.fechar_repasse_semanal"
  | "financeiro.repasse_marcar_pago"
  | "financeiro.pix_aprovar"
  | "financeiro.pix_force_approve"
  | "financeiro.credito_manual"
  | "financeiro.seller_plano_trocar"
  | "mensalidades.ver"
  | "mensalidades.gerar"
  | "mensalidades.marcar_paga"
  | "mensalidades.excluir"
  | "mensalidades.trial"
  | "sellers.ver"
  | "sellers.editar"
  | "sellers.excluir"
  | "sellers.convite"
  | "sellers.vincular_fornecedor_cd"
  | "sellers.cortesia"
  | "sellers.liberar_troca_antecipada"
  | "sellers.editar_vencimento"
  | "fornecedores.ver"
  | "fornecedores.editar"
  | "fornecedores.excluir"
  | "fornecedores.convite"
  | "fornecedores.agir_em_nome"
  | "catalogo.ver"
  | "catalogo.editar"
  | "catalogo.excluir"
  | "catalogo.importar"
  | "catalogo.aprovar_alteracao"
  | "catalogo.aprovar_em_massa"
  | "equipe.ver"
  | "equipe.convidar_remover"
  | "auditoria.ver";

export type PermissaoDef = {
  key: PermissaoKey;
  label: string;
  descricao?: string;
  sensivel?: boolean;
  maisSensivel?: boolean;
};

export type CategoriaPermissoes = {
  key: string;
  label: string;
  icone: string;
  permissoes: PermissaoDef[];
};

export const CATALOGO_PERMISSOES: CategoriaPermissoes[] = [
  {
    key: "pedidos",
    label: "Pedidos",
    icone: "📦",
    permissoes: [
      { key: "pedidos.ver", label: "Ver lista de pedidos" },
      { key: "pedidos.confirmar_entrega", label: "Confirmar entrega manual" },
      { key: "pedidos.resolver_sku", label: "Resolver SKU não vinculado" },
      { key: "pedidos.criar_manual", label: "Criar pedido manual" },
    ],
  },
  {
    key: "cd",
    label: "Centro de Distribuição",
    icone: "🏭",
    permissoes: [
      { key: "cd.estoque.ver", label: "Ver estoque e histórico de movimentos" },
      { key: "cd.remessa.conferir", label: "Conferir remessa declarada pelo fornecedor" },
      { key: "cd.remessa.lancar", label: "Lançar remessa diretamente", descricao: "Sem o fornecedor ter declarado antes" },
      { key: "cd.baixa_manual", label: "Baixa manual de estoque", sensivel: true },
      { key: "cd.despacho.ver", label: "Ver pedidos pra despachar" },
      { key: "cd.despacho.executar", label: "Gerar etiqueta e marcar como postado" },
      { key: "cd.devolucao.ver", label: "Ver devoluções do CD" },
      { key: "cd.devolucao.confirmar", label: "Confirmar devolução recebida" },
      { key: "cd.devolucao.contestar", label: "Contestar devolução", descricao: "Envia evidência, trava liberação automática", sensivel: true },
    ],
  },
  {
    key: "disputas",
    label: "Devoluções e disputas com fornecedor",
    icone: "⚖️",
    permissoes: [
      { key: "disputas.ver", label: "Ver casos de disputa seller × fornecedor" },
      { key: "disputas.registrar_devolucao", label: "Registrar devolução de pedido" },
      { key: "disputas.confirmar_devolucao", label: "Confirmar devolução — libera saldo pro seller", sensivel: true },
      { key: "disputas.manter_venda", label: "Manter venda em disputa", sensivel: true },
      { key: "disputas.debito_pos_repasse", label: "Registrar débito pós-repasse", sensivel: true },
      { key: "disputas.arbitrar", label: "Arbitrar disputa — revisar evidência e decidir", sensivel: true },
    ],
  },
  {
    key: "financeiro",
    label: "Financeiro / Repasse",
    icone: "💰",
    permissoes: [
      { key: "financeiro.ver", label: "Ver saldo, ledger e débitos pendentes" },
      { key: "financeiro.ver_relatorio", label: "Ver relatório de entrada e saída" },
      { key: "financeiro.ver_repasses", label: "Ver repasses por fornecedor" },
      { key: "financeiro.fechar_repasse_semanal", label: "Fechar repasse semanal", descricao: "Paga todos os fornecedores do ciclo de uma vez", maisSensivel: true },
      { key: "financeiro.repasse_marcar_pago", label: "Marcar / desfazer repasse individual pago", sensivel: true },
      { key: "financeiro.pix_aprovar", label: "Aprovar depósito PIX", sensivel: true },
      { key: "financeiro.pix_force_approve", label: "Forçar aprovação de PIX sem confirmação do Mercado Pago", descricao: "Bypassa a checagem automática", maisSensivel: true },
      { key: "financeiro.credito_manual", label: "Adicionar crédito manual ao saldo de um seller", sensivel: true },
      { key: "financeiro.seller_plano_trocar", label: "Trocar plano/ciclo/desconto de seller", sensivel: true },
    ],
  },
  {
    key: "mensalidades",
    label: "Mensalidades",
    icone: "🧾",
    permissoes: [
      { key: "mensalidades.ver", label: "Ver mensalidades e resumo financeiro" },
      { key: "mensalidades.gerar", label: "Gerar cobrança do ciclo" },
      { key: "mensalidades.marcar_paga", label: "Marcar mensalidade como paga", sensivel: true },
      { key: "mensalidades.excluir", label: "Excluir mensalidade", sensivel: true },
      { key: "mensalidades.trial", label: "Conceder / cancelar teste grátis de portal" },
    ],
  },
  {
    key: "sellers",
    label: "Cadastro — Sellers",
    icone: "🏪",
    permissoes: [
      { key: "sellers.ver", label: "Ver lista e detalhe de sellers" },
      { key: "sellers.editar", label: "Criar e editar cadastro" },
      { key: "sellers.excluir", label: "Excluir seller", sensivel: true },
      { key: "sellers.convite", label: "Reenviar convite" },
      { key: "sellers.vincular_fornecedor_cd", label: "Vincular / desvincular fornecedor do CD" },
      { key: "sellers.cortesia", label: "Marcar cortesia (período grátis) no vínculo" },
      { key: "sellers.liberar_troca_antecipada", label: "Liberar troca de fornecedor antes do prazo contratual", sensivel: true },
      { key: "sellers.editar_vencimento", label: "Editar dia de vencimento da mensalidade" },
    ],
  },
  {
    key: "fornecedores",
    label: "Cadastro — Fornecedores",
    icone: "🏢",
    permissoes: [
      { key: "fornecedores.ver", label: "Ver lista de fornecedores" },
      { key: "fornecedores.editar", label: "Criar e editar config (SLA, taxa CD)" },
      { key: "fornecedores.excluir", label: "Excluir fornecedor", sensivel: true },
      { key: "fornecedores.convite", label: "Convidar / reenviar convite" },
      { key: "fornecedores.agir_em_nome", label: "Agir em nome do fornecedor no catálogo", descricao: "Poder completo de edição, como se fosse o próprio fornecedor", maisSensivel: true },
    ],
  },
  {
    key: "catalogo",
    label: "Catálogo",
    icone: "🛍️",
    permissoes: [
      { key: "catalogo.ver", label: "Ver catálogo" },
      { key: "catalogo.editar", label: "Editar / ativar / inativar produto" },
      { key: "catalogo.excluir", label: "Excluir produto", sensivel: true },
      { key: "catalogo.importar", label: "Importar catálogo em massa" },
      { key: "catalogo.aprovar_alteracao", label: "Aprovar / rejeitar alteração individual proposta pelo fornecedor" },
      { key: "catalogo.aprovar_em_massa", label: "Aprovar/rejeitar em massa, incl. exclusão de grupo inteiro", descricao: "\"Aprovar\" pode apagar todas as variantes de um produto", maisSensivel: true },
    ],
  },
  {
    key: "equipe",
    label: "Equipe / Acesso",
    icone: "👥",
    permissoes: [
      { key: "equipe.ver", label: "Ver membros da equipe" },
      { key: "equipe.convidar_remover", label: "Convidar / remover membro" },
    ],
  },
  {
    key: "auditoria",
    label: "Auditoria",
    icone: "🕵️",
    permissoes: [{ key: "auditoria.ver", label: "Ver log de auditoria e métricas" }],
  },
];

const TODAS_AS_KEYS = new Set<string>(CATALOGO_PERMISSOES.flatMap((c) => c.permissoes.map((p) => p.key)));

/** Filtra uma lista qualquer (ex: vinda do client) pra só as keys que realmente existem no
 * catálogo — nunca confiar cegamente no array que chega na API. */
export function sanitizarPermissoes(valores: unknown): PermissaoKey[] {
  if (!Array.isArray(valores)) return [];
  const vistos = new Set<string>();
  const out: PermissaoKey[] = [];
  for (const v of valores) {
    if (typeof v === "string" && TODAS_AS_KEYS.has(v) && !vistos.has(v)) {
      vistos.add(v);
      out.push(v as PermissaoKey);
    }
  }
  return out;
}

export function labelPermissao(key: string): string {
  for (const cat of CATALOGO_PERMISSOES) {
    const found = cat.permissoes.find((p) => p.key === key);
    if (found) return found.label;
  }
  return key;
}
