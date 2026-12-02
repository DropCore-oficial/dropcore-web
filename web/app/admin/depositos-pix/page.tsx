"use client";

import { useEffect, useState, useRef } from "react";
import { useSearchParams } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { DANGER_PREMIUM_SURFACE, DANGER_PREMIUM_TEXT_PRIMARY } from "@/lib/semanticPremium";
import { cn } from "@/lib/utils";

type Deposito = {
  id: string;
  seller_id: string;
  valor: number;
  chave_pix: string | null;
  status: string;
  referencia: string | null;
  criado_em: string;
  aprovado_em: string | null;
  seller_nome?: string;
  seller_documento?: string | null;
};

const modalOverlay: React.CSSProperties = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 50 };
const modalBox: React.CSSProperties = { background: "#fff", padding: 20, borderRadius: 8, maxWidth: 380, width: "calc(100% - 32px)", boxShadow: "0 4px 20px rgba(0,0,0,0.15)" };
const btnPrimary: React.CSSProperties = { padding: "8px 16px", background: "#16a34a", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer", fontSize: 14 };
const btnDanger: React.CSSProperties = { padding: "8px 16px", border: "1px solid #fecaca", color: "#991b1b", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 14 };

function formatMoney(n: number) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(n);
}
function formatDate(s: string | null) {
  if (!s) return "—";
  const d = new Date(s);
  return d.toLocaleDateString("pt-BR") + " " + d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export default function AdminDepositosPixPage() {
  const searchParams = useSearchParams();
  const destaqueId = searchParams.get("destaque");
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const [list, setList] = useState<Deposito[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"pendente" | "aprovado" | "cancelado" | "todos">("pendente");
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [semPermissao, setSemPermissao] = useState(false);

  async function load() {
    const { data: { session } } = await supabaseBrowser.auth.getSession();
    if (!session?.access_token) return;
    setLoading(true);
    setError(null);
    setSemPermissao(false);
    try {
      const res = await fetch(`/api/org/sellers/depositos-pix?status=${filter}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 403) { setSemPermissao(true); } else { setError(data?.error || "Erro ao carregar"); }
        setList([]);
        return;
      }
      setList(Array.isArray(data) ? data : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro");
      setList([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (destaqueId) setFilter("todos");
  }, [destaqueId]);

  useEffect(() => {
    load();
  }, [filter]);

  useEffect(() => {
    if (destaqueId && list.length > 0 && !loading) {
      const el = cardRefs.current[destaqueId];
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  }, [destaqueId, list, loading]);

  async function aprovar(id: string, force = false) {
    const { data: { session } } = await supabaseBrowser.auth.getSession();
    if (!session?.access_token) return;
    setApprovingId(id);
    setError(null);
    try {
      const res = await fetch(`/api/org/sellers/depositos-pix/${id}/aprovar`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      });
      const json = await res.json();
      if (!res.ok) {
        if (json?.code === "nao_confirmado_mp" && !force) {
          setApprovingId(null);
          const confirmar = confirm(
            `${json.error}\n\nTem certeza ABSOLUTA que o valor está no extrato bancário? Só force se tiver o comprovante em mãos.`
          );
          if (confirmar) await aprovar(id, true);
          return;
        }
        throw new Error(json?.error || "Erro ao aprovar");
      }
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao aprovar");
    } finally {
      setApprovingId(null);
    }
  }

  async function cancelar(id: string) {
    if (!confirm("Cancelar este depósito PIX? Use quando o valor nunca chegou (pagamento não realizado ou duplicado).")) return;
    const { data: { session } } = await supabaseBrowser.auth.getSession();
    if (!session?.access_token) return;
    setCancelingId(id);
    setError(null);
    try {
      const res = await fetch(`/api/org/sellers/depositos-pix/${id}/cancelar`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Erro ao cancelar");
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao cancelar");
    } finally {
      setCancelingId(null);
    }
  }

  if (semPermissao) {
    return (
      <div className="dropcore-shell-6xl pt-6 pb-5 md:pb-7">
        <div className={cn(DANGER_PREMIUM_SURFACE, DANGER_PREMIUM_TEXT_PRIMARY, "rounded-xl px-4 py-3 text-sm")}>
          Sem permissão para essa ação.
        </div>
      </div>
    );
  }

  return (
    <div className="dropcore-shell-6xl space-y-5 pt-6 pb-5 md:pb-7">
      <AdminPageHeader
        eyebrow="Financeiro"
        title="Depósitos PIX"
        backHref="/admin/sellers"
        subtitle="Veja os depósitos PIX registrados e aprove quando o valor tiver entrado na conta. (Futuro: automação via banco.)"
        right={
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as "pendente" | "aprovado" | "cancelado" | "todos")}
            style={{ padding: "8px 12px", borderRadius: 6, border: "1px solid var(--card-border)", background: "var(--card)", color: "var(--foreground)" }}
          >
            <option value="pendente">Pendentes</option>
            <option value="aprovado">Aprovados</option>
            <option value="cancelado">Cancelados</option>
            <option value="todos">Todos</option>
          </select>
        }
      />

      {error && <div style={{ marginBottom: 16, padding: 12, background: "#fef2f2", color: "#991b1b", borderRadius: 8 }}>{error}</div>}

      {loading && <div>Carregando...</div>}
      {!loading && list.length === 0 && (
        <div style={{ padding: 24, background: "#f9fafb", borderRadius: 8, color: "#6b7280" }}>
          {filter === "pendente" ? "Nenhum depósito PIX pendente." : "Nenhum registro."}
        </div>
      )}
      {!loading && list.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {list.map((d) => (
            <div
              key={d.id}
              ref={(el) => { cardRefs.current[d.id] = el; }}
              style={{
                padding: 16,
                border: destaqueId === d.id ? "2px solid #16a34a" : "1px solid #e5e7eb",
                borderRadius: 8,
                background: destaqueId === d.id ? "#f0fdf4" : "#fff",
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
              }}
            >
              <div>
                <div style={{ fontWeight: 600 }}>{d.seller_nome ?? "—"}</div>
                <div style={{ fontSize: 13, color: "#6b7280", marginTop: 4 }}>
                  {formatMoney(d.valor)} · {formatDate(d.criado_em)}
                  {d.status === "aprovado" && d.aprovado_em && (
                    <span style={{ marginLeft: 8, color: "#166534" }}>Aprovado em {formatDate(d.aprovado_em)}</span>
                  )}
                  {d.status === "cancelado" && (
                    <span style={{ marginLeft: 8, color: "#991b1b" }}>Cancelado</span>
                  )}
                </div>
                {d.chave_pix && <div style={{ fontSize: 12, color: "#6b7280", marginTop: 4, fontFamily: "monospace" }}>{d.chave_pix}</div>}
              </div>
              {d.status === "pendente" && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => cancelar(d.id)}
                    disabled={approvingId === d.id || cancelingId === d.id}
                    style={{ ...btnDanger, opacity: cancelingId === d.id ? 0.7 : 1, cursor: cancelingId === d.id ? "not-allowed" : "pointer" }}
                  >
                    {cancelingId === d.id ? "Cancelando..." : "Cancelar (não chegou)"}
                  </button>
                  <button
                    type="button"
                    onClick={() => aprovar(d.id)}
                    disabled={approvingId === d.id || cancelingId === d.id}
                    style={{ ...btnPrimary, opacity: approvingId === d.id ? 0.7 : 1, cursor: approvingId === d.id ? "not-allowed" : "pointer" }}
                  >
                    {approvingId === d.id ? "Aprovando..." : "Aprovar (valor entrou)"}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
