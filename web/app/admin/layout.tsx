"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { AdminNav } from "@/components/AdminNav";
import { AdminMobileBottomNav } from "@/components/AdminMobileBottomNav";
import { AppVersionUpdateBanner } from "@/components/AppVersionUpdateBanner";
import { DashboardSkeleton } from "@/components/ui/Skeleton";

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [checking, setChecking] = useState(true);
  const [roleBase, setRoleBase] = useState<string | null>(null);
  const [permissoes, setPermissoes] = useState<string[]>([]);

  useEffect(() => {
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

      const role = json.role_base;
      const isAdminOuOwner = role === "owner" || role === "admin";
      // Achado real 2026-12-01: isso era restrito a "/admin/cd" de um tempo em que
      // "operacional" só existia pro operador do CD (acesso binário, sem o sistema de
      // permissões granulares). Com org_access_types (ver web/lib/orgPermissions.ts),
      // QUALQUER categoria pode ser concedida a um colaborador — travar aqui no prefixo
      // /admin/cd deixava o resto do catálogo de permissões inatingível na prática. A
      // página carrega; cada rota de API decide o que esse colaborador específico pode
      // ver/fazer via requireOrgPermission/requireMePermission.
      const isOperacional = role === "operacional";
      if (!isAdminOuOwner && !isOperacional) {
        router.replace("/login");
        return;
      }

      setRoleBase(role);
      setPermissoes(Array.isArray(json.permissoes) ? json.permissoes : []);
      setChecking(false);
    }

    check();
    return () => { cancelled = true; };
  }, [router, pathname]);

  if (checking) {
    return (
      <div role="status" aria-live="polite" className="bg-[var(--background)] pt-[calc(3.5rem+env(safe-area-inset-top,0px))] md:pt-14">
        <span className="sr-only">Verificando permissão...</span>
        <DashboardSkeleton />
      </div>
    );
  }

  return (
    <>
      <AppVersionUpdateBanner surface="admin" requireAuth />
      <AdminNav operacionalRestrito={roleBase === "operacional"} permissoes={permissoes} />
      <div className="pt-[calc(3.5rem+env(safe-area-inset-top,0px))] md:pt-14 min-h-0 pb-0">{children}</div>
      <AdminMobileBottomNav operacionalRestrito={roleBase === "operacional"} permissoes={permissoes} />
    </>
  );
}
