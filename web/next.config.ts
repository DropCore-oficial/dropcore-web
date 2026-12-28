import type { NextConfig } from "next";
import path from "path";
import { computeSurfaceBuildIds } from "./lib/computeSurfaceBuildIds.server";

const appBuildId =
  process.env.VERCEL_GIT_COMMIT_SHA?.trim()?.slice(0, 12) ||
  process.env.VERCEL_DEPLOYMENT_ID?.trim() ||
  (process.env.NODE_ENV === "development" ? "dev" : `local-${Date.now()}`);

const surfaceBuildIds = computeSurfaceBuildIds(process.cwd());

const securityHeaders = [
  // Impede que a página seja carregada em iframes (clickjacking)
  { key: "X-Frame-Options", value: "DENY" },
  // Impede que o browser faça MIME sniffing
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Controla informação enviada no header Referer
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // Força HTTPS por 1 ano (habilitar após certificar que o site roda 100% em HTTPS)
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  // Desativa APIs de hardware desnecessárias
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  // Content Security Policy básica — ajustar conforme CDNs e scripts de terceiros usados
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      // Mercado Pago Bricks (cartão): sdk + secure fields + API + mlstatic. Meta Pixel (landing): connect.facebook.net
      // Cloudflare Turnstile (anti-bot no login/esqueci-senha): challenges.cloudflare.com
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://sdk.mercadopago.com https://http2.mlstatic.com https://*.mlstatic.com https://connect.facebook.net https://challenges.cloudflare.com",
      "style-src 'self' 'unsafe-inline' https://sdk.mercadopago.com https://http2.mlstatic.com https://*.mlstatic.com",
      `connect-src 'self' ${process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""} https://*.supabase.co wss://*.supabase.co https://viacep.com.br https://api.mercadopago.com https://*.mercadopago.com https://api.mercadolibre.com https://*.mercadolibre.com https://http2.mlstatic.com https://*.mlstatic.com https://www.facebook.com https://challenges.cloudflare.com`,
      "img-src 'self' data: blob: https://*.supabase.co https://http2.mlstatic.com https://*.mlstatic.com https://*.mercadopago.com https://www.facebook.com",
      "media-src 'self' https://*.supabase.co",
      "font-src 'self' data: https://http2.mlstatic.com https://*.mlstatic.com",
      "worker-src 'self' blob:",
      "child-src 'self' https://www.mercadopago.com https://*.mercadopago.com https://www.mercadolibre.com https://*.mercadolibre.com https://challenges.cloudflare.com",
      "frame-src 'self' https://www.mercadopago.com https://*.mercadopago.com https://www.mercadolibre.com https://*.mercadolibre.com https://challenges.cloudflare.com",
      "frame-ancestors 'none'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_ID: appBuildId,
    NEXT_PUBLIC_BUILD_ID_SELLER: surfaceBuildIds.seller,
    NEXT_PUBLIC_BUILD_ID_FORNECEDOR: surfaceBuildIds.fornecedor,
    NEXT_PUBLIC_BUILD_ID_ADMIN: surfaceBuildIds.admin,
    NEXT_PUBLIC_BUILD_ID_ORG: surfaceBuildIds.org,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  // Monorepo: lockfile na raiz do repo; tracing deve ancorar em web/
  outputFileTracingRoot: path.join(process.cwd()),
  // Fonte embutida pra tabela de medidas do TikTok (fonts/NotoSans-Regular.ttf) — a
  // serverless da Vercel NÃO tem fonte de sistema: a 1ª tabela gerada em produção saiu
  // com quadradinhos no lugar das letras (achado real 2026-12-28, conferido no anúncio
  // publicado). O tracing precisa levar a pasta junto no bundle da rota.
  outputFileTracingIncludes: {
    "/api/seller/tiktokshop/publicar-anuncio": ["./fonts/**"],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
  // Gestores de IA avulso: slug de rota trocou de nome de pessoa pra título genérico
  // (2026-10-17) — mantém link de favorito/e-mail já enviado funcionando.
  async redirects() {
    return [
      { source: "/seller/gestores-ia-avulso/andrey/novo-anuncio", destination: "/seller/gestores-ia-avulso/anuncio/novo-anuncio", permanent: true },
      { source: "/seller/gestores-ia-avulso/andrey", destination: "/seller/gestores-ia-avulso/anuncio", permanent: true },
      { source: "/seller/gestores-ia-avulso/amanda", destination: "/seller/gestores-ia-avulso/sac", permanent: true },
      { source: "/seller/gestores-ia-avulso/ulisses/custos", destination: "/seller/gestores-ia-avulso/ads/custos", permanent: true },
      { source: "/seller/gestores-ia-avulso/ulisses", destination: "/seller/gestores-ia-avulso/ads", permanent: true },
      { source: "/seller/gestores-ia-avulso/tiago", destination: "/seller/gestores-ia-avulso/gestor", permanent: true },
    ];
  },
};

export default nextConfig;
