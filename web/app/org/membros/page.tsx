"use client";

import { useEffect, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { supabase } from "@/lib/supabaseClient";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { ModalOverlay } from "@/components/ui/ModalOverlay";
import { MODAL_PANEL_BODY_CLASS } from "@/lib/modalOverlay";
import { AmberPremiumCallout } from "@/components/ui/AmberPremiumCallout";
import {
  DANGER_PREMIUM_SHELL,
  DANGER_PREMIUM_SURFACE,
  DANGER_PREMIUM_TEXT_SOFT,
  DANGER_PREMIUM_TEXT_PRIMARY,
} from "@/lib/semanticPremium";
import { cn } from "@/lib/utils";
import { CATALOGO_PERMISSOES, type PermissaoKey } from "@/lib/orgPermissions";

type Member = {
  id: string;
  user_id: string;
  email: string;
  role_base: "owner" | "admin" | "operacional";
  pode_ver_dinheiro: boolean;
  access_type_id: string | null;
  access_type_nome: string | null;
};

type TipoAcesso = {
  id: string;
  nome: string;
  permissoes: string[];
  total_membros: number;
};

function Switch({
  checked,
  onChange,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`
        relative inline-flex h-6 w-11 items-center rounded-full transition-colors
        focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2 focus:ring-offset-white
        disabled:opacity-50 disabled:cursor-not-allowed
        ${checked ? "bg-emerald-500" : "bg-neutral-300"}
      `}
    >
      <span
        className={`
          inline-block h-4 w-4 transform rounded-full bg-white transition-transform
          ${checked ? "translate-x-6" : "translate-x-1"}
        `}
      />
    </button>
  );
}

async function safeJson(res: Response) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new Error(text || "Resposta inválida do servidor");
  }
}

