"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { formatCnpjBr } from "@/lib/fornecedorCadastro";
import { PageLayout, Card, Alert } from "@/components/ui";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";

type Fornecedor = {
  id: string;
  nome: string;
  status: string;
  cnpj?: string | null;
};

/**
 * Seletor de empresa — entrada única pro catálogo no admin. Ao escolher uma
 * empresa, abre a mesma tela/lista completa que o fornecedor usa
 * (/admin/produtos-fornecedor), não mais uma tela separada com campos soltos.
 * Decisão 2026-11-25: a antiga tela "todas as empresas numa lista só" (com
 * export/import CSV) saiu de circulação — não existe mais contrapartida de
 * CSV no admin.
 */
export default function AdminCatalogoPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const estoqueBaixo = searchParams.get("estoqueBaixo") === "1";

  const [orgId, setOrgId] = useState<string | null>(null);
  const [fornecedores, setFornecedores] = useState<Fornecedor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [semPermissao, setSemPermissao] = useState(false);

  useEffect(() => {
    async function loadOrg() {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        setError("Faça login para acessar.");
        router.replace("/login");
        return;
      }
      const res = await fetch("/api/org/me", {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json?.error || "Erro ao carregar organização.");
        setLoading(false);
        return;
      }
      if (!json?.org_id) {
        setError("Usuário não pertence a nenhuma organização.");
        setLoading(false);
        return;
      }
      setOrgId(json.org_id);
    }
    loadOrg();
  }, [router]);

  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const orgIdSafe = orgId;
        if (!orgIdSafe) return;
        const { data: { session } } = await supabaseBrowser.auth.getSession();
        if (!session?.access_token || cancelled) return;
        const res = await fetch(`/api/org/fornecedores?orgId=${encodeURIComponent(orgIdSafe)}`, {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          if (res.status === 403) {
            setSemPermissao(true);
          } else {
            setError(data?.error || "Erro ao carregar empresas.");
          }
          setFornecedores([]);
          return;
        }
        setFornecedores(Array.isArray(data) ? data : []);
      } catch (e: any) {
        if (!cancelled) {
          setError(e?.message || "Erro ao carregar empresas.");
          setFornecedores([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [orgId]);

  function abrirCatalogo(fornecedor: Fornecedor) {
    const params = new URLSearchParams({ fornecedor_id: fornecedor.id });
    if (estoqueBaixo) params.set("estoqueBaixo", "1");
    router.push(`/admin/produtos-fornecedor?${params.toString()}`);
  }

  if (semPermissao) {
    return (
      <PageLayout>
        <Alert variant="danger">Sem permissão para essa ação.</Alert>
      </PageLayout>
    );
  }

  return (
    <PageLayout>
      <AdminPageHeader eyebrow="Operação" title="Catálogo" subtitle="Escolha uma empresa para ver o catálogo dela." />

      {estoqueBaixo && (
        <Alert variant="warning" className="mt-4">
          Mostrando atalho de estoque baixo — escolha a empresa abaixo pra ver os itens dela com estoque baixo.
        </Alert>
      )}

      {error && (
        <Alert variant="danger" className="mt-4">{error}</Alert>
      )}

      <div className="mt-4 flex flex-col gap-3">
        {loading && <Card padding="md">Carregando…</Card>}

        {!loading && fornecedores.length === 0 && !error && (
          <Card padding="md">Nenhuma empresa cadastrada ainda.</Card>
        )}

        {!loading && fornecedores.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => abrirCatalogo(f)}
            className="text-left"
          >
            <Card
              padding="md"
              className="transition-all hover:border-emerald-300 dark:hover:border-emerald-700 hover:shadow-md"
            >
              <div className="font-semibold text-[var(--foreground)]">{f.nome || "Sem nome"}</div>
              <div className="mt-1 text-sm text-[var(--muted)]">
                Status: {f.status || "—"}
                {f.cnpj && ` · CNPJ: ${formatCnpjBr(f.cnpj)}`}
              </div>
            </Card>
          </button>
        ))}
      </div>
    </PageLayout>
  );
}
