/**
 * Helper para rotas /api/org/*: obtém usuário autenticado e membership (org_id, role_base).
 * Usado para proteger rotas SKU e outras que precisam de auth + org.
 */

import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { resolveOrgMe } from "@/lib/orgMeServer";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

export type Me = { user_id: string; org_id: string; role_base: "owner" | "admin" | "operacional"; plano?: string };

/** Erro com status HTTP para rotas mapearem NextResponse sem fetch interno. */
export class OrgAuthError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "OrgAuthError";
    this.statusCode = statusCode;
  }
}

export function orgErrorHttpStatus(e: unknown): number {
  if (e instanceof OrgAuthError) return e.statusCode;
  const msg = e instanceof Error ? e.message : "";
  if (msg === "Sem permissão.") return 403;
  return 500;
}

export async function getMe(req: Request): Promise<Me> {
  const r = await resolveOrgMe(req);
  if (!r.ok) {
    throw new OrgAuthError(r.error, r.httpStatus);
  }
  /**
   * Antes de exigir org_id: seller/fornecedor podem não ter linha em `org_members` e vir só com
   * `seller_id` / `fornecedor_id` — senão caíamos em "Usuário sem organização" em vez de bloquear portal.
   * Linha com papel “admin” + fornecedor_id continua bloqueada aqui.
   */
  if (r.fornecedor_id || r.seller_id) {
    let path: string | undefined;
    try {
      path = new URL(req.url).pathname;
    } catch {
      path = undefined;
    }
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "org_api.portal_blocked",
        user_id: r.user_id,
        path,
        portal: { fornecedor: !!r.fornecedor_id, seller: !!r.seller_id },
      })
    );
    throw new Error("Sem permissão.");
  }
  if (!r.org_id) {
    throw new OrgAuthError("Usuário sem organização.", 401);
  }
  if (!r.role_base) {
    throw new OrgAuthError("Usuário sem organização.", 401);
  }
  return { user_id: r.user_id, org_id: r.org_id, role_base: r.role_base, plano: r.plano };
}

/** Exige owner ou admin; retorna { org_id, role_base } ou 403. */
export async function requireAdmin(req: Request): Promise<Me> {
  const me = await getMe(req);
  if (me.role_base !== "owner" && me.role_base !== "admin") {
    throw new Error("Sem permissão.");
  }
  return me;
}

/** Exige owner (dono da plataforma); retorna me ou 403. */
export async function requireOwner(req: Request): Promise<Me> {
  const me = await getMe(req);
  if (me.role_base !== "owner") {
    throw new Error("Sem permissão.");
  }
  return me;
}

/**
 * Igual ao GET `/api/org/catalogo/search`: primeiro Bearer, depois sessão em cookie.
 * `resolveOrgMe` só aceita Bearer — rotas que precisam de cookie SSR usam isto.
 */
export async function getUserIdFromBearerOrCookies(req: Request): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;

  const auth = req.headers.get("authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (bearer) {
    const sb = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: u, error } = await sb.auth.getUser(bearer);
    if (!error && u?.user) return u.user.id;
  }

  const cookieStore = await cookies();
  const supabaseAuth = createServerClient(url, anonKey, {
    cookies: {
      get(name: string) {
        return cookieStore.get(name)?.value;
      },
    },
  });
  const { data: userData, error: authErr } = await supabaseAuth.auth.getUser();
  if (!authErr && userData?.user) return userData.user.id;
  return null;
}

export type OrgCatalogStaff = {
  role_base: string;
  isAdmin: boolean;
  isOperacional: boolean;
};

/**
 * Membro da org com papel owner/admin/operacional para um **org_id** explícito (query).
 * Anti-IDOR: valida `org_members` para aquele org, não só o “primeiro” org do usuário.
 */
export async function requireOrgStaffForOrgId(req: Request, orgId: string): Promise<OrgCatalogStaff> {
  const userId = await getUserIdFromBearerOrCookies(req);
  if (!userId) {
    throw new OrgAuthError("Não autenticado", 401);
  }

  const { data: member, error: memErr } = await supabaseAdmin
    .from("org_members")
    .select("role_base")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .maybeSingle();

  if (memErr) {
    throw new OrgAuthError("Erro ao verificar permissões", 500);
  }

  const role = String(member?.role_base ?? "");
  const isAdmin = ["owner", "admin"].includes(role);
  const isOperacional = role === "operacional";
  if (!member || (!isAdmin && !isOperacional)) {
    throw new OrgAuthError("Sem permissão", 403);
  }

  return { role_base: role, isAdmin, isOperacional };
}

/**
 * **Owner** ou **admin** para um `org_id` explícito (body/query).
 * Use quando o papel deve ser validado na **mesma org** da operação (anti-IDOR).
 */
export async function requireAdminForOrgId(req: Request, orgId: string): Promise<{ user_id: string; role_base: "owner" | "admin" }> {
  const userId = await getUserIdFromBearerOrCookies(req);
  if (!userId) {
    throw new OrgAuthError("Não autenticado", 401);
  }

  const { data: row, error } = await supabaseAdmin
    .from("org_members")
    .select("role_base")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .maybeSingle();

  if (error) {
    throw new OrgAuthError(error.message, 500);
  }

  const role = String(row?.role_base ?? "");
  if (!row || (role !== "owner" && role !== "admin")) {
    throw new OrgAuthError("Sem permissão.", 403);
  }

  return { user_id: userId, role_base: role as "owner" | "admin" };
}