export default function OrgMembrosPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const orgIdParam = searchParams.get("orgId");

  const [orgId, setOrgId] = useState<string | null>(null);
  const [data, setData] = useState<Member[]>([]);
  // Owner é o dono da conta (hoje só existe 1, o próprio Sr Stark) — não é "um membro" pra
  // gerenciar/excluir junto com admin e operacional, então não aparece nesta lista.
  const membrosListados = data.filter((m) => m.role_base !== "owner");
  const [err, setErr] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);

  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<Set<string>>(new Set());

  const [abaAtiva, setAbaAtiva] = useState<"convidar" | "tipos" | "membros">("membros");

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteAccessTypeId, setInviteAccessTypeId] = useState("");
  const [inviting, setInviting] = useState(false);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [inviteErr, setInviteErr] = useState("");
  const [copiado, setCopiado] = useState(false);

  const [tiposAcesso, setTiposAcesso] = useState<TipoAcesso[]>([]);
  const [loadingTipos, setLoadingTipos] = useState(true);
  const [tipoErr, setTipoErr] = useState("");
  const [construindoTipo, setConstruindoTipo] = useState(false);
  const [editandoTipoId, setEditandoTipoId] = useState<string | null>(null);
  const [nomeTipo, setNomeTipo] = useState("");
  const [permissoesSelecionadas, setPermissoesSelecionadas] = useState<Set<PermissaoKey>>(() => new Set());
  const [salvandoTipo, setSalvandoTipo] = useState(false);
  const [excluindoTipoId, setExcluindoTipoId] = useState<string | null>(null);
  const [atribuindoTipoMemberId, setAtribuindoTipoMemberId] = useState<string | null>(null);

  // Guard: se não tiver sessão -> /login
  useEffect(() => {
    let alive = true;

    (async () => {
      const { data } = await supabase.auth.getSession();
      if (!alive) return;

      if (!data.session) router.replace("/login");
    })();

    return () => {
      alive = false;
    };
  }, [router]);

  async function load() {
    try {
      setErr("");
      setLoading(true);

      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;

      if (!token) {
        router.replace("/login");
        return;
      }

      const res = await fetch("/api/org/membros", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });

      const json = await safeJson(res);
      if (!res.ok) throw new Error(json?.error || "Erro ao carregar membros");

      const resolvedOrgId = json?.org_id ? String(json.org_id) : null;
      if (orgIdParam && resolvedOrgId && orgIdParam !== resolvedOrgId) {
        setErr("O parâmetro orgId da URL não corresponde à sua organização. Usando a organização da sua sessão.");
        router.replace("/org/membros");
      }

      setOrgId(resolvedOrgId);
      setData(json?.data || []);
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Erro desconhecido");
      setData([]);
      setOrgId(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgIdParam]);

  async function handleToggleFinance(targetUserId: string, currentValue: boolean) {
    const newValue = !currentValue;

    setToggling((prev) => new Set(prev).add(targetUserId));

    // otimista
    setData((prev) =>
      prev.map((m) =>
        m.user_id === targetUserId ? { ...m, pode_ver_dinheiro: newValue } : m
      )
    );

    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;

      if (!token) {
        router.replace("/login");
        return;
      }

      const res = await fetch("/api/org/toggle-finance", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          orgId,
          memberId: targetUserId,
          enable: newValue,
        }),
      });

      const json = await safeJson(res);
      if (!res.ok) throw new Error(json?.error || "Erro ao atualizar permissão");
    } catch (e: unknown) {
      // rollback
      setData((prev) =>
        prev.map((m) =>
          m.user_id === targetUserId
            ? { ...m, pode_ver_dinheiro: currentValue }
            : m
        )
      );
      setErr(e instanceof Error ? e.message : "Erro ao atualizar permissão");
    } finally {
      setToggling((prev) => {
        const next = new Set(prev);
        next.delete(targetUserId);
        return next;
      });
    }
  }

  async function handleCreateInvite() {
    const email = inviteEmail.trim().toLowerCase();
    if (!email) return;

    setInviting(true);
    setInviteErr("");
    setInviteLink(null);
    setCopiado(false);

    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      if (!token) {
        router.replace("/login");
        return;
      }

      const res = await fetch("/api/org/membros/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ orgId, email, accessTypeId: inviteAccessTypeId || null }),
      });

      const json = await safeJson(res);
      if (!res.ok) throw new Error(json?.error || "Erro ao gerar convite");

      setInviteLink(json.link);
      setInviteEmail("");
      setInviteAccessTypeId("");
    } catch (e: unknown) {
      setInviteErr(e instanceof Error ? e.message : "Erro ao gerar convite");
    } finally {
      setInviting(false);
    }
  }

  async function loadTiposAcesso() {
    setLoadingTipos(true);
    setTipoErr("");
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      if (!token) { router.replace("/login"); return; }

      const res = await fetch(`/api/org/access-types?orgId=${orgId}`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json?.error || "Erro ao carregar tipos de acesso");
      setTiposAcesso(json?.tipos || []);
    } catch (e: unknown) {
      setTipoErr(e instanceof Error ? e.message : "Erro ao carregar tipos de acesso");
    } finally {
      setLoadingTipos(false);
    }
  }

  useEffect(() => {
    if (orgId) loadTiposAcesso();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId]);

  function abrirCriarTipo() {
    setEditandoTipoId(null);
    setNomeTipo("");
    setPermissoesSelecionadas(new Set());
    setTipoErr("");
    setConstruindoTipo(true);
  }

  function abrirEditarTipo(tipo: TipoAcesso) {
    setEditandoTipoId(tipo.id);
    setNomeTipo(tipo.nome);
    setPermissoesSelecionadas(new Set(tipo.permissoes as PermissaoKey[]));
    setTipoErr("");
    setConstruindoTipo(true);
  }

  function togglePermissao(key: PermissaoKey) {
    setPermissoesSelecionadas((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleCategoriaInteira(keys: PermissaoKey[], marcarTudo: boolean) {
    setPermissoesSelecionadas((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (marcarTudo) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  }

  async function salvarTipo() {
    const nome = nomeTipo.trim();
    if (!nome) { setTipoErr("Dê um nome pro tipo de acesso."); return; }

    setSalvandoTipo(true);
    setTipoErr("");
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      if (!token) { router.replace("/login"); return; }

      const res = await fetch("/api/org/access-types", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          orgId,
          id: editandoTipoId,
          nome,
          permissoes: Array.from(permissoesSelecionadas),
        }),
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json?.error || "Erro ao salvar tipo de acesso");

      setConstruindoTipo(false);
      await loadTiposAcesso();
    } catch (e: unknown) {
      setTipoErr(e instanceof Error ? e.message : "Erro ao salvar tipo de acesso");
    } finally {
      setSalvandoTipo(false);
    }
  }

  async function excluirTipo(tipo: TipoAcesso) {
    const ok = confirm(
      tipo.total_membros > 0
        ? `"${tipo.nome}" está em uso por ${tipo.total_membros} colaborador(es) — eles ficam sem tipo de acesso (zero permissão extra) se você excluir. Continuar?`
        : `Excluir o tipo de acesso "${tipo.nome}"?`
    );
    if (!ok) return;

    setExcluindoTipoId(tipo.id);
    setTipoErr("");
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      if (!token) { router.replace("/login"); return; }

      const res = await fetch(`/api/org/access-types/${tipo.id}?orgId=${orgId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json?.error || "Erro ao excluir tipo de acesso");

      await Promise.all([loadTiposAcesso(), load()]);
    } catch (e: unknown) {
      setTipoErr(e instanceof Error ? e.message : "Erro ao excluir tipo de acesso");
    } finally {
      setExcluindoTipoId(null);
    }
  }

  async function handleSetAccessType(member: Member, accessTypeId: string | null) {
    setAtribuindoTipoMemberId(member.id);
    setErr("");
    const anterior = { access_type_id: member.access_type_id, access_type_nome: member.access_type_nome };
    const tipoEscolhido = tiposAcesso.find((t) => t.id === accessTypeId) ?? null;
    setData((prev) =>
      prev.map((x) => (x.id === member.id ? { ...x, access_type_id: accessTypeId, access_type_nome: tipoEscolhido?.nome ?? null } : x))
    );

    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      if (!token) { router.replace("/login"); return; }

      const res = await fetch("/api/org/membros/set-access-type", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ orgId, memberId: member.id, accessTypeId }),
      });
      const json = await safeJson(res);
      if (!res.ok) throw new Error(json?.error || "Erro ao atribuir tipo de acesso");
    } catch (e: unknown) {
      setData((prev) => prev.map((x) => (x.id === member.id ? { ...x, ...anterior } : x)));
      setErr(e instanceof Error ? e.message : "Erro ao atribuir tipo de acesso");
    } finally {
      setAtribuindoTipoMemberId(null);
    }
  }

  async function handleRemoveMember(memberId: string, email: string) {
    const ok = confirm(`Tem certeza que deseja excluir o membro ${email}? Essa ação remove o acesso à organização.`);
    if (!ok) return;

    setRemoving((prev) => new Set(prev).add(memberId));
    setErr("");

    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;

      if (!token) {
        router.replace("/login");
        return;
      }

      const res = await fetch("/api/org/membros/remover", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ orgId, memberId }),
      });

      const json = await safeJson(res);
      if (!res.ok) throw new Error(json?.error || "Erro ao excluir membro");

      await load();
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "Erro ao excluir membro");
    } finally {
      setRemoving((prev) => {
        const next = new Set(prev);
        next.delete(memberId);
        return next;
      });
    }
  }

  return (
    <div className="bg-[var(--background)] text-[var(--foreground)] dropcore-p-auth">
      <div className="mx-auto max-w-6xl space-y-5">
        <AdminPageHeader
          eyebrow="Operação"
          title="Membros"
          subtitle="Equipe administrativa e permissões dos colaboradores."
          right={
            <button
              onClick={load}
              className="rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10"
            >
              Recarregar
            </button>
          }
        />

        {err ? (
          <div className={cn(DANGER_PREMIUM_SURFACE, DANGER_PREMIUM_TEXT_PRIMARY, "mt-4 rounded-xl px-4 py-3 text-sm")}>
            <div className="font-medium">Erro</div>
            <div className="mt-1 break-words">{err}</div>
          </div>
        ) : null}

        <div className="mt-6 flex items-center gap-5 overflow-x-auto border-b border-[var(--card-border)] px-1">
          {(
            [
              { key: "membros" as const, label: "Membros", count: membrosListados.length },
              { key: "tipos" as const, label: "Tipos de acesso", count: tiposAcesso.length },
              { key: "convidar" as const, label: "Convidar", count: null },
            ]
          ).map((aba) => {
            const ativo = abaAtiva === aba.key;
            return (
              <button
                key={aba.key}
                type="button"
                onClick={() => setAbaAtiva(aba.key)}
                className={`-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 pb-2.5 pt-1 text-sm font-medium transition-colors ${
                  ativo
                    ? "border-emerald-500 text-emerald-600 dark:text-emerald-400"
                    : "border-transparent text-[var(--muted)] hover:text-[var(--foreground)]"
                }`}
              >
                {aba.label}
                {aba.count !== null && (
                  <span className="whitespace-nowrap">
                    (<span className="inline-block min-w-[2ch] text-right tabular-nums">{aba.count}</span>)
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {abaAtiva === "convidar" && (
        <div className="mt-6 rounded-2xl border border-[var(--card-border)] bg-[var(--card)] shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--card-border)]">
            <div className="text-sm font-medium text-[var(--foreground)]">Convidar colaborador</div>
            <div className="text-xs text-[var(--muted)] mt-0.5">
              Gera um link único — a pessoa abre, define a própria senha e já entra com o tipo de
              acesso que você escolher abaixo (ou sem nenhum, se preferir atribuir depois).
            </div>
          </div>

          <div className="px-5 py-4 space-y-3">
            <div>
              <label className="block text-xs text-[var(--muted)] mb-1.5">Tipo de acesso</label>
              <select
                value={inviteAccessTypeId}
                onChange={(e) => setInviteAccessTypeId(e.target.value)}
                className="w-full max-w-sm rounded-lg bg-[var(--card)] border border-[var(--card-border)] px-3 py-2 text-sm text-[var(--foreground)] outline-none focus:ring-2 focus:ring-emerald-500/60"
              >
                <option value="">Nenhum (atribuir depois)</option>
                {tiposAcesso.map((t) => (
                  <option key={t.id} value={t.id}>{t.nome}</option>
                ))}
              </select>
            </div>
            <div className="flex flex-col min-[400px]:flex-row gap-3 min-w-0">
              <input
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="email@dominio.com"
                className="min-w-0 flex-1 rounded-lg bg-[var(--card)] border border-[var(--card-border)] px-3 py-2 text-sm text-[var(--foreground)] outline-none focus:ring-2 focus:ring-emerald-500/60"
              />
              <button
                onClick={handleCreateInvite}
                disabled={inviting || !inviteEmail.trim()}
                className="w-full min-[400px]:w-auto shrink-0 rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
              >
                {inviting ? "Gerando..." : "Gerar link"}
              </button>
            </div>
          </div>

          {inviteErr ? (
            <div className={cn(DANGER_PREMIUM_SURFACE, DANGER_PREMIUM_TEXT_SOFT, "mx-5 mb-4 rounded-lg px-3 py-2 text-xs")}>
              {inviteErr}
            </div>
          ) : null}

          {inviteLink ? (
            <div className="mx-5 mb-4 rounded-lg border border-[var(--card-border)] px-3 py-2.5">
              <p className="text-xs text-[var(--muted)] mb-1.5">Link gerado — válido por 7 dias, uso único:</p>
              <div className="flex flex-col min-[500px]:flex-row gap-2">
                <code className="min-w-0 flex-1 truncate rounded border border-[var(--card-border)] bg-[var(--card)] px-2 py-1.5 text-xs text-[var(--foreground)]">
                  {inviteLink}
                </code>
                <button
                  onClick={async () => {
                    await navigator.clipboard.writeText(inviteLink);
                    setCopiado(true);
                    setTimeout(() => setCopiado(false), 2000);
                  }}
                  className="shrink-0 rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                >
                  {copiado ? "Copiado!" : "Copiar"}
                </button>
              </div>
            </div>
          ) : null}
        </div>
        )}

        {abaAtiva === "tipos" && (
        <div className="mt-6 rounded-2xl border border-[var(--card-border)] bg-[var(--card)] shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--card-border)] flex items-center justify-between flex-wrap gap-2">
            <div>
              <div className="text-sm text-[var(--muted)]">
                {loadingTipos ? "Carregando..." : `${tiposAcesso.length} tipo(s) de acesso`}
              </div>
              <div className="text-xs text-[var(--muted)] mt-0.5">
                Perfil reutilizável de permissão pra colaborador — owner e admin sempre têm acesso completo, sem depender disso.
              </div>
            </div>
            <button
              onClick={abrirCriarTipo}
              className="shrink-0 rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700"
            >
              + Criar tipo de acesso
            </button>
          </div>

          {tipoErr ? (
            <div className={cn(DANGER_PREMIUM_SURFACE, DANGER_PREMIUM_TEXT_SOFT, "mx-5 mt-4 rounded-lg px-3 py-2 text-xs")}>{tipoErr}</div>
          ) : null}

          <div className="px-5 py-4">
              {tiposAcesso.length === 0 && !loadingTipos ? (
                <p className="text-sm text-[var(--muted)]">Nenhum tipo de acesso criado ainda.</p>
              ) : (
                <div className="flex flex-wrap gap-3">
                  {tiposAcesso.map((tipo) => (
                    <div key={tipo.id} className="flex-1 min-w-[260px] rounded-xl border border-[var(--card-border)] p-3.5 flex items-center justify-between gap-3 flex-wrap">
                      <div className="flex flex-col gap-1.5">
                        <span className="font-semibold text-sm text-[var(--foreground)]">{tipo.nome}</span>
                        <span className="text-xs text-[var(--muted)]">
                          {tipo.total_membros} colaborador{tipo.total_membros !== 1 ? "es" : ""} · {tipo.permissoes.length} permiss{tipo.permissoes.length !== 1 ? "ões" : "ão"}
                        </span>
                      </div>
                      <div className="flex gap-2 shrink-0">
                        <button onClick={() => abrirEditarTipo(tipo)} className="rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10">
                          Editar
                        </button>
                        <button
                          onClick={() => excluirTipo(tipo)}
                          disabled={excluindoTipoId === tipo.id}
                          className={cn(DANGER_PREMIUM_SHELL, DANGER_PREMIUM_TEXT_SOFT, "px-2.5 py-1.5 rounded-md text-[11px] font-semibold hover:opacity-90 disabled:opacity-50")}
                        >
                          {excluindoTipoId === tipo.id ? "Excluindo..." : "Excluir"}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
          </div>
        </div>
        )}

        {construindoTipo && (
          <ModalOverlay onBackdropClick={() => setConstruindoTipo(false)} panelClassName="!max-w-2xl">
            <div className={cn(MODAL_PANEL_BODY_CLASS, "p-5 space-y-4")}>
              <p className="font-semibold text-[var(--foreground)]">
                {editandoTipoId ? "Editar tipo de acesso" : "Criar tipo de acesso"}
              </p>
              <div>
                <label className="block text-xs text-[var(--muted)] mb-1.5">Nome do acesso</label>
                <input
                  value={nomeTipo}
                  onChange={(e) => setNomeTipo(e.target.value)}
                  placeholder="Ex: Operador CD, Financeiro, Suporte"
                  className="w-full max-w-sm rounded-lg bg-[var(--background)] border border-[var(--card-border)] px-3 py-2 text-sm text-[var(--foreground)] outline-none focus:ring-2 focus:ring-emerald-500/60"
                />
              </div>

              <div className="space-y-2">
                {CATALOGO_PERMISSOES.map((cat) => {
                  const keys = cat.permissoes.map((p) => p.key);
                  const marcados = keys.filter((k) => permissoesSelecionadas.has(k)).length;
                  const todasMarcadas = marcados === keys.length;
                  return (
                    <details key={cat.key} className="rounded-xl border border-[var(--card-border)] bg-[var(--background)] overflow-hidden">
                      <summary className="list-none cursor-pointer px-4 py-3 flex items-center justify-between text-sm font-semibold [&::-webkit-details-marker]:hidden">
                        <span className="flex items-center gap-2 min-w-0">
                          <span aria-hidden="true">{cat.icone}</span> {cat.label}
                          <span className="font-medium text-[var(--muted)] text-xs">{marcados}/{keys.length}</span>
                        </span>
                      </summary>
                      <div className="px-4 pb-4 pt-1 border-t border-[var(--card-border)]">
                        <label className="flex items-center gap-2 text-xs font-semibold text-[var(--muted)] pb-2.5 mb-2.5 border-b border-dashed border-[var(--card-border)]">
                          <input type="checkbox" checked={todasMarcadas} onChange={(e) => toggleCategoriaInteira(keys, e.target.checked)} className="h-4 w-4" />
                          Selecionar tudo
                        </label>
                        <div className="space-y-1.5">
                          {cat.permissoes.map((perm) => (
                            <label key={perm.key} className="flex items-start gap-2.5 py-1 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={permissoesSelecionadas.has(perm.key)}
                                onChange={() => togglePermissao(perm.key)}
                                className="h-4 w-4 mt-0.5 shrink-0"
                              />
                              <span className="text-[13px]">
                                {perm.label}
                                {perm.descricao && <span className="block text-xs text-[var(--muted)] mt-0.5">{perm.descricao}</span>}
                                {(perm.sensivel || perm.maisSensivel) && (
                                  <span className={cn(DANGER_PREMIUM_SHELL, DANGER_PREMIUM_TEXT_SOFT, "inline-flex items-center ml-2 text-[10px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 align-middle")}>
                                    {perm.maisSensivel ? "Mais sensível" : "Sensível"}
                                  </span>
                                )}
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>
                    </details>
                  );
                })}

                <AmberPremiumCallout>
                  ⚠️ Mudar papel, redefinir senha e a Visão da plataforma (MRR) ficam travados só pro owner — nunca aparecem aqui, pra evitar que um colaborador se auto-promova.
                </AmberPremiumCallout>
              </div>

              <div className="flex items-center justify-between flex-wrap gap-3 pt-2 border-t border-[var(--card-border)]">
                <span className="text-xs text-[var(--muted)]">
                  <b className="text-[var(--foreground)]">{permissoesSelecionadas.size}</b> permiss{permissoesSelecionadas.size !== 1 ? "ões" : "ão"} marcada{permissoesSelecionadas.size !== 1 ? "s" : ""}
                </span>
                <div className="flex gap-2">
                  <button onClick={() => setConstruindoTipo(false)} disabled={salvandoTipo} className="rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10 disabled:opacity-50">
                    Cancelar
                  </button>
                  <button onClick={salvarTipo} disabled={salvandoTipo || !nomeTipo.trim()} className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50">
                    {salvandoTipo ? "Salvando..." : editandoTipoId ? "Salvar alterações" : "Criar tipo de acesso"}
                  </button>
                </div>
              </div>
            </div>
          </ModalOverlay>
        )}

        {abaAtiva === "membros" && (
        <div className="mt-6 rounded-2xl border border-[var(--card-border)] bg-[var(--card)] shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--card-border)]">
            <div className="text-sm text-[var(--muted)]">
              {loading ? "Carregando..." : `${membrosListados.length} membro(s)`}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-[var(--card)]">
                <tr className="text-left text-[var(--muted)]">
                  <th className="px-5 py-3 font-medium">Email</th>
                  <th className="px-5 py-3 font-medium">Papel</th>
                  <th className="px-5 py-3 font-medium">Tipo de acesso</th>
                  <th className="px-5 py-3 font-medium">Financeiro</th>
                  <th className="px-5 py-3 font-medium">Ações</th>
                </tr>
              </thead>

              <tbody>
                {loading ? (
                  <tr>
                    <td className="px-5 py-4 text-[var(--muted)]" colSpan={5}>
                      Buscando membros...
                    </td>
                  </tr>
                ) : membrosListados.length === 0 ? (
                  <tr>
                    <td className="px-5 py-4 text-[var(--muted)]" colSpan={5}>
                      Nenhum membro encontrado.
                    </td>
                  </tr>
                ) : (
                  membrosListados.map((m) => (
                    <tr
                      key={m.id}
                      className="border-t border-[var(--card-border)] hover:bg-[var(--card)]/50 transition"
                    >
                      <td className="px-5 py-3 text-[var(--foreground)]">{m.email}</td>

                      <td className="px-5 py-3">
                        <select
                          value={m.role_base}
                          onChange={async (e) => {
                            const nextRole =
                              e.target.value as Member["role_base"];

                            try {
                              setErr("");

                              const { data: sess } =
                                await supabase.auth.getSession();
                              const token = sess.session?.access_token;

                              if (!token) {
                                router.replace("/login");
                                return;
                              }

                              const res = await fetch(
                                "/api/org/membros/set-role",
                                {
                                  method: "POST",
                                  headers: {
                                    "Content-Type": "application/json",
                                    Authorization: `Bearer ${token}`,
                                  },
                                  body: JSON.stringify({
                                    orgId,
                                    memberId: m.user_id,
                                    role: nextRole,
                                  }),
                                }
                              );

                              const json = await safeJson(res);
                              if (!res.ok)
                                throw new Error(
                                  json?.error || "Erro ao mudar papel"
                                );

                              setData((prev) =>
                                prev.map((x) =>
                                  x.user_id === m.user_id
                                    ? { ...x, role_base: nextRole }
                                    : x
                                )
                              );
                            } catch (err: unknown) {
                              setErr(err instanceof Error ? err.message : "Erro ao mudar papel");
                              await load();
                            }
                          }}
                          className="rounded-lg bg-[var(--card)] border border-[var(--card-border)] text-[var(--foreground)] px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500/60"
                        >
                          <option value="owner">owner</option>
                          <option value="admin">admin</option>
                          <option value="operacional">operacional</option>
                        </select>
                      </td>

                      <td className="px-5 py-3">
                        {m.role_base === "operacional" ? (
                          <select
                            value={m.access_type_id ?? ""}
                            disabled={atribuindoTipoMemberId === m.id}
                            onChange={(e) => handleSetAccessType(m, e.target.value || null)}
                            className="rounded-lg bg-[var(--card)] border border-[var(--card-border)] text-[var(--foreground)] px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-emerald-500/60 disabled:opacity-50"
                          >
                            <option value="">Nenhum (sem permissão extra)</option>
                            {tiposAcesso.map((t) => (
                              <option key={t.id} value={t.id}>{t.nome}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-xs text-[var(--muted)]">Acesso completo</span>
                        )}
                      </td>

                      <td className="px-5 py-3">
                        <div className="flex items-center gap-3">
                          <Switch
                            checked={m.pode_ver_dinheiro}
                            onChange={() =>
                              handleToggleFinance(
                                m.user_id,
                                m.pode_ver_dinheiro
                              )
                            }
                            disabled={toggling.has(m.user_id)}
                          />
                          <span className="text-xs text-[var(--muted)]">
                            {m.pode_ver_dinheiro ? "Liberado" : "Bloqueado"}
                          </span>
                        </div>
                      </td>

                      <td className="px-5 py-3">
                        <button
                          onClick={() => handleRemoveMember(m.user_id, m.email)}
                          disabled={removing.has(m.user_id)}
                          className={cn(DANGER_PREMIUM_SHELL, DANGER_PREMIUM_TEXT_SOFT, "px-2.5 py-1.5 rounded-md text-[11px] font-semibold hover:opacity-90 disabled:opacity-50")}
                        >
                          {removing.has(m.user_id)
                            ? "Excluindo..."
                            : "Excluir"}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="px-5 py-4 border-t border-[var(--card-border)] text-xs text-[var(--muted)]">
            Clique no switch para alternar a permissão financeira do membro.
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
