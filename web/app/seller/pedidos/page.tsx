"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import { SellerNav } from "../SellerNav";
import { PedidoCardSkeleton } from "@/components/ui/Skeleton";
import { SellerPageHeader } from "@/components/seller/SellerPageHeader";
import {
  AMBER_PREMIUM_SHELL,
  AMBER_PREMIUM_SURFACE_TRANSPARENT,
  AMBER_PREMIUM_TEXT_PRIMARY,
} from "@/lib/amberPremium";
import {
  DANGER_PREMIUM_SHELL,
  DANGER_PREMIUM_SURFACE_TRANSPARENT,
  DANGER_PREMIUM_TEXT_PRIMARY,
  INFO_PREMIUM_TEXT_PRIMARY,
} from "@/lib/semanticPremium";
import { paiKeyDoSku } from "@/lib/skuPaiKey";
import { ModalOverlay } from "@/components/ui/ModalOverlay";
import { MODAL_PANEL_BODY_CLASS } from "@/lib/modalOverlay";
import {
  SELLER_SALDO_CRITICO_ACCENT_BAR,
  SELLER_SALDO_CRITICO_BODY,
  SELLER_SALDO_CRITICO_CARD_SURFACE,
  SELLER_SALDO_CRITICO_ICON_STROKE,
  SELLER_SALDO_CRITICO_ICON_WRAP,
  SELLER_SALDO_CRITICO_INNER_PAD,
  SELLER_SALDO_CRITICO_TITLE,
} from "@/lib/dangerSellerSaldoCriticoUi";
import { AmberPremiumCallout } from "@/components/ui/AmberPremiumCallout";
import { IconClipboard, IconAjuste, IconBox, IconArrowRight, IconDevolucao, IconCheck, IconX, IconClock, IconPackage } from "@/components/seller/Icons";
import { PeriodoPersonalizadoModal } from "@/components/fornecedor/PeriodoPersonalizadoModal";
import { useDragScroll } from "@/lib/useDragScroll";
import { useVisibilityAwareInterval } from "@/lib/useVisibilityAwareInterval";
import { cn } from "@/lib/utils";

// Padrão compacto de toolbar — mesmo teste de web/app/fornecedor/pedidos/page.tsx
// (ver skill dropcore-layout, seção "Botão de ação compacto").
const btnSecondaryCompactClass =
  "rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10";

/** Grupo de abas da tela — mesmo tratamento de web/app/fornecedor/pedidos/page.tsx. "Pendências"
 * junta os status que precisam de ação do seller + a reserva sintética "aguardando pagamento"
 * (que a API soma à parte, não vem de `pedidos.status`). O filtro sintético antigo
 * "etiqueta_buffer_ml" não virou aba — a info continua no banner do próprio card. */
const ABAS = [
  { key: "todos", label: "Todos", statuses: null as string[] | null, Icon: IconClipboard, bufferMl: null as "somente" | "excluir" | null, etiquetaImpressa: null as "somente" | "excluir" | null, notaFiscal: null as "somente" | "excluir" | null },
  { key: "buffer", label: "Buffer", statuses: ["enviado"], Icon: IconClock, bufferMl: "somente" as "somente" | "excluir" | null, etiquetaImpressa: null as "somente" | "excluir" | null, notaFiscal: null as "somente" | "excluir" | null },
  { key: "nota_fiscal", label: "Nota fiscal pendente", statuses: ["enviado"], Icon: IconAjuste, bufferMl: null as "somente" | "excluir" | null, etiquetaImpressa: null as "somente" | "excluir" | null, notaFiscal: "somente" as "somente" | "excluir" | null },
  { key: "pendencias", label: "Pendências", statuses: ["bloqueado", "produto_nao_vinculado", "anuncio_sem_sku", "pendente_estoque", "erro_saldo"], Icon: IconAjuste, bufferMl: null as "somente" | "excluir" | null, etiquetaImpressa: null as "somente" | "excluir" | null, notaFiscal: null as "somente" | "excluir" | null },
  { key: "pra_enviar", label: "Pra enviar", statuses: ["enviado"], Icon: IconBox, bufferMl: "excluir" as "somente" | "excluir" | null, etiquetaImpressa: "excluir" as "somente" | "excluir" | null, notaFiscal: "excluir" as "somente" | "excluir" | null },
  { key: "retirada", label: "Para retirar", statuses: ["enviado"], Icon: IconPackage, bufferMl: null as "somente" | "excluir" | null, etiquetaImpressa: "somente" as "somente" | "excluir" | null, notaFiscal: null as "somente" | "excluir" | null },
  { key: "enviados", label: "Enviados", statuses: ["aguardando_repasse"], Icon: IconArrowRight, bufferMl: null as "somente" | "excluir" | null, etiquetaImpressa: null as "somente" | "excluir" | null, notaFiscal: null as "somente" | "excluir" | null },
  { key: "devolucao", label: "Devolução", statuses: ["em_devolucao", "devolvido", "devolucao_sem_fornecedor", "devolucao_nao_procede", "troca_em_andamento", "troca_concluida"], Icon: IconDevolucao, bufferMl: null as "somente" | "excluir" | null, etiquetaImpressa: null as "somente" | "excluir" | null, notaFiscal: null as "somente" | "excluir" | null },
  { key: "concluidos", label: "Concluídos", statuses: ["entregue"], Icon: IconCheck, bufferMl: null as "somente" | "excluir" | null, etiquetaImpressa: null as "somente" | "excluir" | null, notaFiscal: null as "somente" | "excluir" | null },
  { key: "cancelados", label: "Cancelados", statuses: ["cancelado"], Icon: IconX, bufferMl: null as "somente" | "excluir" | null, etiquetaImpressa: null as "somente" | "excluir" | null, notaFiscal: null as "somente" | "excluir" | null },
] as const;
type AbaKey = (typeof ABAS)[number]["key"];

function abaFromStatusParam(raw: string | null): AbaKey {
  if (!raw) return "todos";
  const exata = ABAS.find((a) => a.key === raw);
  if (exata) return exata.key;
  const porStatus = ABAS.find((a) => (a.statuses as readonly string[] | null)?.includes(raw));
  return porStatus?.key ?? (raw === "aguardando_pagamento" ? "pendencias" : "todos");
}

/** Números de página com reticências pra não estourar a barra quando há muitas páginas. */
function getPageNumbers(current: number, total: number): (number | "...")[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: (number | "...")[] = [1];
  if (current > 3) pages.push("...");
  for (let p = Math.max(2, current - 1); p <= Math.min(total - 1, current + 1); p++) pages.push(p);
  if (current < total - 2) pages.push("...");
  pages.push(total);
  return pages;
}

type PedidoItem = { sku: string; quantidade: number; nome_produto: string | null };