/**
 * Núcleo da checagem de permissão granular pra um `operacional` (owner/admin não chamam isto —
 * já saem antes, em `requireOrgPermission`/`requireMePermission`). Único lugar que lê
 * `org_access_types`, pra `requireOrgPermission` (rotas com `orgId` explícito) e
 * `requireMePermission` (rotas que resolvem a org pelo próprio usuário via `getMe`) nunca
 * divergirem nessa lógica sensível.
 */
async function operacionalTemPermissao(orgId: string, userId: string, permission: string): Promise<boolean> {
  const { data: member } = await supabaseAdmin
    .from("org_members")
    .select("access_type_id")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .maybeSingle();

  const accessTypeId = (member?.access_type_id as string | null) ?? null;
  if (!accessTypeId) return false;

  const { data: tipo } = await supabaseAdmin
    .from("org_access_types")
    .select("permissoes")
    .eq("id", accessTypeId)
    .eq("org_id", orgId)
    .maybeSingle();

  const permissoes = (tipo?.permissoes as string[] | null) ?? [];
  return permissoes.includes(permission);
}

/**
 * Fase 2 do sistema de permissões granulares (ver `web/lib/orgPermissions.ts`) — owner/admin
 * SEMPRE passam (acesso completo, sem depender de nada aqui). `operacional` só passa se o
 * `org_access_types` atribuído a ele (`org_members.access_type_id`) incluir essa chave.
 * Sem tipo de acesso atribuído = zero permissão extra (nunca "acesso total por omissão").
 */
export async function requireOrgPermission(req: Request, orgId: string, permission: string): Promise<OrgCatalogStaff> {
  const staff = await requireOrgStaffForOrgId(req, orgId);
  if (staff.isAdmin) return staff;

  const userId = await getUserIdFromBearerOrCookies(req);
  if (!userId) throw new OrgAuthError("Não autenticado", 401);

  if (!(await operacionalTemPermissao(orgId, userId, permission))) {
    throw new OrgAuthError("Sem permissão para essa ação.", 403);
  }

  return staff;
}

/**
 * Igual a `requireOrgPermission`, mas pra rota que ainda resolve a org pelo próprio usuário
 * autenticado (`getMe`/`requireAdmin`) em vez de receber `orgId` explícito no query/body — sem
 * risco de IDOR aqui porque a org nunca vem do cliente, só do membro autenticado.
 */
export async function requireMePermission(req: Request, permission: string): Promise<Me> {
  const me = await getMe(req);
  if (me.role_base === "owner" || me.role_base === "admin") return me;

  if (!(await operacionalTemPermissao(me.org_id, me.user_id, permission))) {
    throw new OrgAuthError("Sem permissão para essa ação.", 403);
  }

  return me;
}

export type OrgCdFornecedorContext = { user_id: string; org_id: string; fornecedor_id: string; role_base: string };

/**
 * `requireOrgPermission` (owner/admin sempre passam; operacional precisa da permissão
 * específica) + valida que `fornecedorId` pertence a essa org E está marcado
 * `opera_no_cd = true` — usado pelas rotas `/api/org/cd/*` (equipe do CD operando fornecedor
 * cujo estoque físico mora no CD da própria DropCore, não na casa do fornecedor).
 */
export async function requireCdFornecedorContext(req: Request, orgId: string, fornecedorId: string, permission: string): Promise<OrgCdFornecedorContext> {
  const staff = await requireOrgPermission(req, orgId, permission);
  const userId = await getUserIdFromBearerOrCookies(req);
  if (!userId) throw new OrgAuthError("Não autenticado", 401);

  const { data: fornecedor, error } = await supabaseAdmin
    .from("fornecedores")
    .select("id, opera_no_cd")
    .eq("id", fornecedorId)
    .eq("org_id", orgId)
    .maybeSingle();
  if (error) throw new OrgAuthError(error.message, 500);
  if (!fornecedor || !fornecedor.opera_no_cd) {
    throw new OrgAuthError("Fornecedor não encontrado ou não opera no CD.", 404);
  }

  return { user_id: userId, org_id: orgId, fornecedor_id: fornecedorId, role_base: staff.role_base };
}

/**
 * Apenas **owner** para um `org_id` explícito (body/query).
 * Use quando a operação deve ser exclusiva do dono da org (ex.: alterar papéis de membros).
 */
export async function requireOwnerForOrgId(req: Request, orgId: string): Promise<{ user_id: string }> {
  const userId = await getUserIdFromBearerOrCookies(req);
  if (!userId) {
    throw new OrgAuthError("Não autenticado", 401);
  }

  const { data: row, error } = await supabaseAdmin
    .from("org_members")
    .select("role_base")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .is("fornecedor_id", null)
    .is("seller_id", null)
    .maybeSingle();

  if (error) {
    throw new OrgAuthError(error.message, 500);
  }

  const role = String(row?.role_base ?? "");
  if (!row || role !== "owner") {
    throw new OrgAuthError(
      "Apenas o proprietário (owner) pode alterar papéis. Administradores podem convidar pessoas (como operacional) mas não promover a admin.",
      403
    );
  }

  return { user_id: userId };
}
