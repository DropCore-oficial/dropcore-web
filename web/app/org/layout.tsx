"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { AppVersionUpdateBanner } from "@/components/AppVersionUpdateBanner";
import { AdminNav } from "@/components/AdminNav";
import { AdminMobileBottomNav } from "@/components/AdminMobileBottomNav";

// Página pública onde a pessoa convidada (ainda sem conta) define a própria senha — mesmo
// padrão de PUBLIC_PREFIXES do FornecedorPortalGate/SellerPortalGate. Achado real
// 2026-12-01: sem essa exceção, esse layout redirecionava QUALQUER visitante sem sessão
// owner/admin pra /login antes mesmo da página carregar, então o convite de colaborador
// nunca funcionava pra ninguém de fato novo.
const PUBLIC_PREFIXES = ["/org/membros/registrar"];

export default function OrgLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const isPublic = PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
  const [checking, setChecking] = useState(!isPublic);
  const [roleBase, setRoleBase] = useState<string | null>(null);
  const [permissoes, setPermissoes] = useState<string[]>([]);

  useEffect(() => {
    if (isPublic) return;
    let cancelled = false;

    async function check() {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        if (!cancelled) router.replace("/login");
        return;
      }

      const res = await fetch("/api/org/me", {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const json = await res.json();

      if (cancelled) return;
      if (!res.ok) {
        router.replace("/login");
        return;
      }

      if (json.fornecedor_id) {
        router.replace("/fornecedor/dashboard");
        return;
      }

      if (json.seller_id) {
        router.replace("/seller/dashboard");
        return;
      }

      if (!json?.org_id) {
        router.replace("/login");
        return;
      }

      // "operacional" também entra — achado real 2026-12-01: barrar esse papel aqui
      // deixava o sistema de permissões granulares (org_access_types) inútil, já que
      // nenhum colaborador convidado conseguia nem abrir o painel. O que cada um pode
      // VER/FAZER continua controlado por requireOrgPermission em cada rota de API.
      const role = json.role_base;
      if (role !== "owner" && role !== "admin" && role !== "operacional") {
        router.replace("/login");
        return;
      }

      setRoleBase(role);
      setPermissoes(Array.isArray(json.permissoes) ? json.permissoes : []);
      setChecking(false);
    }

    check();
    return () => { cancelled = true; };
  }, [router, pathname, isPublic]);

  if (checking) {
    return (
      <div className="p-6 text-center text-neutral-400">
        Verificando permissão...
      </div>
    );
  }

  return (
    <>
      <AppVersionUpdateBanner surface="org" requireAuth />
      <AdminNav operacionalRestrito={roleBase === "operacional"} permissoes={permissoes} />
      <div className="pt-[calc(3.5rem+env(safe-area-inset-top,0px))] md:pt-14 min-h-0 pb-0">
        {children}
      </div>
      <AdminMobileBottomNav operacionalRestrito={roleBase === "operacional"} permissoes={permissoes} />
    </>
  );
}