type Pedido = {
  id: string;
  nome_produto: string | null;
  valor_total: number;
  preco_venda: number | null;
  status: string;
  motivo_bloqueio: string | null;
  cancelado_motivo?: string | null;
  criado_em: string;
  referencia_externa: string | null;
  tracking_codigo: string | null;
  metodo_envio: string | null;
  marketplace_numero: string | null;
  comprador_nome: string | null;
  comprador_cidade: string | null;
  comprador_uf: string | null;
  comprador_fone: string | null;
  itens: PedidoItem[];
  tem_etiqueta: boolean;
  etiqueta_tentativas: number;
  etiqueta_impressa_em?: string | null;
  etiqueta_liberada_em?: string | null;
  canal_venda?: string | null;
  etiqueta_ml_previsao?: string | null;
  /** Pacote original do ML — pode ser compartilhado por 2+ cards quando os status
   * divergem (card não funde, mas ainda é visualmente agrupado). */
  marketplace_pack_id?: string | null;
  /** Preenchido só no pedido de REPOSIÇÃO de uma troca — aponta pro pedido original. */
  pedido_origem_troca_id?: string | null;
  /** Preenchido só no pedido ORIGINAL de uma troca — aponta pra reposição. */
  pedido_reposicao_id?: string | null;
  pedido_reposicao_marketplace_numero?: string | null;
  /** ML devolveu causa "invoice_pending" na última tentativa de etiqueta — falta o
   * SELLER emitir a nota fiscal (a venda é na conta ML dele; correção 2026-12-07, antes
   * dizia fornecedor, errado). Ação, não espera — o ML pode cancelar se a NF nunca sair. */
  nota_fiscal_pendente?: boolean;
};

/** Devolução em aberto desse seller — só pra mostrar se o fornecedor já contestou (achado
 * real 2026-11-15: seller não tinha visibilidade nenhuma disso, mesmo admin/fornecedor já
 * vendo o motivo da contestação). */
