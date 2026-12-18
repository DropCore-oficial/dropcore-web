// web/middleware.ts
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { getSiteUrl } from "@/lib/siteUrl";

const DEVICE_COOKIE_NAME = "dc_device";

/**
 * O middleware roda no Edge runtime, que não suporta o módulo `crypto` do Node
 * (usado nas rotas /api/auth/*, que rodam em runtime nodejs) — por isso aqui usa
 * Web Crypto (`crypto.subtle`), disponível em Edge e Node, mesmo algoritmo SHA-256
 * hex, mesmo hash de quem gravou o token em trusted_devices.
 */
async function hashDeviceToken(token: string): Promise<string> {
  const data = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Produção no URL *.vercel.app (ex.: dropcore-web.vercel.app) → domínio canónico.
 * Previews com -git- no hostname (branch deploy) não redirecionam.
 * Defina NEXT_PUBLIC_APP_URL na Vercel = URL oficial (ex.: https://www.dropcore.com.br).
 */
function redirectVercelProductionToCanonical(req: NextRequest): NextResponse | null {
  if (process.env.NODE_ENV !== "production") return null;

  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").toLowerCase();
  if (!host.endsWith(".vercel.app")) return null;
  if (host.includes("-git-")) return null;

  let canonicalOrigin: string;
  try {
    canonicalOrigin = new URL(getSiteUrl()).origin;
  } catch {
    return null;
  }

  const canonicalHost = new URL(canonicalOrigin).hostname.toLowerCase();
  if (host === canonicalHost) return null;

  const dest = new URL(req.nextUrl.pathname + req.nextUrl.search, canonicalOrigin);
  return NextResponse.redirect(dest, 308);
}

/** Alguns clientes de e-mail/apps de chat "embelezam" o link do callback OAuth e deixam um
 * ponto final sobrando na URL — sem isso, o redirect_uri não bate com o cadastrado no
 * provedor (ML, etc.) e a autorização falha com erro genérico. */
function redirectOAuthTrailingDot(req: NextRequest): NextResponse | null {
  const { pathname, search } = req.nextUrl;
  if (!pathname.endsWith(".")) return null;
  const normalized = pathname.replace(/\.+$/, "");
  if (normalized === pathname) return null;
  const dest = new URL(normalized + search, req.url);
  return NextResponse.redirect(dest, 307);
}

export async function middleware(req: NextRequest) {
  const canonicalRedirect = redirectVercelProductionToCanonical(req);
  if (canonicalRedirect) return canonicalRedirect;

  const oauthTrailingDotRedirect = redirectOAuthTrailingDot(req);
  if (oauthTrailingDotRedirect) return oauthTrailingDotRedirect;

  let res = NextResponse.next();

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return req.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            res.cookies.set(name, value, options);
          });
        },
      },
    }
  );

  let user = null;
  try {
    const { data, error } = await supabase.auth.getUser();
    if (error) {
      console.warn("[middleware] getUser:", error.message);
    } else {
      user = data.user;
    }
  } catch (e) {
    // Rede/DNS/TLS ou projeto Supabase indisponível — não rebentar o pedido; trata como sem sessão.
    const msg = e instanceof Error ? e.message : String(e);
    const cause = e instanceof Error && "cause" in e && e.cause ? String(e.cause) : "";
    console.warn("[middleware] getUser fetch falhou:", msg, cause || "");
  }

  const path = req.nextUrl.pathname;

  // Rotas de UI que exigem sessão ativa
  // "/org/membros/registrar" fica de fora — achado real 2026-12-01: igual
  // fornecedor/register e seller/register, é a página pública que a pessoa convidada
  // (sem conta ainda) usa pra criar a própria senha; sem essa exceção, o convite de
  // colaborador nunca funcionava pra ninguém de fato novo (só "passava" por acidente
  // quando o navegador já tinha uma sessão de admin ativa).
  const rotasProtegidas =
    path.startsWith("/dashboard") ||
    path.startsWith("/admin") ||
    path.startsWith("/catalogo") ||
    (path.startsWith("/org") && !path.startsWith("/org/membros/registrar"));

  // Fornecedor e seller: proteger dashboard e páginas internas (exceto login/register)
  const isFornecedorProtegido =
    (path.startsWith("/fornecedor") &&
      !path.startsWith("/fornecedor/login") &&
      !path.startsWith("/fornecedor/register") &&
      // Confirmação de dados bancários é por token no e-mail, sem exigir login (mesmo
      // padrão de fornecedor/register/[token]).
      !path.startsWith("/fornecedor/confirmar-dados-bancarios"));
  const isSellerProtegido =
    path.startsWith("/seller") &&
    !path.startsWith("/seller/login") &&
    !path.startsWith("/seller/register") &&
    !path.startsWith("/seller/reset-password") &&
    // Calculadora e Gestores de IA avulso são controladas por /api/calculadora/me,
    // então não dependem da sessão por cookie no middleware. "Meus dados" é usado pelos
    // dois (calc-only e calc+gestores), mesma lógica.
    !path.startsWith("/seller/calculadora") &&
    !path.startsWith("/seller/gestores-ia-avulso") &&
    !path.startsWith("/seller/meus-dados");

  /** DropCore Calculadora: rotas internas exigem sessão; públicas: login e cadastro por convite */
  const isCalculadoraProtegido =
    path.startsWith("/calculadora") &&
    !path.startsWith("/calculadora/login") &&
    !path.startsWith("/calculadora/register");

  if (
    (rotasProtegidas ||
      isFornecedorProtegido ||
      isSellerProtegido ||
      isCalculadoraProtegido) &&
    !user
  ) {
    // Redirecionar para o login correto conforme o contexto
    if (isFornecedorProtegido) {
      return NextResponse.redirect(new URL("/fornecedor/login", req.url));
    }
    if (isCalculadoraProtegido) {
      return NextResponse.redirect(new URL("/calculadora/login", req.url));
    }
    if (isSellerProtegido) {
      // Se o usuário tentar acessar diretamente a calculadora/gestores avulso do seller
      // sem sessão, prefere o login do produto independente em vez do login seller.
      if (path.startsWith("/seller/gestores-ia-avulso")) {
        return NextResponse.redirect(new URL("/gestores-ia/login", req.url));
      }
      if (path.startsWith("/seller/calculadora")) {
        return NextResponse.redirect(new URL("/calculadora/login", req.url));
      }
      return NextResponse.redirect(new URL("/seller/login", req.url));
    }
    return NextResponse.redirect(new URL("/login", req.url));
  }

  // Dispositivo confiável: sessão válida mas sem cookie de dispositivo reconhecido (ou
  // expirado por inatividade) — pede código por e-mail antes de liberar as rotas
  // protegidas dos 3 portais (calculadora fica fora, é produto à parte). A própria rota
  // de verificação fica fora do gate pra não entrar em loop.
  const isVerificarDispositivo = path.startsWith("/verificar-dispositivo");
  const isDeviceAuthApi =
    path === "/api/auth/solicitar-codigo-dispositivo" || path === "/api/auth/confirmar-dispositivo";

  // Exceção pontual (2026-12-18): conta de review do TikTok Shop loga de máquina do
  // moderador deles, sem acesso ao e-mail que recebe o código — sem isso o moderador
  // nunca passa dessa tela. Lista de e-mails em env (nunca hardcoded), vazia por padrão.
  const deviceCheckBypassEmails = (process.env.DEVICE_CHECK_BYPASS_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  const isDeviceCheckBypassed = Boolean(
    user?.email && deviceCheckBypassEmails.includes(user.email.toLowerCase())
  );

  if (
    (rotasProtegidas || isFornecedorProtegido || isSellerProtegido) &&
    user &&
    !isVerificarDispositivo &&
    !isDeviceAuthApi &&
    !isDeviceCheckBypassed
  ) {
    const deviceToken = req.cookies.get(DEVICE_COOKIE_NAME)?.value ?? null;
    let trusted = false;
    if (deviceToken) {
      try {
        const { data, error } = await supabase.rpc("rpc_touch_trusted_device", {
          p_token_hash: await hashDeviceToken(deviceToken),
        });
        if (!error) trusted = Boolean(data);
      } catch (e) {
        console.warn("[middleware] rpc_touch_trusted_device falhou:", e instanceof Error ? e.message : e);
      }
    }
    if (!trusted) {
      const dest = new URL("/verificar-dispositivo", req.url);
      dest.searchParams.set("next", path + req.nextUrl.search);
      return NextResponse.redirect(dest);
    }
  }

  if (isVerificarDispositivo && !user) {
    return NextResponse.redirect(new URL("/login", req.url));
  }

  // Segunda camada: rotas /api/org, /api/seller e /api/fornecedor exigem autenticação
  // (os handlers fazem a autorização detalhada, mas sem sessão nem token rejeitamos cedo)
  // Exceção: invite/[token] e a confirmação de dados bancários são chamados sem auth
  // (usuário completando cadastro / confirmando pelo token do e-mail).
  const isInviteRoute =
    /^\/api\/(fornecedor|seller|org\/membros)\/invite\/[^/]+$/.test(path);
  const isDadosBancariosConfirmar = path === "/api/fornecedor/dados-bancarios/confirmar";
  // Achado ao vivo 2026-11-25: o otimizador de imagem do Next (`/_next/image`) busca a URL
  // local internamente, servidor-pra-servidor, sem carregar cookie nenhum do navegador —
  // qualquer foto nova (de qualquer fornecedor) quebrava aqui com 401 virando "not a valid
  // image" no Next, só "funcionando" quando já tinha sido otimizada e cacheada em disco antes
  // dessa trava existir. A própria rota já não faz nenhuma checagem de auth (só valida que a
  // URL é do nosso Supabase Storage), então bloquear no middleware não protegia nada, só
  // quebrava a otimização de imagem.
  const isImagemProxy = path === "/api/fornecedor/produtos/imagem-proxy";
  // Achado ao vivo 2026-09-22: "Conectar Mercado Livre" é `<a href>` (navegação de página
  // inteira, não fetch) — só manda o cookie de sessão, nunca o Bearer token que o resto do
  // app usa. Sempre exigiu sessão aqui mesmo a rota em si nunca precisando (só monta a URL
  // de autorização do ML, sem ler dado nenhum do seller) — se o cookie não estivesse 100%
  // presente no exato momento do clique, devolvia 401 em JSON sem tratamento nenhum (parecia
  // "não acontece nada" pro seller). Libera igual já é feito pra invite/dados-bancários.
  const isMercadoLivreConnect = path === "/api/seller/mercadolivre/connect";
  const isApiProtected =
    (path.startsWith("/api/org/") ||
      path.startsWith("/api/seller/") ||
      path.startsWith("/api/fornecedor/")) &&
    !isInviteRoute &&
    !isDadosBancariosConfirmar &&
    !isMercadoLivreConnect &&
    !isImagemProxy;
  if (isApiProtected && !user) {
    // Verifica se há Bearer token no header (sellers/fornecedores usam token, não cookie)
    const authHeader = req.headers.get("authorization");
    const hasBearer = authHeader?.startsWith("Bearer ") ?? false;
    if (!hasBearer) {
      return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
    }
  }

  return res;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
