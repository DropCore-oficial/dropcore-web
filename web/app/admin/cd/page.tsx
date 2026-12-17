"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { PageLayout, Card, Button, Alert, Input } from "@/components/ui";
import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { ModalOverlay } from "@/components/ui/ModalOverlay";
import { MODAL_PANEL_BODY_CLASS } from "@/lib/modalOverlay";
import { CD_BAIXA_MOTIVOS, cdBaixaMotivoLabel } from "@/lib/cdBaixaMotivos";
import { AMBER_PREMIUM_TEXT_PRIMARY } from "@/lib/amberPremium";
import {
  PRAZO_DESPACHO_BADGE_CLASS,
  PRAZO_DESPACHO_VENCIDO_BADGE_CLASS,
  formatPrazoDespacho,
  prazoDespachoVencido,
} from "@/lib/prazoDespachoBadge";
import { INFO_PREMIUM_TEXT_PRIMARY } from "@/lib/semanticPremium";
import { IconClipboard, IconClock, IconAjuste, IconEstoqueVazio, IconLock, IconBox, IconPackage, IconArrowRight } from "@/components/seller/Icons";
import { useDragScroll } from "@/lib/useDragScroll";
import { cn } from "@/lib/utils";

type Fornecedor = { id: string; nome: string };

type Remessa = {
  remessa_id: string;
  fornecedor_id: string;
  fornecedor_nome: string;
  sku_id: string;
  sku: string;
  nome_produto: string | null;
  cor: string | null;
  tamanho: string | null;
  quantidade: number;
  observacao: string | null;
  criado_em: string;
};

type EstoqueSku = {
  sku_id: string;
  sku: string;
  nome_produto: string | null;
  cor: string | null;
  tamanho: string | null;
  fornecedor_id: string;
  estoque_atual: number;
  conferido: number;
};

const ABAS = [
  { key: "remessas", label: "Remessas pendentes" },
  { key: "estoque", label: "Estoque conferido" },
  { key: "pedidos", label: "Pedidos pra despachar" },
  { key: "devolucoes", label: "Devoluções" },
  { key: "historico", label: "Histórico" },
] as const;
type Aba = (typeof ABAS)[number]["key"];

type DevolucaoCd = {
  id: string;
  valor_fornecedor: number;
  data_evento: string;
  entrega_confirmada_em: string | null;
  prazo_final: string | null;
  contestado: boolean;
  fornecedor_contestacao_texto: string | null;
};

type PedidoDespachoItem = {
  sku: string;
  quantidade: number;
  nome_produto: string | null;
  cor: string | null;
  tamanho: string | null;
};

type PacotePerna = {
  pedido_id: string;
  fornecedor_id: string;
  fornecedor_nome: string;
  status: string;
  valor_fornecedor: number;
  valor_dropcore: number;
  marketplace_numero: string | null;
  etiqueta_impressa_em: string | null;
  itens: PedidoDespachoItem[];
};

type PacoteDespacho = {
  pack_key: string;
  seller_nome: string;
  criado_em: string;
  marketplace_numero_principal: string | null;
  etiqueta_impressa_em: string | null;
  /** "Despache até" do marketplace — MIN() das pernas do pacote (o corte mais apertado manda). */
  sla_prazo_despacho?: string | null;
  multi_fornecedor: boolean;
  valor_dropcore_total: number;
  pernas: PacotePerna[];
  /** Só vem preenchido na aba "Todos" (mistura os 4 buckets) — pra saber qual badge mostrar
   * em cada pacote sem depender da aba selecionada. */
  bucket?: "buffer" | "nota_fiscal" | "pra_enviar" | "retirada" | "enviados";
};

/** Pedido bloqueado/erro_saldo/pendente_estoque/produto_nao_vinculado/anuncio_sem_sku de
 * fornecedor que opera no CD — ainda não despachável, só visibilidade (ver
 * fn_cd_despacho_pendencias_lista). Pode nem ter SKU casado ainda, por isso não tem
 * "pernas"/itens como PacoteDespacho. */
type PendenciaDespacho = {
  pedido_id: string;
  seller_id: string | null;
  seller_nome: string | null;
  fornecedor_id: string | null;
  fornecedor_nome: string | null;
  nome_produto: string | null;
  marketplace_numero: string | null;
  valor_total: number | null;
  status: string;
  motivo_bloqueio: string | null;
  criado_em: string;
};

// Mesmo texto e mesma cor de app/admin/pedidos.tsx (STATUS_LABEL/STATUS_PILL) pros mesmos 5
// status — não inventar rótulo nem cor nova aqui, é a mesma tela de admin.
const PENDENCIA_STATUS_LABEL: Record<string, string> = {
  bloqueado: "Bloqueado",
  erro_saldo: "Erro (saldo insuf.)",
  pendente_estoque: "Aguardando estoque",
  produto_nao_vinculado: "Fora do catálogo",
  anuncio_sem_sku: "Anúncio sem SKU",
};
const PENDENCIA_STATUS_PILL: Record<string, string> = {
  bloqueado: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
  erro_saldo: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
  pendente_estoque: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
  produto_nao_vinculado: cn(INFO_PREMIUM_TEXT_PRIMARY, "bg-neutral-100 dark:bg-neutral-800/40"),
  anuncio_sem_sku: cn(AMBER_PREMIUM_TEXT_PRIMARY, "bg-[#fffbeb] dark:bg-amber-950/50"),
};

type Movimento = {
  id: string;
  tipo: "remessa_declarada" | "conferencia_entrada" | "baixa_manual";
  fornecedor_id: string;
  fornecedor_nome: string;
  sku_id: string;
  sku: string;
  nome_produto: string | null;
  cor: string | null;
  tamanho: string | null;
  quantidade: number;
  declarado: number | null;
  motivo: string | null;
  observacao: string | null;
  criado_em: string;
};

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  } catch {
    return iso;
  }
}

function movimentoTituloETag(m: Movimento): { titulo: string; tagTexto: string; tagTone: "neutral" | "success" | "danger" } {
  if (m.tipo === "remessa_declarada") return { titulo: "Remessa declarada", tagTexto: `${m.quantidade} un.`, tagTone: "neutral" };
  if (m.tipo === "baixa_manual") return { titulo: "Baixa manual", tagTexto: `-${m.quantidade} un.`, tagTone: "danger" };
  const bate = m.declarado != null && m.declarado === m.quantidade;
  return {
    titulo: "Conferência de entrada",
    tagTexto: m.declarado != null ? `${m.declarado} declarado → ${m.quantidade} conferido` : `${m.quantidade} conferido`,
    tagTone: bate ? "success" : "danger",
  };
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("pt-BR");
  } catch {
    return iso;
  }
}