type Devolucao = {
  id: string;
  pedido_id: string | null;
  contestado: boolean;
  fornecedor_contestacao_texto: string | null;
  entrega_confirmada_em: string | null;
};

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function formatDate(s: string) {
  return new Date(s).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** `referencia_externa` carrega o prefixo de origem real (`ml:`, ver mercadoLivrePedidoIngest.ts). */
function referenciaExternaLabel(ref: string | null): string {
  if (ref?.startsWith("ml:")) return "Ref. ML";
  return "Ref. externa";
}

/**
 * Título do card sem repetir o nome do produto uma vez por item — usa o nome deduplicado
 * dos itens (não o `nome_produto` do pedido, que às vezes já vem concatenado do marketplace).
 * Mesmo padrão de web/app/fornecedor/pedidos/page.tsx (`tituloPedido`).
 */
function tituloPedido(p: Pedido): string {
  const itens = p.itens ?? [];
  const nomesUnicos = [...new Set(itens.map((it) => (it.nome_produto ?? "").trim()).filter(Boolean))];
  if (nomesUnicos.length === 0) {
    const skuList = itens.map((i) => i.sku).filter(Boolean).join(", ");
    return p.nome_produto?.trim() || skuList || "Pedido";
  }
  if (nomesUnicos.length === 1) {
    return itens.length > 1 ? `${nomesUnicos[0]} · ${itens.length} itens` : nomesUnicos[0];
  }
  const outros = nomesUnicos.length - 1;
  return `${nomesUnicos[0]} + ${outros} outro${outros > 1 ? "s" : ""}`;
}

const statusLabel: Record<string, string> = {
  pendente_estoque: "Aguardando estoque",
  bloqueado: "Bloqueado",
  produto_nao_vinculado: "Fora do catálogo",
  anuncio_sem_sku: "Anúncio sem SKU",
  enviado: "Aguardando postagem",
  aguardando_repasse: "Postado",
  entregue: "Entregue",
  em_devolucao: "Em devolução",
  devolvido: "Devolvido",
  devolucao_sem_fornecedor: "Devolução — fornecedor não confirmado",
  devolucao_nao_procede: "Devolução negada (venda mantida)",
  troca_em_andamento: "Troca — aguardando confirmação",
  troca_concluida: "Troca concluída",
  cancelado: "Cancelado",
  erro_saldo: "Erro de saldo",
  aguardando_pagamento: "Aguardando pagamento",
  etiqueta_buffer_ml: "Etiqueta em buffer (ML)",
};

// Status = informação, não ação: sem borda, fundo suave + bolinha (bg-current) em vez de
// pílula com contorno (mesmo padrão de web/app/fornecedor/pedidos/page.tsx).
const STATUS_PILL: Record<string, string> = {
  bloqueado: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
  pendente_estoque: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
  produto_nao_vinculado: cn(INFO_PREMIUM_TEXT_PRIMARY, "bg-neutral-100 dark:bg-neutral-800/40"),
  anuncio_sem_sku: cn(AMBER_PREMIUM_TEXT_PRIMARY, "bg-[#fffbeb] dark:bg-amber-950/50"),
  enviado: cn(AMBER_PREMIUM_TEXT_PRIMARY, "bg-[#fffbeb] dark:bg-amber-950/50"),
  aguardando_repasse: "bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300",
  entregue: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300",
  em_devolucao: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
  devolvido: "bg-violet-100 text-violet-700 dark:bg-violet-950/40 dark:text-violet-300",
  devolucao_sem_fornecedor: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
  devolucao_nao_procede: "bg-slate-100 text-slate-800 dark:bg-slate-800/40 dark:text-slate-300",
  troca_em_andamento: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300",
  troca_concluida: "bg-cyan-100 text-cyan-800 dark:bg-cyan-950/40 dark:text-cyan-300",
  erro_saldo: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
  aguardando_pagamento: cn(AMBER_PREMIUM_TEXT_PRIMARY, "bg-[#fffbeb] dark:bg-amber-950/50"),
  cancelado: "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300",
};

// Cor própria (roxo) pra distinguir "etiqueta em buffer do ML" de um "aguardando postagem"
// genérico — não é uma pendência real, é o próprio ML segurando por causa de capacidade de
// transportadora, então nem faz sentido usar âmbar (que aqui sempre significa "precisa agir").
const ML_BUFFER_BADGE_CLASS = "bg-violet-100 text-violet-900 dark:bg-violet-950/40 dark:text-violet-300";
const ML_BUFFER_SURFACE_TRANSPARENT = "border border-violet-500/40 bg-transparent dark:border-violet-400/45 dark:bg-transparent";

// Nota fiscal pendente é AÇÃO do próprio seller (a NF da venda é dele), não espera — mesma cor de "precisa agir"
// (erro_saldo/bloqueado), não a cor neutra do buffer.
const NOTA_FISCAL_BADGE_CLASS = "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300";
const NOTA_FISCAL_TEXT_PRIMARY = "text-red-800 dark:text-red-300";
const NOTA_FISCAL_SURFACE_TRANSPARENT = "border border-red-500/40 bg-transparent dark:border-red-400/45 dark:bg-transparent";

// Selo de "etiqueta recém-liberada, ainda não impressa" — mesmo pedido que acabou de sair
// do buffer (ou chegou agora por qualquer caminho) priorizado no topo da lista
// (fn_seller_pedidos_lista); emerald porque é notícia boa, já pode avisar o fornecedor.
const ETIQUETA_LIBERADA_BADGE_CLASS = "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300";
function etiquetaRecemLiberada(p: Pedido): boolean {
  return p.status === "enviado" && p.tem_etiqueta && !p.etiqueta_impressa_em && Boolean(p.etiqueta_liberada_em);
}
const ML_BUFFER_SHELL =
  "border border-violet-500/30 bg-violet-500/15 ring-1 ring-violet-500/10 dark:border-violet-400/40 dark:bg-violet-500/12 dark:ring-violet-400/15";
const ML_BUFFER_TEXT_PRIMARY = "text-violet-900 dark:text-violet-300";
const NOTA_FISCAL_SHELL =
  "border border-red-500/30 bg-red-500/15 ring-1 ring-red-500/10 dark:border-red-400/40 dark:bg-red-500/12 dark:ring-red-400/15";

export default function SellerPedidosPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [devolucoesPendentes, setDevolucoesPendentes] = useState<Devolucao[]>([]);
  const [abaAtiva, setAbaAtiva] = useState<AbaKey>(() => abaFromStatusParam(searchParams.get("status")));
  const [abaContagens, setAbaContagens] = useState<Record<AbaKey, number>>({
    todos: 0, pendencias: 0, pra_enviar: 0, buffer: 0, nota_fiscal: 0, retirada: 0, enviados: 0, devolucao: 0, concluidos: 0, cancelados: 0,
  });
  const [buscaProdutoInput, setBuscaFornecedorInput] = useState("");
  const [buscaProdutoAplicada, setBuscaFornecedorAplicada] = useState("");
  const [periodo, setPeriodo] = useState<"todos" | "hoje" | "7d" | "30d" | "custom">("todos");
  const [customDe, setCustomDe] = useState("");
  const [customAte, setCustomAte] = useState("");
  const [modalPeriodoAberto, setModalPeriodoAberto] = useState(false);
  const abasDrag = useDragScroll<HTMLDivElement>();

  useEffect(() => {
    const t = setTimeout(() => setBuscaFornecedorAplicada(buscaProdutoInput.trim()), 400);
    return () => clearTimeout(t);
  }, [buscaProdutoInput]);

  function periodoParaIntervalo(p: typeof periodo): { desde: string | null; ate: string | null } {
    if (p === "todos") return { desde: null, ate: null };
    if (p === "custom") {
      const desde = customDe ? new Date(`${customDe}T00:00:00`).toISOString() : null;
      const ate = customAte ? new Date(`${customAte}T23:59:59.999`).toISOString() : null;
      return { desde, ate };
    }
    const agora = new Date();
    if (p === "hoje") {
      const inicioHoje = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate());
      return { desde: inicioHoje.toISOString(), ate: null };
    }
    const dias = p === "7d" ? 7 : 30;
    return { desde: new Date(agora.getTime() - dias * 24 * 60 * 60 * 1000).toISOString(), ate: null };
  }
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [totalPedidos, setTotalPedidos] = useState(0);
  const destaqueId = searchParams.get("destaque");
  const pedidoRefs = useRef<Record<string, HTMLElement | null>>({});
  const [etiquetaLinkInputs, setEtiquetaLinkInputs] = useState<Record<string, string>>({});
  const [etiquetaLinkSaving, setEtiquetaLinkSaving] = useState<Record<string, boolean>>({});
  const [etiquetaLinkError, setEtiquetaLinkError] = useState<Record<string, string>>({});
  const [etiquetaModo, setEtiquetaModo] = useState<Record<string, "link" | "arquivo">>({});
  const [etiquetaFileInputs, setEtiquetaFileInputs] = useState<Record<string, File | null>>({});
  const [chamandoAdminId, setChamandoAdminId] = useState<string | null>(null);
  const [adminChamadoIds, setAdminChamadoIds] = useState<Set<string>>(new Set());
  const [etiquetaModalPedidoId, setEtiquetaModalPedidoId] = useState<string | null>(null);
  const [bloqueioModalPedidoId, setBloqueioModalPedidoId] = useState<string | null>(null);

  async function salvarEtiquetaLink(pedidoId: string) {
    const url = (etiquetaLinkInputs[pedidoId] ?? "").trim();
    setEtiquetaLinkError((prev) => ({ ...prev, [pedidoId]: "" }));
    if (!/^https:\/\/.+/i.test(url)) {
      setEtiquetaLinkError((prev) => ({ ...prev, [pedidoId]: "Cole um link válido (https://...)." }));
      return;
    }
    setEtiquetaLinkSaving((prev) => ({ ...prev, [pedidoId]: true }));
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        router.replace("/seller/login");
        return;
      }
      const res = await fetch(`/api/seller/pedidos/${pedidoId}/etiqueta-link`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ url }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? "Erro ao salvar link.");
      await load();
      setEtiquetaModalPedidoId(null);
    } catch (e: unknown) {
      setEtiquetaLinkError((prev) => ({
        ...prev,
        [pedidoId]: e instanceof Error ? e.message : "Erro inesperado.",
      }));
    } finally {
      setEtiquetaLinkSaving((prev) => ({ ...prev, [pedidoId]: false }));
    }
  }

  async function enviarEtiquetaArquivo(pedidoId: string) {
    const file = etiquetaFileInputs[pedidoId];
    setEtiquetaLinkError((prev) => ({ ...prev, [pedidoId]: "" }));
    if (!file) {
      setEtiquetaLinkError((prev) => ({ ...prev, [pedidoId]: "Selecione o arquivo PDF da etiqueta." }));
      return;
    }
    setEtiquetaLinkSaving((prev) => ({ ...prev, [pedidoId]: true }));
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        router.replace("/seller/login");
        return;
      }
      const form = new FormData();
      form.set("file", file);
      const res = await fetch(`/api/seller/pedidos/${pedidoId}/etiqueta-link`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${session.access_token}` },
        body: form,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? "Erro ao enviar o arquivo.");
      await load();
      setEtiquetaModalPedidoId(null);
    } catch (e: unknown) {
      setEtiquetaLinkError((prev) => ({
        ...prev,
        [pedidoId]: e instanceof Error ? e.message : "Erro inesperado.",
      }));
    } finally {
      setEtiquetaLinkSaving((prev) => ({ ...prev, [pedidoId]: false }));
    }
  }

  async function chamarAdmin(pedidoId: string) {
    setChamandoAdminId(pedidoId);
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        router.replace("/seller/login");
        return;
      }
      const res = await fetch(`/api/seller/pedidos/${pedidoId}/chamar-admin`, {
        method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      if (!res.ok) throw new Error("Erro ao chamar admin.");
      setAdminChamadoIds((prev) => new Set(prev).add(pedidoId));
    } catch {
      // silencioso — botão só volta a ficar clicável, seller pode tentar de novo
    } finally {
      setChamandoAdminId(null);
    }
  }

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const {
        data: { session },
      } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        router.replace("/seller/login");
        return;
      }
      const abaDef = ABAS.find((a) => a.key === abaAtiva);
      const statuses = abaDef?.statuses ?? null;
      const params = new URLSearchParams();
      if (statuses) params.set("status", statuses.join(","));
      if (abaDef?.bufferMl) params.set("buffer_ml", abaDef.bufferMl);
      if (abaDef?.etiquetaImpressa) params.set("etiqueta_impressa", abaDef.etiquetaImpressa);
      if (abaDef?.notaFiscal) params.set("nota_fiscal", abaDef.notaFiscal);
      if (buscaProdutoAplicada) params.set("produto", buscaProdutoAplicada);
      const { desde, ate } = periodoParaIntervalo(periodo);
      if (desde) params.set("desde", desde);
      if (ate) params.set("ate", ate);
      // Com destaque (link de notificação), busca uma janela maior em vez de só a
      // página atual — o pedido notificado pode não estar entre os `pageSize` mais
      // recentes (mesmo padrão de web/app/fornecedor/pedidos/page.tsx).
      params.set("page", destaqueId ? "1" : String(page));
      params.set("limit", destaqueId ? "300" : String(pageSize));
      const res = await fetch(`/api/seller/pedidos?${params.toString()}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j?.error ?? "Erro ao carregar pedidos.");
      }
      const json = await res.json();
      setPedidos(json.items ?? []);
      setTotalPedidos(typeof json.total === "number" ? json.total : (json.items ?? []).length);
      if (json.abas) {
        setAbaContagens({
          todos: json.abas.todos ?? 0,
          pendencias: json.abas.pendencias ?? 0,
          pra_enviar: json.abas.pra_enviar ?? 0,
          buffer: json.abas.buffer ?? 0,
          nota_fiscal: json.abas.nota_fiscal ?? 0,
          retirada: json.abas.retirada ?? 0,
          enviados: json.abas.enviados ?? 0,
          devolucao: json.abas.devolucao ?? 0,
          concluidos: json.abas.concluidos ?? 0,
          cancelados: json.abas.cancelados ?? 0,
        });
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro inesperado.");
    } finally {
      setLoading(false);
    }
  }

  async function loadDevolucoesPendentes() {
    const { data: { session } } = await supabaseBrowser.auth.getSession();
    if (!session?.access_token) return;
    const res = await fetch("/api/seller/devolucoes", {
      headers: { Authorization: `Bearer ${session.access_token}` },
      cache: "no-store",
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) setDevolucoesPendentes(json.devolucoes ?? []);
  }

  useEffect(() => {
    if (periodo === "custom" && !customDe && !customAte) return;
    void load();
    if (abaAtiva === "devolucao") void loadDevolucoesPendentes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abaAtiva, page, pageSize, buscaProdutoAplicada, periodo, customDe, customAte]);

  useEffect(() => {
    setPage(1);
  }, [buscaProdutoAplicada, periodo, customDe, customAte]);

  // Atualiza a lista sozinha a cada 60s (mesmo ritmo do sino de notificação) — sem isso o
  // seller só via pedido novo clicando em "Atualizar Pedidos" ou recarregando a página.
  // Pausa com o modal de período customizado aberto, pra não puxar o tapete no meio.
  useVisibilityAwareInterval(() => void load(), 60_000, modalPeriodoAberto);

  /** "Esta variação não está habilitada; ative a cor no catálogo." — texto legado de
   * pedidos bloqueados antes da remoção do teto/gate de habilitação (2026-11-08); o cron
   * de retry já reprocessa esses pedidos automaticamente, isto só ajuda o link a apontar
   * direto pro produto certo enquanto esse reprocessamento não roda. */
  function bloqueioResolverInfo(p: Pedido): { href: string } {
    const porSkuNaoHabilitado = (p.motivo_bloqueio ?? "").includes("não está habilitada");
    const href = porSkuNaoHabilitado
      ? `/seller/produtos?abrir=${encodeURIComponent(paiKeyDoSku(p.itens[0]?.sku))}`
      : "/seller/produtos";
    return { href };
  }

  useEffect(() => {
    if (destaqueId && pedidos.length > 0 && !loading) {
      const el = pedidoRefs.current[destaqueId];
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [destaqueId, pedidos, loading]);

  function renderConteudoPedido(p: Pedido) {
              const comprador = [p.comprador_nome, p.comprador_cidade, p.comprador_uf].filter(Boolean).join(" · ");
              // Etiqueta em buffer do próprio ML (não é "aguardando postagem" real — ver
              // caixa abaixo) merece badge própria, senão parece que está parado sem motivo.
              // Exclui nota fiscal pendente (causa diferente, não é fila do ML).
              const etiquetaEmBufferMl = p.status === "enviado" && !p.tem_etiqueta && p.canal_venda === "mercado_livre" && !p.nota_fiscal_pendente;
              // ML devolveu causa "invoice_pending" — falta o PRÓPRIO seller emitir a
              // nota fiscal, é ação dele, não espera (correção 2026-12-07).
              const faltaNotaFiscal = p.status === "enviado" && !p.tem_etiqueta && p.canal_venda === "mercado_livre" && Boolean(p.nota_fiscal_pendente);
              // TikTok Shop: a etiqueta também chega sozinha (cron de 15 min, Fase 5) —
              // mesma lógica de "aguardando, não parado" do buffer do ML.
              const etiquetaACaminhoTts = p.status === "enviado" && !p.tem_etiqueta && p.canal_venda === "tiktok_shop";

    return (
      <>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-[var(--foreground)]">{tituloPedido(p)}</p>
                      <p className="mt-1 text-sm text-neutral-500">{formatDate(p.criado_em)}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <span
                        className={cn(
                          "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium",
                          faltaNotaFiscal
                            ? NOTA_FISCAL_BADGE_CLASS
                            : etiquetaEmBufferMl || etiquetaACaminhoTts
                              ? ML_BUFFER_BADGE_CLASS
                              : STATUS_PILL[p.status] ?? "bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                        )}
                      >
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                        {faltaNotaFiscal ? "Nota fiscal pendente" : etiquetaEmBufferMl ? "Etiqueta em buffer (ML)" : etiquetaACaminhoTts ? "Etiqueta a caminho (TikTok)" : statusLabel[p.status] ?? p.status}
                      </span>
                      {etiquetaRecemLiberada(p) ? (
                        <span
                          className={cn(
                            "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-[11px] font-medium",
                            ETIQUETA_LIBERADA_BADGE_CLASS
                          )}
                          title="Etiqueta ficou pronta — fornecedor já pode imprimir e despachar."
                        >
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                          Etiqueta liberada
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                    <div>
                      <dt className="text-neutral-500">Custo total</dt>
                      <dd className="text-base font-semibold text-[var(--foreground)]">
                        {BRL.format(Number(p.valor_total ?? 0))}
                      </dd>
                    </div>
                    {p.preco_venda != null && p.preco_venda > 0 ? (
                      <div>
                        <dt className="text-neutral-500">Vendido por</dt>
                        <dd className="text-base font-semibold text-emerald-600 dark:text-emerald-400">
                          {BRL.format(p.preco_venda)}
                        </dd>
                      </div>
                    ) : null}
                    {p.marketplace_numero ? (
                      <div>
                        <dt className="text-neutral-500">Pedido marketplace</dt>
                        <dd className="font-mono text-xs sm:text-sm">{p.marketplace_numero}</dd>
                      </div>
                    ) : null}
                    <div>
                      <dt className="text-neutral-500">{referenciaExternaLabel(p.referencia_externa)}</dt>
                      <dd className="font-mono text-xs sm:text-sm">{p.referencia_externa ?? "—"}</dd>
                    </div>
                    {p.pedido_origem_troca_id ? (
                      <div className="col-span-2">
                        <dd className="text-xs font-medium text-cyan-700 dark:text-cyan-400">↩ Reposição de troca</dd>
                      </div>
                    ) : null}
                    {p.pedido_reposicao_id ? (
                      <div className="col-span-2">
                        <dd className="text-xs font-medium">
                          <a href={`/seller/pedidos?destaque=${p.pedido_reposicao_id}`} className="text-cyan-700 underline hover:no-underline dark:text-cyan-400">
                            ↪ Reposição enviada{p.pedido_reposicao_marketplace_numero ? `: ${p.pedido_reposicao_marketplace_numero}` : ""}
                          </a>
                        </dd>
                      </div>
                    ) : null}
                    {p.tracking_codigo ? (
                      <div>
                        <dt className="text-neutral-500">Rastreio</dt>
                        <dd className="font-mono text-xs">{p.tracking_codigo}</dd>
                      </div>
                    ) : null}
                    <div className="col-span-2">
                      <dt className="text-neutral-500">Cliente / entrega</dt>
                      <dd>{comprador || "—"}</dd>
                      {p.comprador_fone ? <dd className="text-neutral-600 dark:text-neutral-400">{p.comprador_fone}</dd> : null}
                    </div>
                  </dl>

                  {p.itens.length > 1 ? (
                    <ul className="mt-3 flex flex-wrap gap-2">
                      {p.itens.map((item, idx) => (
                        <li
                          key={`${p.id}-${item.sku}-${idx}`}
                          className="rounded-lg bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                        >
                          {item.sku} × {item.quantidade}
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  {etiquetaEmBufferMl && (
                    <div className={cn(ML_BUFFER_SURFACE_TRANSPARENT, "mt-3 flex items-start gap-3 rounded-xl px-3 py-2.5")}>
                      <span
                        className={cn(
                          ML_BUFFER_SHELL,
                          ML_BUFFER_TEXT_PRIMARY,
                          "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
                        )}
                      >
                        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <circle cx="12" cy="12" r="10" />
                          <line x1="12" y1="8" x2="12" y2="12" />
                          <line x1="12" y1="16" x2="12.01" y2="16" />
                        </svg>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cn(ML_BUFFER_TEXT_PRIMARY, "block text-sm font-semibold")}>
                          Etiqueta ainda não liberada pelo Mercado Livre
                        </span>
                        <span className="mt-0.5 block text-xs text-[var(--muted)]">
                          {p.etiqueta_ml_previsao
                            ? `Previsão de liberação: ${formatDate(p.etiqueta_ml_previsao)}. `
                            : ""}
                          É automático (buffer de transportadora do próprio ML) — não precisa fazer nada.
                        </span>
                      </span>
                    </div>
                  )}

                  {faltaNotaFiscal && (
                    <div className={cn(NOTA_FISCAL_SURFACE_TRANSPARENT, "mt-3 flex items-start gap-3 rounded-xl px-3 py-2.5")}>
                      <span
                        className={cn(
                          NOTA_FISCAL_SHELL,
                          NOTA_FISCAL_TEXT_PRIMARY,
                          "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
                        )}
                      >
                        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <circle cx="12" cy="12" r="10" />
                          <line x1="12" y1="8" x2="12" y2="12" />
                          <line x1="12" y1="16" x2="12.01" y2="16" />
                        </svg>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cn(NOTA_FISCAL_TEXT_PRIMARY, "block text-sm font-semibold")}>
                          Falta você emitir a nota fiscal desta venda
                        </span>
                        <span className="mt-0.5 block text-xs text-[var(--muted)]">
                          O Mercado Livre não libera a etiqueta sem a nota fiscal — emita a NF desta venda na sua
                          conta/emissor. Se a nota fiscal nunca sair, o próprio ML cancela o pedido.
                        </span>
                      </span>
                    </div>
                  )}

                  {p.status === "enviado" && !p.tem_etiqueta && p.canal_venda !== "mercado_livre" && p.canal_venda !== "tiktok_shop" && (
                      <button
                        type="button"
                        onClick={() => setEtiquetaModalPedidoId(p.id)}
                        className={cn(
                          AMBER_PREMIUM_SURFACE_TRANSPARENT,
                          "mt-3 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-[var(--muted)]/5",
                        )}
                      >
                        <span
                          className={cn(
                            AMBER_PREMIUM_SHELL,
                            AMBER_PREMIUM_TEXT_PRIMARY,
                            "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
                          )}
                        >
                          <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
                            <line x1="12" y1="9" x2="12" y2="13" />
                            <line x1="12" y1="17" x2="12.01" y2="17" />
                          </svg>
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={cn(AMBER_PREMIUM_TEXT_PRIMARY, "block text-sm font-semibold")}>Etiqueta pendente</span>
                        </span>
                        <span
                          className={cn(
                            AMBER_PREMIUM_TEXT_PRIMARY,
                            "shrink-0 rounded-md border border-current px-2.5 py-1.5 text-[11px] font-semibold",
                          )}
                        >
                          Resolver
                        </span>
                      </button>
                    )}

                  {p.status === "pendente_estoque" ? (
                    <p className="mt-3 text-sm text-amber-800 dark:text-amber-200">
                      Aguardando estoque no DropCore. O fornecedor precisa repor saldo.
                    </p>
                  ) : null}

                  {p.status === "produto_nao_vinculado" && p.motivo_bloqueio ? (
                    <p className={cn(INFO_PREMIUM_TEXT_PRIMARY, "mt-3 text-sm")}>{p.motivo_bloqueio}</p>
                  ) : null}

                  {p.status === "anuncio_sem_sku" && p.motivo_bloqueio ? (
                    <p className={cn(AMBER_PREMIUM_TEXT_PRIMARY, "mt-3 text-sm")}>{p.motivo_bloqueio}</p>
                  ) : null}

                  {(p.status === "produto_nao_vinculado" || p.status === "anuncio_sem_sku" || p.status === "devolucao_sem_fornecedor") && (
                    <div className="mt-3">
                      {adminChamadoIds.has(p.id) ? (
                        <span className="inline-flex items-center gap-1.5 rounded-md bg-[var(--muted)]/10 px-2.5 py-1.5 text-[11px] font-semibold text-[var(--muted)]">
                          Admin avisado — aguarde a resolução
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => chamarAdmin(p.id)}
                          disabled={chamandoAdminId === p.id}
                          className="rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {chamandoAdminId === p.id ? "Chamando..." : "Chamar Admin pra resolver"}
                        </button>
                      )}
                    </div>
                  )}

                  {p.status === "bloqueado" && p.motivo_bloqueio ? (
                    <button
                      type="button"
                      onClick={() => setBloqueioModalPedidoId(p.id)}
                      className={cn(
                        DANGER_PREMIUM_SURFACE_TRANSPARENT,
                        "mt-3 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-[var(--muted)]/5",
                      )}
                    >
                      <span
                        className={cn(
                          DANGER_PREMIUM_SHELL,
                          DANGER_PREMIUM_TEXT_PRIMARY,
                          "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
                        )}
                      >
                        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <circle cx="12" cy="12" r="10" />
                          <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
                        </svg>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cn(DANGER_PREMIUM_TEXT_PRIMARY, "block text-sm font-semibold")}>Pedido bloqueado</span>
                      </span>
                      <span
                        className={cn(
                          DANGER_PREMIUM_TEXT_PRIMARY,
                          "shrink-0 rounded-md border border-current px-2.5 py-1.5 text-[11px] font-semibold",
                        )}
                      >
                        Resolver
                      </span>
                    </button>
                  ) : null}

                  {p.status === "em_devolucao" && (() => {
                    const devolucao = devolucoesPendentes.find((d) => d.pedido_id === p.id);
                    if (!devolucao?.contestado) return null;
                    return (
                      <div className={cn(DANGER_PREMIUM_SURFACE_TRANSPARENT, "mt-3 rounded-xl px-3 py-2.5")}>
                        <p className={cn(DANGER_PREMIUM_TEXT_PRIMARY, "text-sm font-semibold")}>Fornecedor contestou a devolução</p>
                        {devolucao.fornecedor_contestacao_texto ? (
                          <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-300">{devolucao.fornecedor_contestacao_texto}</p>
                        ) : null}
                        <p className="mt-1 text-xs text-neutral-500">O admin vai revisar e decidir — sem ação necessária da sua parte.</p>
                      </div>
                    );
                  })()}

                  {p.status === "cancelado" && p.cancelado_motivo === "ml_sem_sync" ? (
                    <div className={cn(DANGER_PREMIUM_SURFACE_TRANSPARENT, "mt-3 flex items-start gap-3 rounded-xl px-3 py-2.5")}>
                      <span
                        className={cn(
                          DANGER_PREMIUM_SHELL,
                          DANGER_PREMIUM_TEXT_PRIMARY,
                          "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                        )}
                      >
                        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <circle cx="12" cy="12" r="10" />
                          <line x1="15" y1="9" x2="9" y2="15" />
                          <line x1="9" y1="9" x2="15" y2="15" />
                        </svg>
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cn(DANGER_PREMIUM_TEXT_PRIMARY, "block text-sm font-semibold")}>
                          Cancelado pelo Mercado Livre
                        </span>
                        <span className="mt-0.5 block text-xs text-neutral-600 dark:text-neutral-300">
                          O ML cancelou antes da postagem (etiqueta nunca liberada — confira se a nota fiscal foi
                          emitida a tempo). O saldo bloqueado já foi devolvido ao seu saldo disponível.
                        </span>
                      </span>
                    </div>
                  ) : null}

                  {p.status === "erro_saldo" ? (
                    <div role="status" className={cn("relative mt-3 overflow-hidden rounded-xl", SELLER_SALDO_CRITICO_CARD_SURFACE)}>
                      <div className={SELLER_SALDO_CRITICO_ACCENT_BAR} aria-hidden />
                      <div className={SELLER_SALDO_CRITICO_INNER_PAD}>
                        <div className="flex flex-wrap items-center justify-between gap-3 py-3 pr-3">
                          <div className="flex min-w-0 items-start gap-2.5">
                            <span className={SELLER_SALDO_CRITICO_ICON_WRAP}>
                              <svg
                                className={SELLER_SALDO_CRITICO_ICON_STROKE}
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                aria-hidden
                              >
                                <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                                <line x1="12" y1="9" x2="12" y2="13" />
                                <line x1="12" y1="17" x2="12.01" y2="17" />
                              </svg>
                            </span>
                            <div className="min-w-0">
                              <p className={SELLER_SALDO_CRITICO_TITLE}>Saldo insuficiente para este pedido</p>
                              <p className={SELLER_SALDO_CRITICO_BODY}>
                                Pedido não processado por falta de saldo na hora da venda.
                              </p>
                            </div>
                          </div>
                          <Link
                            href="/seller/dashboard?recarregar=1"
                            className="w-full shrink-0 rounded-md bg-[var(--danger)] px-2.5 py-1.5 text-center text-[11px] font-semibold text-white shadow-sm transition-colors hover:opacity-90 dark:bg-red-500 dark:hover:bg-red-400 dark:hover:opacity-100 dark:shadow-red-950/50 dark:ring-1 dark:ring-inset dark:ring-white/20 sm:w-auto"
                          >
                            Recarregar créditos
                          </Link>
                        </div>
                      </div>
                    </div>
                  ) : null}

      </>
    );
  }

  // Itens do mesmo pacote ML com status diferentes não fundem num card só (ver backend,
  // app/api/seller/pedidos/route.ts) — mas ainda vieram da mesma caixa/comprador, então
  // agrupa visualmente aqui: só junta pedidos ADJACENTES na lista que compartilham o mesmo
  // marketplace_pack_id (a ordenação por data já deixa os irmãos um do lado do outro).
  const gruposPedidos: Pedido[][] = [];
  for (const p of pedidos) {
    const ultimoGrupo = gruposPedidos[gruposPedidos.length - 1];
    const ultimoPack = ultimoGrupo?.[0]?.marketplace_pack_id;
    if (ultimoGrupo && p.marketplace_pack_id && p.marketplace_pack_id === ultimoPack) {
      ultimoGrupo.push(p);
    } else {
      gruposPedidos.push([p]);
    }
  }

  return (
    <div className="bg-[var(--background)] text-[var(--foreground)] app-bg pb-5">
      <SellerNav active="pedidos" wide />
      <main className="dropcore-shell-6xl mx-auto px-4 pt-20 pb-5 sm:px-6 sm:pt-24 md:pb-7">
        <SellerPageHeader
          surface="hero"
          title="Seus pedidos"
          subtitle={
            <>
              Pedidos importados do marketplace.{" "}
              <span className="font-medium text-[var(--foreground)]">O extrato financeiro continua no Dashboard.</span>
            </>
          }
        />

        {error ? (
          <AmberPremiumCallout className="mb-4" title="Erro">
            {error}
          </AmberPremiumCallout>
        ) : null}

        <div
          ref={abasDrag.ref}
          onPointerDown={abasDrag.onPointerDown}
          onClickCapture={abasDrag.onClickCapture}
          className="dropcore-tabs-scroll mb-3 flex items-center gap-5 overflow-x-auto border-b border-[var(--card-border)] px-1"
        >
          {ABAS.map((aba) => {
            const ativo = abaAtiva === aba.key;
            return (
              <button
                key={aba.key}
                type="button"
                onClick={() => {
                  setPage(1);
                  setAbaAtiva(aba.key);
                }}
                className={cn(
                  "-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 pb-2.5 pt-1 text-sm font-medium transition-colors",
                  ativo
                    ? "border-emerald-500 text-emerald-600 dark:text-emerald-400"
                    : "border-transparent text-[var(--muted)] hover:text-[var(--foreground)]"
                )}
              >
                <aba.Icon className="h-4 w-4 shrink-0" />
                {aba.label}{" "}
                <span className="whitespace-nowrap">
                  (<span className="inline-block min-w-[2ch] text-right tabular-nums">{abaContagens[aba.key]}</span>)
                </span>
              </button>
            );
          })}
        </div>

        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-xs">
            <svg className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              type="text"
              value={buscaProdutoInput}
              onChange={(e) => setBuscaFornecedorInput(e.target.value)}
              placeholder="Buscar por produto..."
              aria-label="Buscar por produto"
              className="w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] py-1.5 pl-8 pr-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            />
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1">
            {([
              { key: "todos", label: "Tudo" },
              { key: "hoje", label: "Hoje" },
              { key: "7d", label: "7 dias" },
              { key: "30d", label: "30 dias" },
            ] as const).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setPeriodo(opt.key)}
                className={cn(
                  "rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors",
                  periodo === opt.key
                    ? "bg-emerald-600 text-white shadow-sm"
                    : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                )}
              >
                {opt.label}
              </button>
            ))}
            <div className="relative">
              <button
                type="button"
                onClick={() => setModalPeriodoAberto((v) => !v)}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] font-semibold transition-colors",
                  periodo === "custom"
                    ? "bg-emerald-600 text-white shadow-sm"
                    : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                )}
              >
                <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <rect width="18" height="18" x="3" y="4" rx="2" />
                  <path d="M3 10h18M8 2v4M16 2v4" />
                </svg>
                {periodo === "custom" && customDe
                  ? `${customDe.split("-").slice(1).reverse().join("/")}${customAte && customAte !== customDe ? ` - ${customAte.split("-").slice(1).reverse().join("/")}` : ""}`
                  : "Personalizado"}
                <svg className={cn("h-3 w-3 shrink-0 opacity-70 transition-transform", modalPeriodoAberto && "rotate-180")} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
              {modalPeriodoAberto ? (
                <PeriodoPersonalizadoModal
                  deInicial={customDe}
                  ateInicial={customAte}
                  onFechar={() => setModalPeriodoAberto(false)}
                  onAplicar={(de, ate) => {
                    setCustomDe(de);
                    setCustomAte(ate);
                    setPeriodo("custom");
                    setModalPeriodoAberto(false);
                  }}
                />
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className={cn(btnSecondaryCompactClass)}
            >
              {loading ? "Carregando..." : "Atualizar"}
            </button>
          </div>
        </div>

        {loading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <PedidoCardSkeleton key={i} fields={4} />
            ))}
          </div>
        ) : pedidos.length === 0 ? (
          <div className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-8 text-center">
            <p className="text-sm font-medium text-neutral-600 dark:text-neutral-400">Nenhum pedido encontrado</p>
            <p className="mt-2 text-sm text-neutral-500">
              Quando um cliente comprar no seu anúncio, o pedido aparece aqui automaticamente.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {gruposPedidos.map((grupo) =>
              grupo.length === 1 ? (
                <article
                  key={grupo[0].id}
                  ref={(el) => { pedidoRefs.current[grupo[0].id] = el; }}
                  className={cn(
                    "rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4 sm:p-5 transition-shadow",
                    destaqueId === grupo[0].id ? "ring-2 ring-emerald-500 ring-offset-2 ring-offset-[var(--background)]" : ""
                  )}
                >
                  {renderConteudoPedido(grupo[0])}
                </article>
              ) : (
                <div
                  key={grupo[0].marketplace_pack_id ?? grupo[0].id}
                  className="divide-y divide-[var(--card-border)] overflow-hidden rounded-2xl border border-[var(--card-border)] bg-[var(--card)]"
                >
                  {grupo.map((p) => (
                    <div
                      key={p.id}
                      ref={(el) => { pedidoRefs.current[p.id] = el; }}
                      className={cn(
                        "p-4 sm:p-5 transition-shadow",
                        destaqueId === p.id ? "ring-2 ring-emerald-500 ring-offset-2 ring-offset-[var(--background)]" : ""
                      )}
                    >
                      {renderConteudoPedido(p)}
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
        )}

        {!loading && pedidos.length > 0 ? (
          <div className="mt-4 flex flex-col items-center gap-3 pt-1 sm:flex-row sm:justify-between">
            <p className="text-xs text-[var(--muted)]">
              Total <span className="font-semibold text-[var(--foreground)]">{totalPedidos}</span> pedido{totalPedidos !== 1 ? "s" : ""}
            </p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPage((prev) => Math.max(1, prev - 1))}
                disabled={page <= 1}
                aria-label="Página anterior"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
              {getPageNumbers(page, Math.max(1, Math.ceil(totalPedidos / pageSize))).map((p, idx) =>
                p === "..." ? (
                  <span key={`ellipsis-${idx}`} className="px-1 text-xs text-[var(--muted)]">
                    …
                  </span>
                ) : (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPage(p)}
                    aria-current={p === page ? "page" : undefined}
                    className={cn(
                      "flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold transition-colors",
                      p === page
                        ? "bg-emerald-600 text-white"
                        : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                    )}
                  >
                    {p}
                  </button>
                )
              )}
              <button
                type="button"
                onClick={() => setPage((prev) => Math.min(Math.max(1, Math.ceil(totalPedidos / pageSize)), prev + 1))}
                disabled={page >= Math.max(1, Math.ceil(totalPedidos / pageSize))}
                aria-label="Próxima página"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>
              <div className="relative ml-1.5 shrink-0">
                <div
                  aria-hidden
                  className="pointer-events-none flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)]"
                >
                  {pageSize}/página
                  <svg className="h-3.5 w-3.5 shrink-0 opacity-70" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </div>
                <select
                  aria-label="Itens por página"
                  value={pageSize}
                  onChange={(e) => {
                    setPage(1);
                    setPageSize(Number(e.target.value));
                  }}
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                >
                  <option value={20}>20/página</option>
                  <option value={50}>50/página</option>
                  <option value={100}>100/página</option>
                  <option value={300}>300/página</option>
                </select>
              </div>
            </div>
          </div>
        ) : null}
      </main>

      {etiquetaModalPedidoId && (() => {
        const p = pedidos.find((x) => x.id === etiquetaModalPedidoId);
        if (!p) return null;
        const modo = etiquetaModo[p.id] ?? "link";
        return (
          <ModalOverlay onBackdropClick={() => setEtiquetaModalPedidoId(null)} panelClassName="max-w-lg">
            <div className="flex items-center justify-between border-b border-[var(--card-border)] px-5 py-4">
              <h3 className="font-semibold text-[var(--foreground)]">Etiqueta não chegou automaticamente</h3>
              <button
                type="button"
                onClick={() => setEtiquetaModalPedidoId(null)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-xl leading-none text-[var(--muted)] hover:bg-[var(--muted)]/10"
              >
                ×
              </button>
            </div>
            <div className={cn(MODAL_PANEL_BODY_CLASS, "p-4")}>
              <AmberPremiumCallout title={modo === "link" ? "Cole o link da etiqueta" : "Envie o arquivo PDF da etiqueta"}>
                <div className="space-y-3">
                  <p>
                    {p.etiqueta_tentativas > 0
                      ? `Já tentamos buscar automaticamente ${p.etiqueta_tentativas}x sem sucesso. `
                      : "Ainda não conseguimos buscar a etiqueta automaticamente. "}
                    Entre no painel do marketplace e pegue a etiqueta deste pedido pra não travar o envio.{" "}
                    <strong className="text-[var(--foreground)]">
                      Se o marketplace só baixar o PDF pro seu computador (sem te dar um link) — comum em pedidos
                      Shopee — use a opção &quot;Arquivo PDF&quot; abaixo.
                    </strong>
                  </p>
                  <p className="font-medium text-[var(--foreground)]">
                    Confira antes de enviar: o número do pedido no marketplace tem que ser{" "}
                    <span className="font-mono">{p.referencia_externa ?? "—"}</span> — etiqueta de
                    pedido errado sai pro endereço/produto errado.
                  </p>

                  <div role="tablist" aria-label="Como enviar a etiqueta" className="inline-flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={modo === "link"}
                      onClick={() => setEtiquetaModo((prev) => ({ ...prev, [p.id]: "link" }))}
                      className={cn(
                        "rounded-full px-3.5 py-1.5 text-[11px] font-medium transition",
                        modo === "link"
                          ? "bg-emerald-600 text-white shadow-sm"
                          : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--foreground)]",
                      )}
                    >
                      Link
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={modo === "arquivo"}
                      onClick={() => setEtiquetaModo((prev) => ({ ...prev, [p.id]: "arquivo" }))}
                      className={cn(
                        "rounded-full px-3.5 py-1.5 text-[11px] font-medium transition",
                        modo === "arquivo"
                          ? "bg-emerald-600 text-white shadow-sm"
                          : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--foreground)]",
                      )}
                    >
                      Arquivo PDF
                    </button>
                  </div>

                  {modo === "link" ? (
                    <div className="flex flex-col gap-1.5 sm:flex-row">
                      <input
                        type="url"
                        placeholder="Cole aqui o link da etiqueta (https://...)"
                        value={etiquetaLinkInputs[p.id] ?? ""}
                        onChange={(e) =>
                          setEtiquetaLinkInputs((prev) => ({ ...prev, [p.id]: e.target.value }))
                        }
                        disabled={etiquetaLinkSaving[p.id]}
                        className="w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-sm text-[var(--foreground)]"
                      />
                      <button
                        type="button"
                        onClick={() => salvarEtiquetaLink(p.id)}
                        disabled={etiquetaLinkSaving[p.id]}
                        className="w-full shrink-0 rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 sm:w-auto"
                      >
                        {etiquetaLinkSaving[p.id] ? "Salvando..." : "Salvar link"}
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1.5 sm:flex-row">
                      <input
                        type="file"
                        accept="application/pdf"
                        onChange={(e) =>
                          setEtiquetaFileInputs((prev) => ({ ...prev, [p.id]: e.target.files?.[0] ?? null }))
                        }
                        disabled={etiquetaLinkSaving[p.id]}
                        className="w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-sm text-[var(--foreground)] file:mr-2 file:rounded file:border-0 file:bg-[var(--muted)]/15 file:px-2 file:py-1 file:text-xs file:font-semibold"
                      />
                      <button
                        type="button"
                        onClick={() => enviarEtiquetaArquivo(p.id)}
                        disabled={etiquetaLinkSaving[p.id]}
                        className="w-full shrink-0 rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 sm:w-auto"
                      >
                        {etiquetaLinkSaving[p.id] ? "Enviando..." : "Enviar PDF"}
                      </button>
                    </div>
                  )}
                  {etiquetaLinkError[p.id] && (
                    <p className="text-[11px] text-[var(--danger)]">{etiquetaLinkError[p.id]}</p>
                  )}
                </div>
              </AmberPremiumCallout>
            </div>
          </ModalOverlay>
        );
      })()}

      {bloqueioModalPedidoId && (() => {
        const p = pedidos.find((x) => x.id === bloqueioModalPedidoId);
        if (!p) return null;
        const { href } = bloqueioResolverInfo(p);
        return (
          <ModalOverlay onBackdropClick={() => setBloqueioModalPedidoId(null)} panelClassName="max-w-lg">
            <div className="flex items-center justify-between border-b border-[var(--card-border)] px-5 py-4">
              <h3 className="font-semibold text-[var(--foreground)]">Pedido bloqueado</h3>
              <button
                type="button"
                onClick={() => setBloqueioModalPedidoId(null)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-xl leading-none text-[var(--muted)] hover:bg-[var(--muted)]/10"
              >
                ×
              </button>
            </div>
            <div className={cn(MODAL_PANEL_BODY_CLASS, "p-4")}>
              <div className={cn(DANGER_PREMIUM_SURFACE_TRANSPARENT, "rounded-xl p-4 space-y-3")}>
                <p className="text-sm text-neutral-700 dark:text-neutral-300">{p.motivo_bloqueio}</p>
                <Link
                  href={href}
                  onClick={() => setBloqueioModalPedidoId(null)}
                  className={cn(
                    DANGER_PREMIUM_TEXT_PRIMARY,
                    "inline-flex items-center justify-center rounded-md border border-current px-3 py-2 text-sm font-semibold",
                  )}
                >
                  Ir para o produto
                </Link>
              </div>
            </div>
          </ModalOverlay>
        );
      })()}
    </div>
  );
}