export default function AdminCdPage() {
  const router = useRouter();
  const [orgId, setOrgId] = useState<string | null>(null);
  const [roleBase, setRoleBase] = useState<string | null>(null);
  const [fornecedoresCd, setFornecedoresCd] = useState<Fornecedor[]>([]);
  const [aba, setAba] = useState<Aba>("remessas");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        router.replace("/login");
        return;
      }
      const res = await fetch("/api/org/me", { headers: { Authorization: `Bearer ${session.access_token}` } });
      const json = await res.json();
      if (!res.ok || !json?.org_id) {
        setError(json?.error || "Erro ao carregar organização.");
        return;
      }
      setOrgId(json.org_id);
      setRoleBase(json.role_base ?? null);
      // Lista mínima (id/nome), segura também pro operador do CD — /api/org/fornecedores
      // é admin-only e traz campo bancário, não cabe aqui.
      const resF = await fetch(`/api/org/cd/fornecedores?orgId=${json.org_id}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const dataF = await resF.json();
      if (resF.ok && Array.isArray(dataF.fornecedores)) setFornecedoresCd(dataF.fornecedores);
    })();
  }, [router]);

  async function authHeaders(): Promise<Record<string, string>> {
    const { data: { session } } = await supabaseBrowser.auth.getSession();
    if (!session?.access_token) throw new Error("Sessão expirada, faça login novamente.");
    return { Authorization: `Bearer ${session.access_token}` };
  }

  return (
    <PageLayout maxWidth="lg">
      <div className="space-y-6">
        <AdminPageHeader
          eyebrow="Operação"
          title="Centro de Distribuição"
          subtitle="Remessas declaradas pelo fornecedor, conferência de entrada e baixa manual de estoque no CD."
        />

        {error && <Alert variant="danger">{error}</Alert>}

        <div className="dropcore-tabs-scroll flex items-center gap-5 overflow-x-auto border-b border-[var(--card-border)] px-1">
          {ABAS.map((a) => {
            const ativo = aba === a.key;
            return (
              <button
                key={a.key}
                type="button"
                onClick={() => setAba(a.key)}
                className={cn(
                  "-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 pb-2.5 pt-1 text-sm font-medium transition-colors",
                  ativo
                    ? "border-emerald-500 text-emerald-600 dark:text-emerald-400"
                    : "border-transparent text-[var(--muted)] hover:text-[var(--foreground)]"
                )}
              >
                {a.label}
              </button>
            );
          })}
        </div>

        {orgId && aba === "remessas" && (
          <RemessasPendentes orgId={orgId} fornecedoresCd={fornecedoresCd} authHeaders={authHeaders} />
        )}
        {orgId && aba === "estoque" && (
          <EstoqueConferido orgId={orgId} fornecedoresCd={fornecedoresCd} authHeaders={authHeaders} roleBase={roleBase} />
        )}
        {orgId && aba === "pedidos" && (
          <PedidosDespacho orgId={orgId} fornecedoresCd={fornecedoresCd} authHeaders={authHeaders} />
        )}
        {orgId && aba === "devolucoes" && (
          <DevolucoesCd orgId={orgId} fornecedoresCd={fornecedoresCd} authHeaders={authHeaders} />
        )}
        {orgId && aba === "historico" && (
          <HistoricoCd orgId={orgId} fornecedoresCd={fornecedoresCd} authHeaders={authHeaders} />
        )}

        <div className="pt-2">
          <Button variant="secondary" onClick={() => router.push("/dashboard")}>
            Voltar ao Dashboard
          </Button>
        </div>
      </div>
    </PageLayout>
  );
}

function RemessasPendentes({
  orgId,
  fornecedoresCd,
  authHeaders,
}: {
  orgId: string;
  fornecedoresCd: Fornecedor[];
  authHeaders: () => Promise<Record<string, string>>;
}) {
  const [remessas, setRemessas] = useState<Remessa[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fornecedorFiltro, setFornecedorFiltro] = useState("");
  const [conferirAlvo, setConferirAlvo] = useState<Remessa | null>(null);
  const [quantidadeConferida, setQuantidadeConferida] = useState("");
  const [observacao, setObservacao] = useState("");
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const qs = new URLSearchParams({ orgId });
      if (fornecedorFiltro) qs.set("fornecedorId", fornecedorFiltro);
      const res = await fetch(`/api/org/cd/remessas-pendentes?${qs.toString()}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao carregar remessas.");
      setRemessas(Array.isArray(data.remessas) ? data.remessas : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao carregar remessas.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, fornecedorFiltro]);

  async function confirmarConferencia() {
    if (!conferirAlvo) return;
    const quantidade = parseFloat(quantidadeConferida.replace(",", "."));
    if (!Number.isFinite(quantidade) || quantidade <= 0) {
      setError("Quantidade conferida inválida.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/org/cd/conferencia?orgId=${orgId}`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ remessa_id: conferirAlvo.remessa_id, quantidade_conferida: quantidade, observacao: observacao.trim() || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao confirmar conferência.");
      setConferirAlvo(null);
      setQuantidadeConferida("");
      setObservacao("");
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao confirmar conferência.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={fornecedorFiltro} onChange={(e) => setFornecedorFiltro(e.target.value)} className="u-input h-9 max-w-xs text-sm">
          <option value="">Todos os fornecedores do CD</option>
          {fornecedoresCd.map((f) => (
            <option key={f.id} value={f.id}>{f.nome}</option>
          ))}
        </select>
        <Button variant="secondary" size="sm" onClick={load}>Atualizar</Button>
      </div>

      {error && <Alert variant="danger">{error}</Alert>}

      {loading ? (
        <p className="text-sm text-[var(--muted)]">Carregando...</p>
      ) : remessas.length === 0 ? (
        <Card padding="lg" className="text-center text-[var(--muted)]">Nenhuma remessa pendente de conferência.</Card>
      ) : (
        <div className="space-y-2">
          {remessas.map((r) => (
            <article key={r.remessa_id} className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4">
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div>
                  <p className="font-semibold text-[var(--foreground)]">{r.sku} — {r.nome_produto ?? "—"}</p>
                  <p className="text-[12px] text-[var(--muted)]">{r.fornecedor_nome} · {r.cor ?? "—"}/{r.tamanho ?? "—"} · declarado em {formatDate(r.criado_em)}</p>
                </div>
                <Button
                  variant="success"
                  size="sm"
                  onClick={() => { setConferirAlvo(r); setQuantidadeConferida(String(r.quantidade)); setObservacao(""); setError(null); }}
                >
                  Conferir ({r.quantidade})
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}

      {conferirAlvo && (
        <ModalOverlay onBackdropClick={() => setConferirAlvo(null)}>
          <div className={cn(MODAL_PANEL_BODY_CLASS, "p-5 space-y-3")}>
            <p className="font-semibold text-[var(--foreground)]">Conferir entrada — {conferirAlvo.sku}</p>
            <p className="text-[12px] text-[var(--muted)]">Declarado: {conferirAlvo.quantidade} unidade(s). Ajuste se o recebido for diferente.</p>
            <div>
              <label className="block text-xs text-[var(--muted)] mb-1">Quantidade conferida</label>
              <Input type="number" min={0} value={quantidadeConferida} onChange={(e) => setQuantidadeConferida(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs text-[var(--muted)] mb-1">Observação (opcional)</label>
              <Input value={observacao} onChange={(e) => setObservacao(e.target.value)} placeholder="Ex: 1 unidade avariada na caixa" />
            </div>
            {error && <p className="text-[12px] text-[var(--danger)]">{error}</p>}
            <div className="flex gap-2 pt-1">
              <Button variant="success" onClick={confirmarConferencia} disabled={saving}>
                {saving ? "Salvando..." : "Confirmar entrada"}
              </Button>
              <Button variant="secondary" onClick={() => setConferirAlvo(null)} disabled={saving}>Cancelar</Button>
            </div>
          </div>
        </ModalOverlay>
      )}
    </div>
  );
}

function EstoqueConferido({
  orgId,
  fornecedoresCd,
  authHeaders,
  roleBase,
}: {
  orgId: string;
  fornecedoresCd: Fornecedor[];
  authHeaders: () => Promise<Record<string, string>>;
  roleBase: string | null;
}) {
  const [skus, setSkus] = useState<EstoqueSku[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fornecedorFiltro, setFornecedorFiltro] = useState("");
  const [baixaAlvo, setBaixaAlvo] = useState<EstoqueSku | null>(null);
  const [remessaAlvo, setRemessaAlvo] = useState<EstoqueSku | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const qs = new URLSearchParams({ orgId });
      if (fornecedorFiltro) qs.set("fornecedorId", fornecedorFiltro);
      const res = await fetch(`/api/org/cd/estoque?${qs.toString()}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao carregar estoque.");
      setSkus(Array.isArray(data.skus) ? data.skus : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao carregar estoque.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, fornecedorFiltro]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={fornecedorFiltro} onChange={(e) => setFornecedorFiltro(e.target.value)} className="u-input h-9 max-w-xs text-sm">
          <option value="">Todos os fornecedores do CD</option>
          {fornecedoresCd.map((f) => (
            <option key={f.id} value={f.id}>{f.nome}</option>
          ))}
        </select>
        <Button variant="secondary" size="sm" onClick={load}>Atualizar</Button>
      </div>

      {error && <Alert variant="danger">{error}</Alert>}

      {loading ? (
        <p className="text-sm text-[var(--muted)]">Carregando...</p>
      ) : skus.length === 0 ? (
        <Card padding="lg" className="text-center text-[var(--muted)]">Nenhum SKU de fornecedor do CD encontrado.</Card>
      ) : (
        <div className="space-y-2">
          {skus.map((s) => {
            const bate = s.conferido === s.estoque_atual;
            return (
              <article key={s.sku_id} className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4">
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div>
                    <p className="font-semibold text-[var(--foreground)]">{s.sku} — {s.nome_produto ?? "—"}</p>
                    <p className="text-[12px] text-[var(--muted)]">{s.cor ?? "—"}/{s.tamanho ?? "—"}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <dl className="text-right text-[12px]">
                      <div><dt className="inline text-[var(--muted)]">Estoque: </dt><dd className="inline font-medium text-[var(--foreground)]">{s.estoque_atual}</dd></div>
                      <div>
                        <dt className="inline text-[var(--muted)]">Conferido: </dt>
                        <dd className={cn("inline font-medium", bate ? "text-[var(--foreground)]" : "text-[var(--danger)]")}>{s.conferido}</dd>
                      </div>
                    </dl>
                    <Button variant="secondary" size="sm" onClick={() => setRemessaAlvo(s)}>Remessa</Button>
                    {roleBase !== "operacional" && (
                      <Button variant="secondary" size="sm" onClick={() => setBaixaAlvo(s)}>Baixa</Button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {baixaAlvo && (
        <BaixaManualModal
          orgId={orgId}
          alvo={baixaAlvo}
          authHeaders={authHeaders}
          onClose={() => setBaixaAlvo(null)}
          onSuccess={() => { setBaixaAlvo(null); load(); }}
        />
      )}

      {remessaAlvo && (
        <RemessaAdminModal
          orgId={orgId}
          alvo={remessaAlvo}
          authHeaders={authHeaders}
          onClose={() => setRemessaAlvo(null)}
          onSuccess={() => setRemessaAlvo(null)}
        />
      )}
    </div>
  );
}

function RemessaAdminModal({
  orgId,
  alvo,
  authHeaders,
  onClose,
  onSuccess,
}: {
  orgId: string;
  alvo: EstoqueSku;
  authHeaders: () => Promise<Record<string, string>>;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [quantidade, setQuantidade] = useState("");
  const [observacao, setObservacao] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function declarar() {
    setError(null);
    const qtd = parseFloat(quantidade.replace(",", "."));
    if (!Number.isFinite(qtd) || qtd <= 0) {
      setError("Quantidade inválida.");
      return;
    }
    setSaving(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/org/cd/remessa?orgId=${orgId}`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ fornecedor_id: alvo.fornecedor_id, sku_id: alvo.sku_id, quantidade: qtd, observacao: observacao.trim() || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao declarar remessa.");
      onSuccess();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao declarar remessa.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalOverlay onBackdropClick={onClose}>
      <div className={cn(MODAL_PANEL_BODY_CLASS, "p-5 space-y-3")}>
        <p className="font-semibold text-[var(--foreground)]">Declarar remessa — {alvo.sku}</p>
        <p className="text-[12px] text-[var(--muted)]">
          {alvo.nome_produto ?? "—"} · {alvo.cor ?? "—"}/{alvo.tamanho ?? "—"} · em nome do fornecedor
        </p>

        {error && <p className="text-[12px] text-[var(--danger)]">{error}</p>}

        <div>
          <label className="block text-xs text-[var(--muted)] mb-1">Quantidade</label>
          <Input type="number" min={0} value={quantidade} onChange={(e) => setQuantidade(e.target.value)} className="max-w-[8rem]" />
        </div>

        <div>
          <label className="block text-xs text-[var(--muted)] mb-1">Observação (opcional)</label>
          <Input value={observacao} onChange={(e) => setObservacao(e.target.value)} placeholder="Ex: fornecedor avisou por telefone" />
        </div>

        <div className="flex gap-2 pt-1">
          <Button variant="success" onClick={declarar} disabled={saving}>
            {saving ? "Declarando..." : "Declarar remessa"}
          </Button>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
        </div>
      </div>
    </ModalOverlay>
  );
}

function BaixaManualModal({
  orgId,
  alvo,
  authHeaders,
  onClose,
  onSuccess,
}: {
  orgId: string;
  alvo: EstoqueSku;
  authHeaders: () => Promise<Record<string, string>>;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [quantidade, setQuantidade] = useState("");
  const [motivo, setMotivo] = useState<string>("");
  const [observacao, setObservacao] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function registrarBaixa() {
    setError(null);
    if (!motivo) {
      setError("Selecione o motivo.");
      return;
    }
    const qtd = parseFloat(quantidade.replace(",", "."));
    if (!Number.isFinite(qtd) || qtd <= 0) {
      setError("Quantidade inválida.");
      return;
    }
    setSaving(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/org/cd/baixa-manual?orgId=${orgId}`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ fornecedor_id: alvo.fornecedor_id, sku_id: alvo.sku_id, quantidade: qtd, motivo, observacao: observacao.trim() || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao registrar baixa.");
      onSuccess();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao registrar baixa.");
    } finally {
      setSaving(false);
    }
  }

  const motivoFinanceiro = motivo === "avaria_perda_dropcore" || motivo === "defeito_fabrica_fornecedor";

  return (
    <ModalOverlay onBackdropClick={onClose}>
      <div className={cn(MODAL_PANEL_BODY_CLASS, "p-5 space-y-3")}>
        <p className="font-semibold text-[var(--foreground)]">Baixa manual — {alvo.sku}</p>
        <p className="text-[12px] text-[var(--muted)]">
          {alvo.nome_produto ?? "—"} · {alvo.cor ?? "—"}/{alvo.tamanho ?? "—"} · estoque atual {alvo.estoque_atual}
        </p>

        {error && <p className="text-[12px] text-[var(--danger)]">{error}</p>}

        <div>
          <label className="block text-xs text-[var(--muted)] mb-1">Quantidade</label>
          <Input type="number" min={0} value={quantidade} onChange={(e) => setQuantidade(e.target.value)} className="max-w-[8rem]" />
        </div>

        <div>
          <label className="block text-xs text-[var(--muted)] mb-1">Motivo</label>
          <select value={motivo} onChange={(e) => setMotivo(e.target.value)} className="u-input w-full">
            <option value="">Selecione...</option>
            {CD_BAIXA_MOTIVOS.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
          {motivoFinanceiro && (
            <p className="text-[11px] text-[var(--muted)] mt-1">
              Responsável pelo custo é definido automaticamente pelo motivo — {motivo === "avaria_perda_dropcore" ? "DropCore" : "fornecedor"}.
            </p>
          )}
        </div>

        <div>
          <label className="block text-xs text-[var(--muted)] mb-1">Observação (opcional)</label>
          <Input value={observacao} onChange={(e) => setObservacao(e.target.value)} />
        </div>

        <div className="flex gap-2 pt-1">
          <Button variant="danger" onClick={registrarBaixa} disabled={saving}>
            {saving ? "Registrando..." : "Registrar baixa"}
          </Button>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
        </div>
      </div>
    </ModalOverlay>
  );
}

// Mesma ordem/granularidade de app/fornecedor/pedidos.tsx (Buffer, Erro, Sem estoque,
// Bloqueado, Pra enviar, Para retirar, Enviados) — uma aba por status, sem agrupar num
// "Pendências" genérico que não existe lá. "Fora do catálogo"/"Anúncio sem SKU" não têm
// posição equivalente no fornecedor (produto nem tem SKU vinculado ainda), ficam no fim.
const PEDIDOS_SUBABAS = [
  { key: "todos", label: "Todos", Icon: IconClipboard },
  { key: "buffer", label: "Buffer", Icon: IconClock },
  { key: "nota_fiscal", label: "Nota fiscal pendente", Icon: IconAjuste },
  { key: "erro", label: "Erro", Icon: IconAjuste },
  { key: "sem_estoque", label: "Sem estoque", Icon: IconEstoqueVazio },
  { key: "bloqueado", label: "Bloqueado", Icon: IconLock },
  { key: "pra_enviar", label: "Pra enviar", Icon: IconBox },
  { key: "retirada", label: "Para retirar", Icon: IconPackage },
  { key: "enviados", label: "Enviados", Icon: IconArrowRight },
  { key: "fora_catalogo", label: "Fora do catálogo", Icon: IconAjuste },
  { key: "anuncio_sem_sku", label: "Anúncio sem SKU", Icon: IconAjuste },
] as const;
type PedidosSubaba = (typeof PEDIDOS_SUBABAS)[number]["key"];
const PENDENCIA_SUBABAS = new Set<PedidosSubaba>(["erro", "sem_estoque", "bloqueado", "fora_catalogo", "anuncio_sem_sku"]);

const PAGE_SIZE_OPCOES = [10, 20, 50, 100] as const;

function formatMoney(v: number): string {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/**
 * Fila única de despacho do CD — não exige escolher 1 fornecedor antes de ver qualquer coisa
 * (achado 2026-11-30, conversa com Sr Stark: operador de armazém não pensa "qual marca é
 * essa peça", pensa "o que eu preciso separar agora"; com mais fornecedores entrando no CD,
 * repetir o fluxo por fornecedor não escala). A unidade da lista é o PACOTE físico (1 linha
 * = 1 etiqueta real) — já cobre sozinho o caso de pacote com 2+ fornecedores no mesmo
 * checkout (mesmo shipping_id no ML, nunca pode imprimir separado por fornecedor, senão sai
 * etiqueta duplicada pro mesmo envio — caso real do seller Felipão). fornecedor vira filtro
 * opcional, cada perna do pacote mantém o ledger financeiro dela separada.
 */
function PedidosDespacho({
  orgId,
  fornecedoresCd,
  authHeaders,
}: {
  orgId: string;
  fornecedoresCd: Fornecedor[];
  authHeaders: () => Promise<Record<string, string>>;
}) {
  const [subaba, setSubaba] = useState<PedidosSubaba>("pra_enviar");
  const abasDrag = useDragScroll<HTMLDivElement>();
  const [fornecedorFiltro, setFornecedorFiltro] = useState("");
  const [pacotes, setPacotes] = useState<PacoteDespacho[]>([]);
  const [pendencias, setPendencias] = useState<PendenciaDespacho[]>([]);
  const [abasCount, setAbasCount] = useState<Record<PedidosSubaba, number>>({
    todos: 0, buffer: 0, nota_fiscal: 0, pra_enviar: 0, retirada: 0, enviados: 0, erro: 0, sem_estoque: 0, bloqueado: 0, fora_catalogo: 0, anuncio_sem_sku: 0,
  });
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [selecionados, setSelecionados] = useState<Set<string>>(() => new Set());
  const [imprimindo, setImprimindo] = useState(false);
  const [postandoKey, setPostandoKey] = useState<string | null>(null);
  const [marcandoSelecionados, setMarcandoSelecionados] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const qs = new URLSearchParams({ orgId, status: subaba, limit: String(pageSize), page: String(page) });
      if (fornecedorFiltro) qs.set("fornecedorId", fornecedorFiltro);
      const res = await fetch(`/api/org/cd/pedidos?${qs.toString()}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao carregar pedidos.");
      setPacotes(Array.isArray(data.pacotes) ? data.pacotes : []);
      setPendencias(Array.isArray(data.pendencias) ? data.pendencias : []);
      setTotal(typeof data.total === "number" ? data.total : 0);
      if (data.abas) {
        setAbasCount({
          todos: data.abas.todos ?? 0,
          buffer: data.abas.buffer ?? 0,
          nota_fiscal: data.abas.nota_fiscal ?? 0,
          pra_enviar: data.abas.pra_enviar ?? 0,
          retirada: data.abas.retirada ?? 0,
          enviados: data.abas.enviados ?? 0,
          erro: data.abas.erro ?? 0,
          sem_estoque: data.abas.sem_estoque ?? 0,
          bloqueado: data.abas.bloqueado ?? 0,
          fora_catalogo: data.abas.fora_catalogo ?? 0,
          anuncio_sem_sku: data.abas.anuncio_sem_sku ?? 0,
        });
      }
      setSelecionados(new Set());
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao carregar pedidos.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, subaba, fornecedorFiltro, page, pageSize]);

  // Trocar aba ou filtro de fornecedor sempre volta pra página 1 — senão o operador fica
  // "preso" numa página 5 vazia depois de filtrar.
  useEffect(() => {
    setPage(1);
  }, [subaba, fornecedorFiltro]);

  function toggleSelecionado(packKey: string) {
    setSelecionados((prev) => {
      const next = new Set(prev);
      if (next.has(packKey)) next.delete(packKey);
      else next.add(packKey);
      return next;
    });
  }

  const todosSelecionadosNaPagina = pacotes.length > 0 && pacotes.every((p) => selecionados.has(p.pack_key));

  function alternarSelecionarTodos() {
    setSelecionados((prev) => {
      if (pacotes.length > 0 && pacotes.every((p) => prev.has(p.pack_key))) return new Set();
      return new Set(pacotes.map((p) => p.pack_key));
    });
  }

  async function imprimirSelecionados() {
    if (selecionados.size === 0) return;
    setImprimindo(true);
    setError(null);
    setSuccess(null);
    try {
      const headers = await authHeaders();
      const ids = pacotes.filter((p) => selecionados.has(p.pack_key)).flatMap((p) => p.pernas.map((perna) => perna.pedido_id));
      const res = await fetch(`/api/org/cd/pacotes-multi-fornecedor/etiqueta`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ orgId, ids }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error ?? "Erro ao gerar etiquetas.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      setSuccess("Etiqueta(s) gerada(s) — confira a nova aba. Já marcadas como impressas.");
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao gerar etiquetas.");
    } finally {
      setImprimindo(false);
    }
  }

  async function marcarPostado(pacote: PacoteDespacho) {
    setPostandoKey(pacote.pack_key);
    setError(null);
    setSuccess(null);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/org/cd/pacotes-multi-fornecedor/marcar-postado`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ orgId, ids: pacote.pernas.map((p) => p.pedido_id) }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao marcar como postado.");
      setSuccess("Pacote marcado como postado.");
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao marcar como postado.");
    } finally {
      setPostandoKey(null);
    }
  }

  async function marcarPostadoSelecionados() {
    if (selecionados.size === 0) return;
    setMarcandoSelecionados(true);
    setError(null);
    setSuccess(null);
    try {
      const headers = await authHeaders();
      const ids = pacotes.filter((p) => selecionados.has(p.pack_key)).flatMap((p) => p.pernas.map((perna) => perna.pedido_id));
      const res = await fetch(`/api/org/cd/pacotes-multi-fornecedor/marcar-postado`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ orgId, ids }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao marcar como postado.");
      setSuccess(`${selecionados.size} pacote${selecionados.size > 1 ? "s" : ""} marcado${selecionados.size > 1 ? "s" : ""} como postado.`);
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao marcar como postado.");
    } finally {
      setMarcandoSelecionados(false);
    }
  }

  const totalPaginas = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={fornecedorFiltro} onChange={(e) => setFornecedorFiltro(e.target.value)} className="u-input h-9 max-w-xs text-sm">
          <option value="">Todos os fornecedores do CD</option>
          {fornecedoresCd.map((f) => (
            <option key={f.id} value={f.id}>{f.nome}</option>
          ))}
        </select>
        <button
          type="button"
          onClick={load}
          className="rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10"
        >
          Atualizar
        </button>
      </div>

      {/* Mesma faixa de abas (ícone + label + contagem, scroll horizontal numa linha só,
          nunca quebra) de app/fornecedor/pedidos.tsx — não misturada com filtro/Atualizar. */}
      <div
        ref={abasDrag.ref}
        onPointerDown={abasDrag.onPointerDown}
        onClickCapture={abasDrag.onClickCapture}
        className="dropcore-tabs-scroll flex items-center gap-5 overflow-x-auto border-b border-[var(--card-border)] px-1"
      >
        {PEDIDOS_SUBABAS.map((s) => {
          const ativo = subaba === s.key;
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => setSubaba(s.key)}
              className={cn(
                "-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 pb-2.5 pt-1 text-sm font-medium transition-colors",
                ativo
                  ? "border-emerald-500 text-emerald-600 dark:text-emerald-400"
                  : "border-transparent text-[var(--muted)] hover:text-[var(--foreground)]"
              )}
            >
              <s.Icon className="h-4 w-4 shrink-0" />
              {s.label}{" "}
              <span className="whitespace-nowrap">
                (<span className="inline-block min-w-[2ch] text-right tabular-nums">{abasCount[s.key]}</span>)
              </span>
            </button>
          );
        })}
      </div>

      {error && <Alert variant="danger">{error}</Alert>}
      {success && <Alert variant="success">{success}</Alert>}

      {subaba === "buffer" && (
        <p className="text-[12px] text-[var(--muted)]">
          O Mercado Livre ainda não liberou a etiqueta real desses pedidos — o sistema tenta buscar de novo a cada 15min automaticamente. Nada pra fazer aqui ainda, só esperar.
        </p>
      )}
      {subaba === "nota_fiscal" && (
        <p className="text-[12px] text-[var(--muted)]">
          Falta o SELLER emitir a nota fiscal dessa venda (a venda é na conta ML dele) — o Mercado Livre não libera a etiqueta sem isso. Não é fila de espera: cobre o seller; se a nota fiscal nunca sair, o próprio ML cancela o pedido.
        </p>
      )}
      {PENDENCIA_SUBABAS.has(subaba) && (
        <p className="text-[12px] text-[var(--muted)]">
          Pedido travado antes de despachar (saldo do seller, estoque, SKU sem vínculo) — só o seller ou o fornecedor resolve, não dá pra agir aqui. Serve pra você saber por que um produto que já está no CD ainda não sai.
        </p>
      )}

      {(subaba === "pra_enviar" || subaba === "retirada") && !loading && pacotes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-3">
          <label className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--foreground)]">
            <input
              type="checkbox"
              checked={todosSelecionadosNaPagina}
              onChange={alternarSelecionarTodos}
              className="rounded border-neutral-300 dark:border-neutral-600"
            />
            Selecionar todos desta página ({pacotes.length})
          </label>

          {/* Também na aba "Para retirar": etiqueta marcada como impressa mas que não saiu
              na impressora (pop-up bloqueado, papel, etc.) precisa de reimpressão — a API
              já suporta e não duplica o carimbo de impressa (caso real Vinz 16/12). */}
          {selecionados.size > 0 && (subaba === "pra_enviar" || subaba === "retirada") && (
            <button
              type="button"
              onClick={imprimirSelecionados}
              disabled={imprimindo}
              className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {imprimindo
                ? "Gerando..."
                : `${subaba === "retirada" ? "Reimprimir" : "Imprimir"} etiqueta (${selecionados.size} pacote${selecionados.size > 1 ? "s" : ""})`}
            </button>
          )}

          {selecionados.size > 0 && subaba === "retirada" && (
            <button
              type="button"
              onClick={marcarPostadoSelecionados}
              disabled={marcandoSelecionados}
              className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {marcandoSelecionados ? "Marcando..." : `Marcar como postado (${selecionados.size} pacote${selecionados.size > 1 ? "s" : ""})`}
            </button>
          )}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-[var(--muted)]">Carregando...</p>
      ) : subaba === "todos" && pacotes.length === 0 && pendencias.length === 0 ? (
        <Card padding="lg" className="text-center text-[var(--muted)]">
          {fornecedoresCd.length === 0 ? "Nenhum fornecedor marcado como CD ainda." : "Nenhum pedido aqui."}
        </Card>
      ) : subaba !== "todos" && PENDENCIA_SUBABAS.has(subaba) && pendencias.length === 0 ? (
        <Card padding="lg" className="text-center text-[var(--muted)]">
          Nenhuma pendência agora.
        </Card>
      ) : subaba !== "todos" && !PENDENCIA_SUBABAS.has(subaba) && pacotes.length === 0 ? (
        <Card padding="lg" className="text-center text-[var(--muted)]">
          {fornecedoresCd.length === 0 ? "Nenhum fornecedor marcado como CD ainda." : "Nenhum pedido aqui."}
        </Card>
      ) : (
        <>
        {(subaba === "todos" || PENDENCIA_SUBABAS.has(subaba)) && pendencias.length > 0 && (
          <div className="space-y-2">
            {pendencias.map((p) => (
              <article key={p.pedido_id} className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-[var(--foreground)]">
                      {p.seller_nome ?? "—"} <span className="text-neutral-500">· {p.nome_produto ?? "—"}</span>
                    </p>
                    <p className="mt-0.5 text-xs text-neutral-500">{formatDateTime(p.criado_em)}</p>
                  </div>
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium",
                      PENDENCIA_STATUS_PILL[p.status] ?? "bg-neutral-100 text-[var(--muted)] dark:bg-neutral-800"
                    )}
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                    {PENDENCIA_STATUS_LABEL[p.status] ?? p.status}
                  </span>
                </div>
                <dl className="mt-2.5 grid grid-cols-2 gap-2 text-sm">
                  <div>
                    <dt className="text-xs text-neutral-500">Fornecedor</dt>
                    <dd className="font-medium">{p.fornecedor_nome ?? "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-neutral-500">Valor</dt>
                    <dd className="font-medium">{p.valor_total != null ? formatMoney(p.valor_total) : "—"}</dd>
                  </div>
                  {p.marketplace_numero && (
                    <div>
                      <dt className="text-xs text-neutral-500">Pedido marketplace</dt>
                      <dd className="font-mono text-xs">{p.marketplace_numero}</dd>
                    </div>
                  )}
                  {p.motivo_bloqueio && (
                    <div className="col-span-2">
                      <dt className="text-xs text-neutral-500">Motivo</dt>
                      <dd>{p.motivo_bloqueio}</dd>
                    </div>
                  )}
                </dl>
              </article>
            ))}
          </div>
        )}
        {(subaba === "todos" || !PENDENCIA_SUBABAS.has(subaba)) && pacotes.length > 0 && (
        <div className="space-y-2">
          {pacotes.map((pacote) => {
            const efetivoBucket = pacote.bucket ?? subaba;
            const badge =
              efetivoBucket === "buffer"
                ? { label: "Etiqueta em buffer (ML)", className: "bg-violet-100 text-violet-900 dark:bg-violet-950/40 dark:text-violet-300" }
                : efetivoBucket === "nota_fiscal"
                  ? { label: "Nota fiscal pendente", className: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300" }
                  : efetivoBucket === "enviados"
                    ? { label: "Postado", className: "bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300" }
                    : efetivoBucket === "retirada"
                      ? { label: "Etiqueta impressa", className: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300" }
                      : { label: "Aguardando postagem", className: cn(AMBER_PREMIUM_TEXT_PRIMARY, "bg-[#fffbeb] dark:bg-amber-950/50") };
            return (
              <article
                key={pacote.pack_key}
                className={cn(
                  "rounded-2xl border p-3.5",
                  pacote.multi_fornecedor
                    ? "border-fuchsia-400/60 bg-fuchsia-50/40 dark:border-fuchsia-600/50 dark:bg-fuchsia-950/15"
                    : "border-[var(--card-border)] bg-[var(--card)]"
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    {subaba !== "todos" && (efetivoBucket === "pra_enviar" || efetivoBucket === "retirada") && (
                      <input
                        type="checkbox"
                        checked={selecionados.has(pacote.pack_key)}
                        onChange={() => toggleSelecionado(pacote.pack_key)}
                        aria-label={`Selecionar pacote ${pacote.marketplace_numero_principal ?? pacote.pack_key}`}
                        className="mt-1 shrink-0 rounded border-neutral-300 dark:border-neutral-600"
                      />
                    )}
                    <div className="min-w-0">
                      <p className="truncate font-medium text-[var(--foreground)]">
                        {pacote.seller_nome} <span className="text-neutral-500">· {pacote.marketplace_numero_principal ?? pacote.pack_key}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-neutral-500">{formatDateTime(pacote.criado_em)}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {pacote.multi_fornecedor && (
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-fuchsia-100 px-2 py-1 text-[11px] font-medium text-fuchsia-900 dark:bg-fuchsia-950/40 dark:text-fuchsia-300">
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                        {pacote.pernas.length} fornecedores — 1 etiqueta só
                      </span>
                    )}
                    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium", badge.className)}>
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                      {badge.label}
                    </span>
                    {efetivoBucket !== "enviados" && formatPrazoDespacho(pacote.sla_prazo_despacho) ? (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium",
                          prazoDespachoVencido(pacote.sla_prazo_despacho!)
                            ? PRAZO_DESPACHO_VENCIDO_BADGE_CLASS
                            : PRAZO_DESPACHO_BADGE_CLASS
                        )}
                        title="Prazo de despacho do marketplace — depois desse horário o pedido conta como atrasado."
                      >
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                        {prazoDespachoVencido(pacote.sla_prazo_despacho!)
                          ? `Despacho atrasado — era ${formatPrazoDespacho(pacote.sla_prazo_despacho)}`
                          : `Despachar até ${formatPrazoDespacho(pacote.sla_prazo_despacho)}`}
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="mt-2.5 space-y-2">
                  {pacote.pernas.map((perna) => (
                    <div key={perna.pedido_id} className="rounded-xl border border-[var(--card-border)]/70 bg-[var(--muted)]/5 p-3">
                      <p className="text-xs font-semibold text-[var(--foreground)]">{perna.fornecedor_nome}</p>
                      <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
                        <div>
                          <dt className="text-xs text-neutral-500">Produto</dt>
                          <dd className="font-medium">
                            {perna.itens.length > 1 ? `${perna.itens.length} itens` : perna.itens[0]?.nome_produto ?? "—"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-neutral-500">Cor/Tamanho</dt>
                          <dd>
                            {perna.itens.length > 1
                              ? "—"
                              : `${perna.itens[0]?.cor ?? "—"} · ${perna.itens[0]?.tamanho ?? "—"}`}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-neutral-500">Quantidade</dt>
                          <dd>{perna.itens.reduce((soma, it) => soma + it.quantidade, 0)}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-neutral-500">Valor</dt>
                          <dd className="font-medium">{formatMoney(perna.valor_fornecedor)}</dd>
                        </div>
                        {perna.marketplace_numero && (
                          <div className="col-span-2">
                            <dt className="text-xs text-neutral-500">Pedido marketplace</dt>
                            <dd className="font-mono text-xs">{perna.marketplace_numero}</dd>
                          </div>
                        )}
                      </dl>
                      {perna.itens.length > 1 && (
                        <ul className="mt-2 flex flex-wrap gap-1.5">
                          {perna.itens.map((it, idx) => (
                            <li
                              key={idx}
                              title={it.sku}
                              className="rounded-lg bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                            >
                              {it.nome_produto ?? it.sku} · {[it.cor, it.tamanho].filter(Boolean).join(" · ") || it.sku} × {it.quantidade}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>

                {efetivoBucket === "retirada" && (
                  <div className="mt-2.5 flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:justify-end">
                    <button
                      type="button"
                      onClick={() => marcarPostado(pacote)}
                      disabled={postandoKey === pacote.pack_key}
                      className="w-full rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                    >
                      {postandoKey === pacote.pack_key ? "Marcando..." : "Marcar como postado"}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
        )}
        </>
      )}

      {!loading && (subaba === "todos" ? pacotes.length + pendencias.length > 0 : PENDENCIA_SUBABAS.has(subaba) ? pendencias.length > 0 : pacotes.length > 0) && (
        <div className="flex flex-col items-center gap-2 pt-1 sm:flex-row sm:justify-between">
          <p className="text-xs text-[var(--muted)]">
            Total <span className="font-semibold text-[var(--foreground)]">{total}</span>{" "}
            {subaba === "todos" || PENDENCIA_SUBABAS.has(subaba) ? `pedido${total !== 1 ? "s" : ""}` : `pacote${total !== 1 ? "s" : ""}`}
          </p>
          {subaba !== "todos" && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                aria-label="Página anterior"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ‹
              </button>
              <span className="text-[11px] text-[var(--muted)]">{page}/{totalPaginas}</span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPaginas, p + 1))}
                disabled={page >= totalPaginas}
                aria-label="Próxima página"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                ›
              </button>
              <select
                value={pageSize}
                onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}
                className="u-input h-8 text-[11px]"
              >
                {PAGE_SIZE_OPCOES.map((n) => (
                  <option key={n} value={n}>{n}/página</option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Devolução de pedido de fornecedor do CD: a peça devolvida chega fisicamente no CD da
 * DropCore (não na casa do fornecedor), então é a equipe do CD que confirma recebimento ou
 * contesta (com evidência) dentro da janela de 72h — mesma RPC/regra do portal do
 * fornecedor, só muda quem aperta o botão.
 */
function DevolucoesCd({
  orgId,
  fornecedoresCd,
  authHeaders,
}: {
  orgId: string;
  fornecedoresCd: Fornecedor[];
  authHeaders: () => Promise<Record<string, string>>;
}) {
  const [fornecedorId, setFornecedorId] = useState("");
  const [devolucoes, setDevolucoes] = useState<DevolucaoCd[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [confirmandoId, setConfirmandoId] = useState<string | null>(null);
  const [contestarAlvo, setContestarAlvo] = useState<DevolucaoCd | null>(null);

  useEffect(() => {
    if (!fornecedorId && fornecedoresCd.length > 0) setFornecedorId(fornecedoresCd[0].id);
  }, [fornecedoresCd, fornecedorId]);

  async function load() {
    if (!fornecedorId) return;
    setLoading(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const qs = new URLSearchParams({ orgId, fornecedorId });
      const res = await fetch(`/api/org/cd/devolucoes?${qs.toString()}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao carregar devoluções.");
      setDevolucoes(Array.isArray(data.devolucoes) ? data.devolucoes : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao carregar devoluções.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, fornecedorId]);

  async function confirmar(id: string) {
    setConfirmandoId(id);
    setError(null);
    setSuccess(null);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/org/cd/devolucoes/${id}/confirmar`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ orgId, fornecedorId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao confirmar.");
      setSuccess(data?.mensagem ?? "Devolução confirmada.");
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao confirmar.");
    } finally {
      setConfirmandoId(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select value={fornecedorId} onChange={(e) => setFornecedorId(e.target.value)} className="u-input h-9 max-w-xs text-sm">
          {fornecedoresCd.length === 0 && <option value="">Nenhum fornecedor do CD</option>}
          {fornecedoresCd.map((f) => (
            <option key={f.id} value={f.id}>{f.nome}</option>
          ))}
        </select>
        <Button variant="secondary" size="sm" onClick={load}>Atualizar</Button>
      </div>

      {error && <Alert variant="danger">{error}</Alert>}
      {success && <Alert variant="success">{success}</Alert>}

      {loading ? (
        <p className="text-sm text-[var(--muted)]">Carregando...</p>
      ) : devolucoes.length === 0 ? (
        <Card padding="lg" className="text-center text-[var(--muted)]">
          {fornecedoresCd.length === 0 ? "Nenhum fornecedor marcado como CD ainda." : "Nenhuma devolução pendente."}
        </Card>
      ) : (
        <div className="space-y-3">
          {devolucoes.map((d) => (
            <article key={d.id} className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-medium text-[var(--foreground)]">{formatMoney(d.valor_fornecedor)}</p>
                  <p className="mt-1 text-sm text-neutral-500">Devolução aberta em {formatDateTime(d.data_evento)}</p>
                  <p className="mt-1 text-sm text-neutral-500">
                    {d.entrega_confirmada_em
                      ? `Peça chegou no CD em ${formatDateTime(d.entrega_confirmada_em)} — prazo até ${formatDateTime(d.prazo_final ?? d.entrega_confirmada_em)}`
                      : "Aguardando o Mercado Livre confirmar a chegada física da peça — prazo ainda não começou a contar."}
                  </p>
                </div>
                {d.contestado && (
                  <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-amber-100 px-2 py-1 text-[11px] font-medium text-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                    Contestado — aguardando decisão do admin
                  </span>
                )}
              </div>

              {d.contestado && d.fornecedor_contestacao_texto && (
                <p className="mt-3 rounded-lg bg-neutral-100 px-3 py-2 text-sm text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
                  &ldquo;{d.fornecedor_contestacao_texto}&rdquo;
                </p>
              )}

              {!d.contestado && (
                <div className="mt-3 flex flex-col gap-1.5 sm:flex-row sm:flex-wrap sm:justify-end">
                  <button
                    type="button"
                    onClick={() => setContestarAlvo(d)}
                    className="w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 sm:w-auto"
                  >
                    Contestar
                  </button>
                  <button
                    type="button"
                    onClick={() => confirmar(d.id)}
                    disabled={confirmandoId === d.id}
                    className="w-full rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
                  >
                    {confirmandoId === d.id ? "Confirmando..." : "Confirmar recebimento"}
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {contestarAlvo && (
        <ContestarDevolucaoModal
          orgId={orgId}
          fornecedorId={fornecedorId}
          devolucao={contestarAlvo}
          authHeaders={authHeaders}
          onClose={() => setContestarAlvo(null)}
          onSuccess={() => { setContestarAlvo(null); setSuccess("Contestação registrada. O admin vai revisar o caso."); load(); }}
        />
      )}
    </div>
  );
}

function ContestarDevolucaoModal({
  orgId,
  fornecedorId,
  devolucao,
  authHeaders,
  onClose,
  onSuccess,
}: {
  orgId: string;
  fornecedorId: string;
  devolucao: DevolucaoCd;
  authHeaders: () => Promise<Record<string, string>>;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [texto, setTexto] = useState("");
  const [arquivos, setArquivos] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function enviar() {
    if (!texto.trim()) {
      setError("Explique o que aconteceu.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const formData = new FormData();
      formData.append("orgId", orgId);
      formData.append("fornecedorId", fornecedorId);
      formData.append("texto", texto.trim());
      for (const arquivo of arquivos) formData.append("evidencias", arquivo);
      const res = await fetch(`/api/org/cd/devolucoes/${devolucao.id}/contestar`, {
        method: "POST",
        headers,
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao registrar contestação.");
      onSuccess();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao registrar contestação.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalOverlay onBackdropClick={onClose}>
      <div className={cn(MODAL_PANEL_BODY_CLASS, "p-5 space-y-3")}>
        <p className="font-semibold text-[var(--foreground)]">Contestar devolução — {formatMoney(devolucao.valor_fornecedor)}</p>
        <p className="text-[12px] text-[var(--muted)]">Explique o que aconteceu (defeito, produto errado, caixa vazia) e anexe foto/vídeo da peça recebida no CD. O admin decide com base nessa evidência.</p>

        <div>
          <label className="block text-xs text-[var(--muted)] mb-1">O que aconteceu</label>
          <textarea
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            rows={4}
            className="u-input w-full text-sm"
            placeholder="Ex: peça chegou com defeito de costura, não é a cor anunciada..."
          />
        </div>

        <div>
          <label className="block text-xs text-[var(--muted)] mb-1">Evidências (foto/vídeo, opcional, até 6)</label>
          <input
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm"
            onChange={(e) => setArquivos(Array.from(e.target.files ?? []).slice(0, 6))}
            className="block w-full text-sm text-[var(--foreground)]"
          />
          {arquivos.length > 0 && <p className="mt-1 text-[12px] text-[var(--muted)]">{arquivos.length} arquivo(s) selecionado(s)</p>}
        </div>

        {error && <p className="text-[12px] text-[var(--danger)]">{error}</p>}

        <div className="flex gap-2 pt-1">
          <Button variant="danger" onClick={enviar} disabled={saving}>
            {saving ? "Enviando..." : "Registrar contestação"}
          </Button>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
        </div>
      </div>
    </ModalOverlay>
  );
}

function HistoricoCd({
  orgId,
  fornecedoresCd,
  authHeaders,
}: {
  orgId: string;
  fornecedoresCd: Fornecedor[];
  authHeaders: () => Promise<Record<string, string>>;
}) {
  const [movimentos, setMovimentos] = useState<Movimento[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fornecedorFiltro, setFornecedorFiltro] = useState("");
  const [page, setPage] = useState(0);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const headers = await authHeaders();
      const qs = new URLSearchParams({ orgId, page: String(page), perPage: "30" });
      if (fornecedorFiltro) qs.set("fornecedorId", fornecedorFiltro);
      const res = await fetch(`/api/org/cd/historico?${qs.toString()}`, { headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Erro ao carregar histórico.");
      setMovimentos(Array.isArray(data.movimentos) ? data.movimentos : []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro ao carregar histórico.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, fornecedorFiltro, page]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={fornecedorFiltro}
          onChange={(e) => { setFornecedorFiltro(e.target.value); setPage(0); }}
          className="u-input h-9 max-w-xs text-sm"
        >
          <option value="">Todos os fornecedores do CD</option>
          {fornecedoresCd.map((f) => (
            <option key={f.id} value={f.id}>{f.nome}</option>
          ))}
        </select>
        <Button variant="secondary" size="sm" onClick={load}>Atualizar</Button>
      </div>

      {error && <Alert variant="danger">{error}</Alert>}

      {loading ? (
        <p className="text-sm text-[var(--muted)]">Carregando...</p>
      ) : movimentos.length === 0 ? (
        <Card padding="lg" className="text-center text-[var(--muted)]">Nenhuma movimentação encontrada.</Card>
      ) : (
        <div className="space-y-2">
          {movimentos.map((m) => {
            const { titulo, tagTexto, tagTone } = movimentoTituloETag(m);
            const tagClass =
              tagTone === "success"
                ? "text-emerald-600 dark:text-emerald-400"
                : tagTone === "danger"
                  ? "text-[var(--danger)]"
                  : "text-[var(--muted)]";
            return (
              <article key={m.id} className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4">
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div>
                    <p className="font-semibold text-[var(--foreground)]">
                      {titulo} — {m.sku} ({m.nome_produto ?? "—"})
                    </p>
                    <p className="text-[12px] text-[var(--muted)]">
                      {m.fornecedor_nome} · {m.cor ?? "—"}/{m.tamanho ?? "—"} · {formatDateTime(m.criado_em)}
                      {m.tipo === "baixa_manual" && m.motivo && <> · {cdBaixaMotivoLabel(m.motivo)}</>}
                      {m.observacao && <> · {m.observacao}</>}
                    </p>
                  </div>
                  <span className={cn("inline-flex items-center gap-1.5 text-[12px] font-medium", tagClass)}>
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                    {tagTexto}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0}>
          Anterior
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setPage((p) => p + 1)} disabled={movimentos.length < 30}>
          Próxima
        </Button>
      </div>
    </div>
  );
}
