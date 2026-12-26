"use client";

import { useEffect, useState, useMemo, useRef, useCallback } from "react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabaseBrowser";
import Link from "next/link";
import { FornecedorNav } from "../FornecedorNav";
import { useFornecedorAdminContexto } from "@/lib/useFornecedorAdminContexto";
import { CorCelulaProduto } from "@/components/fornecedor/CorCelulaProduto";
import { HelpBubble } from "@/components/HelpBubble";
import {
  FornecedorImportEstoquePanel,
  type FornecedorImportEstoquePanelHandle,
} from "@/components/fornecedor/FornecedorImportEstoquePanel";
import { FornecedorMlSyncLogPanel } from "@/components/fornecedor/FornecedorMlSyncLogPanel";
import { FotoVariacaoCell, type FotoVariacaoCellHandle } from "@/components/FotoVariacaoCell";
import { toTitleCase } from "@/lib/formatText";
import { fornecedorProdutoImagemSrc } from "@/lib/fornecedorProdutoImagemSrc";
import { getResumoRascunhoCriarVariantes, type ResumoRascunhoCriarVariantes } from "@/lib/fornecedorCriarVariantesRascunho";
import { ProdutoResumoListaGrupo } from "@/components/fornecedor/ProdutoResumoListaGrupo";
import type { ExpedicaoEnderecoParts } from "@/lib/expedicaoFornecedorFormat";
import { AMBER_PREMIUM_SHELL, AMBER_PREMIUM_TEXT_BODY, AMBER_PREMIUM_TEXT_PRIMARY } from "@/lib/amberPremium";
import {
  DANGER_PREMIUM_SHELL,
  DANGER_PREMIUM_SURFACE,
  DANGER_PREMIUM_TEXT_PRIMARY,
  SUCCESS_PREMIUM_SHELL,
  SUCCESS_PREMIUM_SURFACE,
  SUCCESS_PREMIUM_TEXT_PRIMARY,
} from "@/lib/semanticPremium";
import { PRIMARY_ACTION_BLUE_BADGE_SOLID } from "@/lib/primaryActionBlueUi";
import { agruparVariantesPorCor } from "@/lib/armazemAgruparCor";
import { parseDetalhesProdutoJson } from "@/lib/detalhesProdutoJson";
import { cn } from "@/lib/utils";
import { ProdutoRowSkeleton } from "@/components/ui/Skeleton";
import { ModalOverlay } from "@/components/ui/ModalOverlay";
import { MODAL_PANEL_BODY_CLASS } from "@/lib/modalOverlay";
import { calcularCustoTotal } from "@/lib/taxaDropcore";

const BRL_CUSTO_FORNECEDOR = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function closeFornecedorVariantMenu(fromEl: HTMLElement) {
  const d = fromEl.closest("details");
  if (d) d.removeAttribute("open");
}

/** Três pontinhos verticais (⋮ menu de ações — padrão igual ao do seller). */
function IconTresPontosVerticais({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden
    >
      <circle cx="12" cy="5" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="12" cy="19" r="2" />
    </svg>
  );
}

/** Só `custo_base` — o que o fornecedor cadastrou (não mostrar taxa DropCore). */
function fmtCustoBaseFornecedor(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v <= 0) return "—";
  return BRL_CUSTO_FORNECEDOR.format(v);
}

type Produto = {
  id: string;
  sku: string;
  nome_produto: string;
  cor: string | null;
  tamanho: string | null;
  status: string;
  estoque_atual: number | null;
  estoque_minimo: number | null;
  custo_base: number | null;
  custo_dropcore: number | null;
  peso_kg: number | null;
  link_fotos: string | null;
  imagem_url: string | null;
  descricao: string | null;
  comprimento_cm: number | null;
  largura_cm: number | null;
  altura_cm: number | null;
  dimensoes_pacote?: string | null;
  categoria?: string | null;
  marca?: string | null;
  data_lancamento?: string | null;
  ncm?: string | null;
  origem?: string | null;
  cest?: string | null;
  peso_liquido_kg?: number | null;
  peso_bruto_kg?: number | null;
  criado_em: string;
  /** Despacho deste SKU quando difere do CD padrão do fornecedor (texto livre). */
  expedicao_override_linha?: string | null;
  detalhes_produto_json?: Record<string, unknown> | null;
  /** Receita do KIT ([{sku, quantidade}]) — null/ausente = produto físico normal. */
  kit_componentes?: { sku: string; quantidade: number }[] | null;
  /** 'sem_sku_no_ml' = fornecedor conectou o Mercado Livre mas esse SKU não tem anúncio
   * correspondente lá (ver web/lib/fornecedorMercadoLivreSyncEstoque.ts) — estoque desse
   * SKU não está sendo sincronizado automaticamente. */
  ml_sync_status?: string | null;
  /** Timestamp da última vez que o sync do Mercado Livre confirmou este SKU (achou e
   * conferiu o saldo, mudando ou não o valor) — vira o texto do hover no estoque. */
  ml_sync_at?: string | null;
  /** Só preenchido quando a última rodada realmente mudou o valor — limpo (null) no ciclo
   * seguinte se o estoque ficar estável de novo, pra "Atualizado de X para Y" não ficar
   * mostrando uma transição velha pra sempre. */
  ml_estoque_anterior?: number | null;
};

/** Hover no número de estoque confirmando quando o Mercado Livre validou esse SKU pela
 * última vez — sem isso não dava pra distinguir "estável porque tá tudo certo" de "nunca
 * foi checado" (pedido do Sr Stark 2026-11-07). Mostra a transição (de/para) só enquanto
 * for recente; depois volta a mostrar só a confirmação simples. Só pro caso 'ok': o
 * 'sem_sku_no_ml' já tem o próprio aviso em `AvisoSemCorrespondenciaMl`, não duplica tooltip. */
function tituloEstoqueMl(produto: Produto): string | undefined {
  if (produto.ml_sync_status !== "ok" || !produto.ml_sync_at) return undefined;
  const data = new Date(produto.ml_sync_at).toLocaleString("pt-BR");
  if (produto.ml_estoque_anterior != null && produto.ml_estoque_anterior !== produto.estoque_atual) {
    return `Atualizado de ${produto.ml_estoque_anterior} para ${produto.estoque_atual} no Mercado Livre em ${data}`;
  }
  return `Sincronizado com Mercado Livre em ${data}`;
}

/** Aviso inline (não é badge de status cheio — é um ícone pontual dentro de uma célula
 * densa de tabela) pro SKU que o fornecedor conectou o Mercado Livre mas que não tem
 * anúncio correspondente lá, então o estoque dele não sincroniza sozinho. */
function AvisoSemCorrespondenciaMl({ produto }: { produto: Produto }) {
  if (produto.ml_sync_status !== "sem_sku_no_ml") return null;
  return (
    <span
      className="ml-1 inline-flex shrink-0 text-[#b45309] dark:text-[#F7C348]"
      title="Sem anúncio correspondente no Mercado Livre conectado — esse SKU não sincroniza estoque sozinho."
      aria-label="Sem anúncio correspondente no Mercado Livre conectado"
    >
      <svg className="h-3.5 w-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
        <path
          fillRule="evenodd"
          d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.63-1.516 2.63H3.72c-1.347 0-2.189-1.463-1.515-2.63L8.485 2.495ZM10 6a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 10 6Zm0 8a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
          clipRule="evenodd"
        />
      </svg>
    </span>
  );
}

/** Agrupa SKUs por produto (paiKey: XXX001000 = pai, XXX001001+ = filhos; XXX = iniciais do fornecedor) */
function paiKey(sku: string): string {
  const s = (sku || "").trim().toUpperCase();
  const m = s.match(/^([A-Z]+)(\d{3})(\d{3})$/);
  if (!m) return s;
  return `${m[1]}${m[2]}000`;
}

function getLinkFotos(produto: Produto, todos: Produto[]): string | null {
  if (produto.link_fotos) return produto.link_fotos;
  const pk = paiKey(produto.sku);
  if (produto.sku === pk) return null;
  const pai = todos.find((p) => p.sku === pk);
  return pai?.link_fotos ?? null;
}

/** Rascunho de 1 combinação de cores do modal "Criar kit — Cores variadas": quais cores
 * entram juntas (ex: Branco + Azul Bebê) e quantas peças de cada por kit. */
type KitComboDraft = {
  id: string;
  cores: string[];
  quantidades: Record<string, string>;
  nome: string;
  nomeEditado: boolean;
};

/** Plural PT da 1ª palavra do nome (o tipo da peça: Vestido→Vestidos, Camisa→Camisas,
 * Calça→Calças, Short→Shorts). Cobre as regras comuns de vestuário; casos raros o
 * fornecedor ajusta no campo (que é editável). */
function pluralPalavra(w: string): string {
  const l = w.toLowerCase();
  if (/ão$/.test(l)) return w.slice(0, -2) + "ões"; // maioria (cordão→cordões)
  if (/[aeiou]$/.test(l)) return w + "s";
  if (/[rz]$/.test(l)) return w + "es";
  if (/m$/.test(l)) return w.slice(0, -1) + "ns";
  if (/l$/.test(l)) return w.slice(0, -1) + "is";
  if (/s$/.test(l)) return w; // já plural/invariável
  return w + "s"; // consoante solta (ex.: Short→Shorts)
}

/** Nome do kit pro comprador: "Kit N {Peça}{qualificador} {resto do nome}" pluralizando
 * só o tipo da peça (1ª palavra). O qualificador (ex.: "Iguais" na cor única) entra
 * LOGO APÓS a peça, não no fim do nome (decisão do Sr Stark 2026-12-25 — com nome longo
 * o sufixo no fim fica longe de "Vestidos"). Cores variadas = sem qualificador. Nome que
 * já começa com Kit/Combo/Conjunto não duplica. qtd null = sem número. */
function nomeKitExibicao(nomeBase: string, qtd: number | null, qualificador: string): string {
  const nb = nomeBase.trim();
  if (!nb) return "";
  if (/^(kit|combo|conjunto)\b/i.test(nb)) {
    return qtd ? `Kit ${qtd} unidades · ${nb}` : `Kit · ${nb}`;
  }
  const [primeira, ...resto] = nb.split(/\s+/);
  const peca = qtd && qtd > 1 ? pluralPalavra(primeira) : primeira;
  const nomePluralizado = [peca, qualificador.trim(), ...resto].filter(Boolean).join(" ");
  return qtd ? `Kit ${qtd} ${nomePluralizado}` : `Kit ${nomePluralizado}`;
}

/** Total de peças de um combo (soma das quantidades das cores). */
function totalPecasCombo(c: KitComboDraft): number {
  return c.cores.reduce((acc, cor) => acc + (Number(c.quantidades[cor]) || 1), 0);
}

const ORDEM_TAMANHOS_KIT = ["PP", "P", "M", "G", "GG", "XG", "XGG", "EG", "EGG", "U", "ÚNICO"];

/** Ordena tamanhos na sequência usual (P/M/G/GG...); desconhecidos vão pro fim, alfabético. */
function ordenarTamanhosKit(tamanhos: string[]): string[] {
  return [...tamanhos].sort((a, b) => {
    const ia = ORDEM_TAMANHOS_KIT.indexOf(a.toUpperCase());
    const ib = ORDEM_TAMANHOS_KIT.indexOf(b.toUpperCase());
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

/** Acha, dentro do grupo, a variante física com a cor+tamanho pedidos (pra montar a
 * receita de um combo "cores variadas" — cada cor do combo tem seu próprio SKU/tamanho).
 * Comparação SEM case (caso real Consenso: Preto cadastrado "Único", demais cores
 * "ÚNICO" — são o MESMO tamanho; comparação exata deixava todo combo "sem SKU"). */
function filhoPorCorTamanho(g: GrupoProduto, cor: string, tamanho: string): Produto | null {
  const corKey = cor.trim().toUpperCase();
  const tamKey = tamanho.trim().toUpperCase();
  return (
    g.filhos.find(
      (f) => (f.cor ?? "").trim().toUpperCase() === corKey && (f.tamanho ?? "").trim().toUpperCase() === tamKey
    ) ?? null
  );
}

/** Dedupe sem case preservando o 1º rótulo visto ("Único" e "ÚNICO" → 1 entrada). */
function dedupeSemCase(vals: string[]): string[] {
  const seen = new Map<string, string>();
  for (const v of vals) {
    const k = v.trim().toUpperCase();
    if (k && !seen.has(k)) seen.set(k, v.trim());
  }
  return Array.from(seen.values());
}

type GrupoProduto = { paiKey: string; pai: Produto | null; filhos: Produto[] };

/** Primeira variante (menor SKU) que já tem `imagem_url`. */
function primeiraImagemUrlEntreFilhos(filhos: Produto[]): string | null {
  const comFoto = filhos.filter((f) => (f.imagem_url ?? "").trim().length > 0);
  if (comFoto.length === 0) return null;
  comFoto.sort((a, b) => a.sku.localeCompare(b.sku));
  return comFoto[0].imagem_url ?? null;
}

/**
 * URLs a tentar como miniatura (várias falham: proxy, formato, URL sem extensão).
 * Ordem: pai → variantes (SKU) → link principal do pai.
 */
function candidatosMiniaturaGrupo(g: GrupoProduto): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (u: string | null | undefined) => {
    const s = (u ?? "").trim();
    if (!s || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };
  add(g.pai?.imagem_url);
  const filhos = [...g.filhos].sort((a, b) => a.sku.localeCompare(b.sku));
  for (const f of filhos) add(f.imagem_url);
  add(g.pai?.link_fotos);
  return out;
}

function MiniaturaListaGrupo({
  g,
  todosProdutos,
}: {
  g: GrupoProduto;
  todosProdutos: Produto[];
}) {
  const representante = g.pai ?? g.filhos[0];
  const lfLink =
    representante ? getLinkFotos(representante, todosProdutos) || representante.link_fotos : null;

  const fotoSig = [
    g.pai?.imagem_url ?? "",
    g.pai?.link_fotos ?? "",
    ...g.filhos.map((f) => `${f.id}:${f.imagem_url ?? ""}`),
  ].join("|");

  const candidatos = useMemo(() => candidatosMiniaturaGrupo(g), [g.paiKey, fotoSig]);

  const [failIdx, setFailIdx] = useState(0);

  useEffect(() => {
    setFailIdx(0);
  }, [g.paiKey, fotoSig]);

  if (failIdx >= candidatos.length) {
    if (lfLink) {
      return (
        <a
          href={lfLink}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="flex h-full w-full items-center justify-center bg-[var(--muted)]/20 text-lg text-[var(--muted)] hover:bg-[var(--muted)]/30"
          title="Abrir link da foto"
        >
          📷
        </a>
      );
    }
    return <span className="text-lg text-[var(--muted)]">—</span>;
  }

  const src = candidatos[failIdx];
  return (
    <img
      src={fornecedorProdutoImagemSrc(src, 96)}
      alt=""
      loading="lazy"
      decoding="async"
      className="h-full w-full object-cover"
      onError={() => setFailIdx((i) => i + 1)}
    />
  );
}

function fallbackImagemSkuPai(row: Produto, g: GrupoProduto): string | null {
  if (row.sku !== g.paiKey) return null;
  if (row.imagem_url) return null;
  return primeiraImagemUrlEntreFilhos(g.filhos);
}

function isEstoqueBaixo(p: Produto): boolean {
  const min = p.estoque_minimo;
  const atual = p.estoque_atual;
  return min != null && atual != null && Number(atual) < Number(min);
}

function grupoTodosInativos(g: GrupoProduto): boolean {
  const linhas = [...(g.pai ? [g.pai] : []), ...g.filhos];
  return linhas.length > 0 && linhas.every((p) => (p.status || "").toLowerCase() !== "ativo");
}

/** Grupo INTEIRO sem estoque (todas as variantes zeradas) — decisão do Sr Stark
 * 2026-12-25: vai pro fim da lista e o card fica desbotado estilo Shopee. Uma única
 * cor zerada NÃO conta (o produto segue vendável nas outras). Olha as variantes
 * (filhos); grupo sem filhos olha o pai. */
function grupoSemEstoque(g: GrupoProduto): boolean {
  const linhas = g.filhos.length > 0 ? g.filhos : g.pai ? [g.pai] : [];
  return linhas.length > 0 && linhas.every((p) => Number(p.estoque_atual ?? 0) <= 0);
}

export default function FornecedorProdutosPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { modoAdmin, fornecedorIdAdmin } = useFornecedorAdminContexto();
  const produtosBase = modoAdmin ? "/admin/produtos-fornecedor" : "/fornecedor/produtos";
  const criarVariantesBase = modoAdmin ? "/admin/produtos-fornecedor/criar-variantes" : "/fornecedor/produtos/criar-variantes";
  const criarVariantesQs = modoAdmin ? `fornecedor_id=${fornecedorIdAdmin}` : "";
  function hrefCriarVariantes(editarGrupo?: string): string {
    const qs = new URLSearchParams(criarVariantesQs);
    if (editarGrupo) qs.set("editar", editarGrupo);
    const s = qs.toString();
    return s ? `${criarVariantesBase}?${s}` : criarVariantesBase;
  }
  const filtroEstoqueBaixo = searchParams.get("estoqueBaixo") === "1";
  const filtroInativo = searchParams.get("inativo") === "1";
  const filtroPendente = searchParams.get("pendente") === "1";
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [produtos, setProdutos] = useState<Produto[]>([]);
  const [operaNoCd, setOperaNoCd] = useState(false);
  const [cdFulfillmentTaxa, setCdFulfillmentTaxa] = useState<number | null>(null);
  const [fornecedorExpedicao, setFornecedorExpedicao] = useState<
    (ExpedicaoEnderecoParts & { expedicao_padrao_linha?: string | null }) | null
  >(null);
  const [helpAlteracoesOpen, setHelpAlteracoesOpen] = useState(false);
  // Modal "Criar kit" — só admin (modoAdmin); cria a família via POST /api/org/kits
  // (RPC fn_sku_kit_criar_familia). Ver lib/kitComponentes.ts e docs/SCHEMA.md "KITS".
  const [kitModalAberto, setKitModalAberto] = useState(false);
  const [kitGrupoKey, setKitGrupoKey] = useState<string>("");
  const [kitQtd, setKitQtd] = useState(2);
  const [kitNome, setKitNome] = useState("");
  const [kitNomeEditado, setKitNomeEditado] = useState(false);
  const [kitSalvando, setKitSalvando] = useState(false);
  const [kitErro, setKitErro] = useState<string | null>(null);
  const [kitCriados, setKitCriados] = useState<{ sku: string; cor: string | null; tamanho: string | null; estoque_atual: number }[] | null>(null);
  // "Cor única" (N unidades do mesmo SKU) vs "Cores variadas" (combo de 2+ SKUs
  // diferentes por variante, ex: 1 branca + 1 azul) — decisão do Sr Stark 2026-12-18.
  const [kitTipo, setKitTipo] = useState<"unica" | "variada">("unica");
  const [kitCombos, setKitCombos] = useState<KitComboDraft[]>([]);
  const [kitTamanhosSelecionados, setKitTamanhosSelecionados] = useState<string[]>([]);
  const kitComboIdRef = useRef(0);
  const [helpSellerPagaKey, setHelpSellerPagaKey] = useState<string | null>(null);
  const [helpCdBadgeKey, setHelpCdBadgeKey] = useState<string | null>(null);
  const [helpCdTaxaKey, setHelpCdTaxaKey] = useState<string | null>(null);
  const [modal, setModal] = useState<"none" | "edit">("none");
  const [editando, setEditando] = useState<Produto | null>(null);
  const [formLoading, setFormLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Edit form
  const [editNome, setEditNome] = useState("");
  const [editCor, setEditCor] = useState("");
  const [editTamanho, setEditTamanho] = useState("");
  const [editLinkFotos, setEditLinkFotos] = useState("");
  const [editDescricao, setEditDescricao] = useState("");
  const [editComp, setEditComp] = useState("");
  const [editLarg, setEditLarg] = useState("");
  const [editAlt, setEditAlt] = useState("");
  const [editPeso, setEditPeso] = useState("");
  const [editEstoque, setEditEstoque] = useState("");
  const [editCusto, setEditCusto] = useState("");
  const [editExpedicao, setEditExpedicao] = useState("");
  const [expandido, setExpandido] = useState<Set<string>>(new Set());
  const [modoListaVariantes, setModoListaVariantes] = useState<"agrupado-cor" | "sku">("agrupado-cor");
  const [mostrarFotosVariantes, setMostrarFotosVariantes] = useState<boolean>(true);
  /** Refs por `gc.key` para menu ⋮ (trocar / excluir foto) nos cartões «agrupado por cor». */
  const fotoPorCorHandleRef = useRef<Record<string, FotoVariacaoCellHandle | null>>({});
  const importEstoqueRef = useRef<FornecedorImportEstoquePanelHandle>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [solicitandoExclusao, setSolicitandoExclusao] = useState<string | null>(null);
  const [alteracoesStatus, setAlteracoesStatus] = useState<{
    pendentes: string[];
    por_sku: Record<string, { status: "aprovado" | "rejeitado"; motivo_rejeicao?: string; analisado_em: string }>;
  }>({ pendentes: [], por_sku: {} });
  const [rascunhoCriarVariantes, setRascunhoCriarVariantes] = useState<ResumoRascunhoCriarVariantes | null>(null);

  function fecharMenusAcoesAbertos() {
    if (typeof document === "undefined") return;
    const menus = document.querySelectorAll("details[data-menu-acoes][open]");
    menus.forEach((el) => el.removeAttribute("open"));
  }

  function toggleExpandido(key: string) {
    setExpandido((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) {
        router.replace("/fornecedor/login");
        return;
      }
      const token = session.access_token;
      const headers = { Authorization: `Bearer ${token}` };
      const [resumo, res] = await Promise.all([
        modoAdmin ? Promise.resolve(null) : getResumoRascunhoCriarVariantes(token),
        fetch("/api/fornecedor/produtos?include_alteracoes_status=1", { headers, cache: "no-store" }),
      ]);
      setRascunhoCriarVariantes(resumo);
      if (!res.ok) {
        if (res.status === 401 || res.status === 404) {
          await supabaseBrowser.auth.signOut();
          router.replace("/fornecedor/login");
          return;
        }
        const j = await res.json();
        throw new Error(j?.error ?? "Erro ao carregar produtos.");
      }
      const data = await res.json();
      const lista = Array.isArray(data.produtos) ? data.produtos : [];
      setProdutos(
        lista.map((p: Produto) => ({
          ...p,
          detalhes_produto_json: parseDetalhesProdutoJson(p.detalhes_produto_json),
        }))
      );
      const statusData = data.alteracoes_status;
      if (statusData) {
        setAlteracoesStatus({
          pendentes: statusData.pendentes ?? [],
          por_sku: statusData.por_sku ?? {},
        });
      }
      setOperaNoCd(Boolean(data.opera_no_cd));
      setCdFulfillmentTaxa(typeof data.cd_fulfillment_taxa_valor === "number" ? data.cd_fulfillment_taxa_valor : null);
      setFornecedorExpedicao(
        data.fornecedor_expedicao && typeof data.fornecedor_expedicao === "object" ? data.fornecedor_expedicao : null
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erro inesperado.");
    } finally {
      setLoading(false);
    }
  }

  const produtosParaGrupos = useMemo(() => {
    if (!filtroEstoqueBaixo) return produtos;
    return produtos.filter(isEstoqueBaixo);
  }, [produtos, filtroEstoqueBaixo]);

  const grupos = useMemo((): GrupoProduto[] => {
    const map = new Map<string, { pai: Produto | null; filhos: Produto[] }>();
    for (const p of produtosParaGrupos) {
      const key = paiKey(p.sku);
      if (!map.has(key)) map.set(key, { pai: null, filhos: [] });
      const g = map.get(key)!;
      if (p.sku.endsWith("000") && p.sku === key) g.pai = p;
      else g.filhos.push(p);
    }
    return Array.from(map.entries())
      .map(([paiKey, g]) => ({
        paiKey,
        pai: g.pai,
        filhos: g.filhos.sort((a, b) => a.sku.localeCompare(b.sku)),
      }))
      .sort((a, b) => a.paiKey.localeCompare(b.paiKey));
  }, [produtosParaGrupos]);

  // Nome automático do kit pro comprador: "Kit N Vestidos Iguais" (cor única) / "Kit N
   // Vestidos" (cores variadas) — pluraliza só o tipo da peça. Centralizado aqui pra o
   // modo variada recalcular quando os combos mudam (total de peças sai da soma das
   // quantidades). Para de atualizar assim que o fornecedor edita o campo.
  useEffect(() => {
    if (kitNomeEditado || !kitGrupoKey) return;
    const g = grupos.find((x) => x.paiKey === kitGrupoKey);
    const nb = (g?.pai ?? g?.filhos[0])?.nome_produto ?? "";
    if (!nb) {
      setKitNome("");
      return;
    }
    if (kitTipo === "unica") {
      // 2 peças da mesma cor → "Kit 2 Vestidos Iguais ...".
      setKitNome(nomeKitExibicao(nb, kitQtd, "Iguais"));
      return;
    }
    // Cores variadas: "Kit 2 Vestidos" (sem sufixo). Usa o total de peças do combo
    // quando todos os combos preenchidos têm o MESMO total; se variam (ou nenhum
    // montado ainda), fica sem número.
    const totais = kitCombos.filter((c) => c.cores.length >= 2).map(totalPecasCombo);
    const qtd = totais.length > 0 && totais.every((t) => t === totais[0]) ? totais[0] : null;
    setKitNome(nomeKitExibicao(nb, qtd, ""));
  }, [kitGrupoKey, kitTipo, kitQtd, kitCombos, kitNomeEditado, grupos]);

  function statusAlteracaoGrupo(g: GrupoProduto): "pendente" | "aprovado" | "rejeitado" | null {
    const ids = [...(g.pai ? [g.pai.id] : []), ...g.filhos.map((f) => f.id)];
    const temPendente = ids.some((id) => alteracoesStatus.pendentes.includes(id));
    if (temPendente) return "pendente";
    let ultimo: { status: "aprovado" | "rejeitado"; motivo_rejeicao?: string; analisado_em: string } | null = null;
    for (const id of ids) {
      const r = alteracoesStatus.por_sku[id];
      if (r && (!ultimo || (r.analisado_em && r.analisado_em > ultimo.analisado_em))) ultimo = r;
    }
    return ultimo?.status ?? null;
  }

  function motivoRejeicaoGrupo(g: GrupoProduto): string | null {
    const ids = [...(g.pai ? [g.pai.id] : []), ...g.filhos.map((f) => f.id)];
    let ultimo: { motivo_rejeicao?: string; analisado_em: string } | null = null;
    for (const id of ids) {
      const r = alteracoesStatus.por_sku[id];
      if (r?.status === "rejeitado" && (!ultimo || (r.analisado_em && r.analisado_em > ultimo.analisado_em)))
        ultimo = r;
    }
    return ultimo?.motivo_rejeicao ?? null;
  }

  const gruposFiltrados = useMemo(() => {
    const base =
      !filtroInativo && !filtroPendente
        ? grupos
        : grupos.filter((g) => {
            if (filtroInativo && !grupoTodosInativos(g)) return false;
            if (filtroPendente && statusAlteracaoGrupo(g) !== "pendente") return false;
            return true;
          });
    // Grupo inteiro zerado desce pro fim da lista (ordem de SKU preservada dentro de
    // cada bloco — sort estável) — decisão do Sr Stark 2026-12-25, par do card desbotado.
    return [...base].sort((a, b) => Number(grupoSemEstoque(a)) - Number(grupoSemEstoque(b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grupos, filtroInativo, filtroPendente, alteracoesStatus]);

  const filtrosAtivosCount = [filtroEstoqueBaixo, filtroInativo, filtroPendente].filter(Boolean).length;

  function buildFiltroHref(overrides: Partial<{ estoqueBaixo: boolean; inativo: boolean; pendente: boolean }>) {
    const eb = overrides.estoqueBaixo ?? filtroEstoqueBaixo;
    const ia = overrides.inativo ?? filtroInativo;
    const pe = overrides.pendente ?? filtroPendente;
    const params = new URLSearchParams();
    if (modoAdmin && fornecedorIdAdmin) params.set("fornecedor_id", fornecedorIdAdmin);
    if (eb) params.set("estoqueBaixo", "1");
    if (ia) params.set("inativo", "1");
    if (pe) params.set("pendente", "1");
    const qs = params.toString();
    return `${produtosBase}${qs ? `?${qs}` : ""}`;
  }

  useEffect(() => {
    if (pathname !== produtosBase) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, produtosBase]);

  useEffect(() => {
    function onPointerDown(e: PointerEvent) {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-menu-acoes]")) return;
      fecharMenusAcoesAbertos();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") fecharMenusAcoesAbertos();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  /** Recarrega só o resumo do rascunho ao voltar à aba (evita chip sumido após salvar em outra guia). */
  useEffect(() => {
    if (pathname !== "/fornecedor/produtos") return;
    function onVis() {
      if (document.visibilityState !== "visible") return;
      void (async () => {
        try {
          const {
            data: { session },
          } = await supabaseBrowser.auth.getSession();
          const token = session?.access_token;
          if (!token) return;
          setRascunhoCriarVariantes(await getResumoRascunhoCriarVariantes(token));
        } catch {
          /* ignore */
        }
      })();
    }
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [pathname]);


  function openEdit(p: Produto) {
    const grupo = paiKey(p.sku);
    router.push(hrefCriarVariantes(grupo));
  }

  const [confirmacaoExclusaoGrupo, setConfirmacaoExclusaoGrupo] = useState<{ titulo: string; mensagem: string; g: GrupoProduto } | null>(
    null
  );

  function confirmarSolicitarExclusaoGrupo(g: GrupoProduto) {
    const representante = g.pai ?? g.filhos[0];
    const nome = representante?.nome_produto ?? g.paiKey;
    const n = g.pai ? 1 + g.filhos.length : g.filhos.length;
    setConfirmacaoExclusaoGrupo({
      titulo: "Pedir exclusão à DropCore?",
      mensagem: `Pedir à DropCore para excluir "${nome}" (${g.paiKey})? Serão ${n} SKU(s). Nada é excluído na hora: um admin aprova em Alterações de produtos.`,
      g,
    });
  }

  async function handleSolicitarExclusaoGrupo(g: GrupoProduto) {
    const representante = g.pai ?? g.filhos[0];
    const nome = representante?.nome_produto ?? g.paiKey;
    setFormError(null);
    setSolicitandoExclusao(g.paiKey);
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) throw new Error("Sessão expirada.");
      const res = await fetch("/api/fornecedor/produtos/solicitar-exclusao-grupo", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ grupoKey: g.paiKey, nome_produto: nome }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error ?? "Erro ao enviar pedido.");
      setSuccessMessage(j?.mensagem ?? "Pedido enviado à DropCore.");
      setTimeout(() => setSuccessMessage(null), 6000);
      await load();
    } catch (e: unknown) {
      setFormError(e instanceof Error ? e.message : "Erro ao enviar pedido.");
    } finally {
      setSolicitandoExclusao(null);
    }
  }

  async function handleEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editando) return;
    setFormError(null);
    setFormLoading(true);
    try {
      const { data: { session } } = await supabaseBrowser.auth.getSession();
      if (!session?.access_token) throw new Error("Sessão expirada.");
      const res = await fetch(`/api/fornecedor/produtos/${editando.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          nome_produto: editNome.trim(),
          cor: editCor.trim() || null,
          tamanho: editTamanho.trim() || null,
          link_fotos: editLinkFotos.trim() || null,
          descricao: editDescricao.trim() || null,
          comprimento_cm: editComp.trim() || undefined,
          largura_cm: editLarg.trim() || undefined,
          altura_cm: editAlt.trim() || undefined,
          peso_kg: editPeso.trim() || undefined,
          custo_base: editCusto.trim() || undefined,
          estoque_atual: editEstoque.trim() || undefined,
          expedicao_override_linha: editExpedicao.trim() || null,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error ?? "Erro ao salvar.");
      setModal("none");
      setEditando(null);
      setSuccessMessage(j?.mensagem ?? "Enviado para análise. O admin verá em Alterações de produtos.");
      setTimeout(() => setSuccessMessage(null), 4000);
      load();
    } catch (e: unknown) {
      setFormError(e instanceof Error ? e.message : "Erro ao salvar.");
    } finally {
      setFormLoading(false);
    }
  }

  if (loading) {
    return (
      <div className="bg-[var(--background)] text-[var(--foreground)] app-bg pt-[calc(3.5rem+env(safe-area-inset-top,0px))] md:pt-14 pb-5">
        <div className="dropcore-shell-6xl space-y-5 py-5 md:space-y-6 md:py-7">
          <header className="overflow-visible rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4 shadow-sm sm:p-5">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 sm:gap-3">
                <h1 className="min-w-0 truncate text-2xl font-bold tracking-tight text-[var(--foreground)] sm:text-3xl">Meus produtos</h1>
                <span
                  className="h-1 w-14 shrink-0 self-center rounded-full bg-gradient-to-r from-emerald-500 via-emerald-400 to-emerald-300/70 sm:w-20"
                  aria-hidden
                />
              </div>
              <p className="max-w-xl text-sm leading-relaxed text-[var(--muted)]">
                Cadastre produtos, fotos e estoque do seu catálogo.
              </p>
            </div>
          </header>
          <div className="rounded-2xl border border-[var(--card-border)] bg-[var(--card)] px-3 sm:px-4">
            <ProdutoRowSkeleton />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-[var(--background)] text-[var(--foreground)] app-bg pt-[calc(3.5rem+env(safe-area-inset-top,0px))] md:pt-14 pb-5">
      <div className="dropcore-shell-6xl py-5 md:py-7 space-y-5 md:space-y-6">
        {/* Header — só título */}
        <header className="overflow-visible rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4 shadow-sm sm:p-5">
          <div className="min-w-0 space-y-1">
            {/* Só no modo admin: volta pra tela de escolher fornecedor sem passar pela
                barra de cima (pedido do Sr Stark 25/12, par do Voltar do wizard). O
                fornecedor logado não tem "voltar" — esta já é a tela inicial dele. */}
            {modoAdmin && (
              <Link
                href="/admin/catalogo"
                className="mb-2 inline-flex items-center gap-1 rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10"
              >
                <span aria-hidden>←</span> Voltar ao catálogo
              </Link>
            )}
            <div className="flex items-center gap-2 sm:gap-3">
              <h1 className="min-w-0 truncate text-2xl font-bold tracking-tight text-[var(--foreground)] sm:text-3xl">Meus produtos</h1>
              <span
                className="h-1 w-14 shrink-0 self-center rounded-full bg-gradient-to-r from-emerald-500 via-emerald-400 to-emerald-300/70 sm:w-20"
                aria-hidden
              />
            </div>
            <p className="max-w-xl text-sm leading-relaxed text-[var(--muted)]">
              Cadastre produtos, fotos e estoque do seu catálogo.{" "}
              <span className="font-medium text-[var(--foreground)]">
                Alterações entram em análise da DropCore antes de valer pro seller.
              </span>
            </p>
          </div>
        </header>

        {error && (
          <div className={cn(DANGER_PREMIUM_SURFACE, DANGER_PREMIUM_TEXT_PRIMARY, "rounded-2xl px-4 py-3 text-sm")}>
            {error}
            <button onClick={load} className="ml-2 underline">Tentar novamente</button>
          </div>
        )}

        {successMessage && (
          <div className={cn(SUCCESS_PREMIUM_SURFACE, SUCCESS_PREMIUM_TEXT_PRIMARY, "rounded-2xl px-4 py-3 text-sm")}>
            {successMessage}
          </div>
        )}

        {formError && modal === "none" && (
          <div className={cn(DANGER_PREMIUM_SURFACE, DANGER_PREMIUM_TEXT_PRIMARY, "rounded-2xl px-4 py-3 text-sm flex items-start justify-between gap-3")}>
            <span>{formError}</span>
            <button type="button" onClick={() => setFormError(null)} className="shrink-0 underline text-xs">
              Fechar
            </button>
          </div>
        )}

        <FornecedorMlSyncLogPanel />

        {/* Lista — mobile: cartões; desktop largo: tabela */}
        <div className="min-w-0 overflow-visible rounded-2xl border border-[var(--card-border)] bg-[var(--card)] shadow-sm">
          <div className="border-b border-[var(--card-border)] px-3 py-3 sm:px-4">
            <div className="flex flex-nowrap items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <h2 className="truncate text-xl font-bold text-emerald-700 dark:text-emerald-400">Produtos do armazém</h2>
                <HelpBubble
                  open={helpAlteracoesOpen}
                  onOpen={() => setHelpAlteracoesOpen(true)}
                  onClose={() => setHelpAlteracoesOpen(false)}
                  ariaLabel="Como funcionam alterações e o catálogo do seller"
                >
                  <p>
                    <strong className="text-[var(--foreground)]">Dados cadastrais</strong> (nome, descrição, preço,
                    estoque via fluxos com análise, medidas, NCM e link de fotos no formulário) entram em{" "}
                    <strong className="text-[var(--foreground)]">análise da DropCore</strong>.
                  </p>
                  <p className="mt-2">
                    O seller e os pedidos ERP seguem com a{" "}
                    <strong className="text-[var(--foreground)]">última versão aprovada</strong> até a publicação em{" "}
                    <strong className="text-[var(--foreground)]">Alterações de produtos</strong>.
                  </p>
                  <p className="mt-2">
                    <strong className="text-[var(--foreground)]">Miniatura de SKU</strong> (Enviar/Trocar) costuma
                    atualizar na hora pela rota de upload.
                  </p>
                </HelpBubble>
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <Link
                  href={hrefCriarVariantes()}
                  className="hidden shrink-0 items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm shadow-emerald-600/20 transition hover:bg-emerald-700 active:brightness-[0.92] sm:flex"
                >
                  Criar produto
                </Link>
                {modoAdmin ? (
                  <button
                    type="button"
                    onClick={() => {
                      setKitTipo("unica");
                      setKitGrupoKey("");
                      setKitQtd(2);
                      setKitNome("");
                      setKitNomeEditado(false);
                      setKitCombos([]);
                      setKitTamanhosSelecionados([]);
                      setKitErro(null);
                      setKitCriados(null);
                      setKitModalAberto(true);
                    }}
                    className="hidden shrink-0 items-center gap-1.5 rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 sm:flex"
                  >
                    Criar kit
                  </button>
                ) : null}
                <details data-menu-acoes className="group relative hidden shrink-0 sm:block">
                  <summary
                    aria-label={`Filtros${filtrosAtivosCount > 0 ? ` (${filtrosAtivosCount} ativos)` : ""}`}
                    className="flex cursor-pointer list-none items-center gap-1.5 rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 [&::-webkit-details-marker]:hidden"
                  >
                    <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" />
                    </svg>
                    Filtros{filtrosAtivosCount > 0 ? ` (${filtrosAtivosCount})` : ""}
                    <svg
                      className="h-3.5 w-3.5 shrink-0 opacity-70 transition-transform duration-200 group-open:rotate-180"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </summary>
                  <div className="absolute right-0 z-20 mt-1.5 min-w-[14rem] rounded-lg border border-[var(--card-border)] bg-[var(--card)] p-1 shadow-md">
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12">
                      <input
                        type="checkbox"
                        checked={filtroEstoqueBaixo}
                        onChange={(e) => router.push(buildFiltroHref({ estoqueBaixo: e.target.checked }))}
                        className="rounded border-[var(--card-border)] text-emerald-600 focus:ring-emerald-500/40"
                      />
                      Só estoque baixo
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12">
                      <input
                        type="checkbox"
                        checked={filtroInativo}
                        onChange={(e) => router.push(buildFiltroHref({ inativo: e.target.checked }))}
                        className="rounded border-[var(--card-border)] text-emerald-600 focus:ring-emerald-500/40"
                      />
                      Só inativos
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12">
                      <input
                        type="checkbox"
                        checked={filtroPendente}
                        onChange={(e) => router.push(buildFiltroHref({ pendente: e.target.checked }))}
                        className="rounded border-[var(--card-border)] text-emerald-600 focus:ring-emerald-500/40"
                      />
                      Alteração em análise
                    </label>
                  </div>
                </details>
                <details data-menu-acoes className="group relative shrink-0">
                  <summary
                    aria-label="Mais ações"
                    title="Mais ações"
                    className="flex h-9 w-9 cursor-pointer list-none items-center justify-center rounded-md text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 [&::-webkit-details-marker]:hidden"
                  >
                    <IconTresPontosVerticais size={18} />
                  </summary>
                  <div className="absolute right-0 z-20 mt-1.5 min-w-[15rem] rounded-lg border border-[var(--card-border)] bg-[var(--card)] p-1 shadow-md">
                    {rascunhoCriarVariantes && (
                      <Link
                        href={hrefCriarVariantes()}
                        onClick={fecharMenusAcoesAbertos}
                        className="block rounded-md px-3 py-2 text-left text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12"
                      >
                        Continuar rascunho
                        <span className="block truncate text-xs text-[var(--muted)]">{rascunhoCriarVariantes.nomeResumo}</span>
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        fecharMenusAcoesAbertos();
                        importEstoqueRef.current?.baixarModelo();
                      }}
                      className="block w-full rounded-md px-3 py-2 text-left text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12"
                    >
                      Baixar modelo (planilha)
                    </button>
                    <button
                      type="button"
                      disabled={produtos.length === 0}
                      onClick={() => {
                        fecharMenusAcoesAbertos();
                        importEstoqueRef.current?.exportarParaEditar();
                      }}
                      className="block w-full rounded-md px-3 py-2 text-left text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Exportar para editar no DropCore
                    </button>
                    <button
                      type="button"
                      disabled={produtos.length === 0}
                      onClick={() => {
                        fecharMenusAcoesAbertos();
                        importEstoqueRef.current?.pickFile();
                      }}
                      className="block w-full rounded-md px-3 py-2 text-left text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      Importar planilha
                    </button>
                  </div>
                </details>
              </div>
            </div>
            <p className="mt-0.5 text-sm text-[var(--muted)]">Gerencie seus produtos e links de fotos</p>
            <div className="mt-3 flex gap-2 sm:hidden">
              <Link
                href={hrefCriarVariantes()}
                className="flex-1 rounded-md bg-emerald-600 px-2.5 py-1.5 text-center text-[11px] font-semibold text-white shadow-sm shadow-emerald-600/20 transition hover:bg-emerald-700 active:brightness-[0.92]"
              >
                Criar produto
              </Link>
              <details data-menu-acoes className="group relative flex-1">
                <summary
                  aria-label={`Filtros${filtrosAtivosCount > 0 ? ` (${filtrosAtivosCount} ativos)` : ""}`}
                  className="relative flex w-full cursor-pointer list-none items-center justify-center gap-1.5 rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/10 [&::-webkit-details-marker]:hidden"
                >
                  <svg className="h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" />
                  </svg>
                  Filtros
                  {filtrosAtivosCount > 0 && (
                    <span className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-[9px] font-bold text-white">
                      {filtrosAtivosCount}
                    </span>
                  )}
                </summary>
                <div className="absolute right-0 z-20 mt-1.5 min-w-[14rem] rounded-lg border border-[var(--card-border)] bg-[var(--card)] p-1 shadow-md">
                  <label className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12">
                    <input
                      type="checkbox"
                      checked={filtroEstoqueBaixo}
                      onChange={(e) => router.push(buildFiltroHref({ estoqueBaixo: e.target.checked }))}
                      className="rounded border-[var(--card-border)] text-emerald-600 focus:ring-emerald-500/40"
                    />
                    Só estoque baixo
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12">
                    <input
                      type="checkbox"
                      checked={filtroInativo}
                      onChange={(e) => router.push(buildFiltroHref({ inativo: e.target.checked }))}
                      className="rounded border-[var(--card-border)] text-emerald-600 focus:ring-emerald-500/40"
                    />
                    Só inativos
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12">
                    <input
                      type="checkbox"
                      checked={filtroPendente}
                      onChange={(e) => router.push(buildFiltroHref({ pendente: e.target.checked }))}
                      className="rounded border-[var(--card-border)] text-emerald-600 focus:ring-emerald-500/40"
                    />
                    Alteração em análise
                  </label>
                </div>
              </details>
            </div>
          </div>
          <FornecedorImportEstoquePanel
            ref={importEstoqueRef}
            produtos={produtos.map((p) => ({
              sku: p.sku,
              estoque_atual: p.estoque_atual,
              estoque_minimo: p.estoque_minimo,
            }))}
            onImported={load}
          />
          {/* overflow-visible (não hidden): o menu de ações «...» de cada produto é
              absolute e o overflow-hidden do container recortava as opções que passavam
              da borda do card — no ÚLTIMO item da lista "Excluir"/"Trocar foto" ficavam
              invisíveis (bug achado 2026-12-25). rounded-b-2xl sozinho mantém o canto. */}
          <div className="min-w-0 divide-y divide-[var(--card-border)]/60 overflow-visible rounded-b-2xl">
            {gruposFiltrados.length === 0 ? (
              <div className="px-4 py-12 text-center">
                {error ? (
                  // Lista vazia por FALHA ao carregar (ex.: timeout do banco) nunca pode mostrar a
                  // mesma mensagem de "nenhum produto cadastrado" — isso parece perda de catálogo
                  // pro fornecedor (achado real 2026-11-16: susto de "sumiu tudo" que era só a
                  // consulta falhando, nenhum produto tinha sido apagado).
                  <p className="text-sm text-[var(--muted)]">Não foi possível carregar seus produtos agora — veja o aviso acima e tente de novo.</p>
                ) : (
                  <>
                    <p className="text-sm text-[var(--muted)]">
                      {filtrosAtivosCount > 0 ? "Nenhum produto encontrado com esses filtros." : "Nenhum produto cadastrado."}
                    </p>
                    <p className="mt-1 text-xs text-[var(--muted)]">Use Criar produto acima para cadastrar.</p>
                  </>
                )}
              </div>
            ) : (
              gruposFiltrados.map((g, idxGrupo) => {
                const representante = g.pai ?? g.filhos[0];
                const exp = expandido.has(g.paiKey);
                const linhas = [...(g.pai ? [g.pai] : []), ...g.filhos];
                const baseVariantes = g.filhos.length > 0 ? g.filhos : linhas;
                const gruposCor = agruparVariantesPorCor(baseVariantes);
                const todosInativos = grupoTodosInativos(g);
                // Grupo inteiro zerado: card desbotado estilo Shopee (decisão do Sr Stark
                // 2026-12-25). SÓ visual — expandir/editar/menu seguem funcionando normal
                // (opacity não bloqueia clique). Expandido volta ao normal pra editar.
                const semEstoque = grupoSemEstoque(g);
                // Peças por unidade do grupo: kit soma as quantidades da receita (kit de 2
                // vestidos = 2); produto normal = 1. Usado pra mostrar a Taxa CD cheia do
                // kit (taxa × peças), já que a cobrança é por peça.
                const receitaKit = linhas.find((l) => (l.kit_componentes?.length ?? 0) > 0)?.kit_componentes ?? null;
                const pecasPorUnidade = receitaKit
                  ? receitaKit.reduce((acc, c) => acc + Math.max(1, Math.round(Number(c.quantidade) || 1)), 0)
                  : 1;
                // Separador antes do PRIMEIRO zerado — divide "disponíveis" × "sem estoque"
                // de forma explícita (par do selo ESGOTADO na foto, Sr Stark 26/12).
                const mostrarSeparadorSemEstoque =
                  semEstoque && (idxGrupo === 0 || !grupoSemEstoque(gruposFiltrados[idxGrupo - 1]));
                return (
                  <div key={g.paiKey} className="bg-[var(--card)]">
                    {mostrarSeparadorSemEstoque && (
                      <div className="flex items-center gap-3 px-3 py-2.5 sm:px-4">
                        <span className="h-px flex-1 bg-[var(--card-border)]" aria-hidden />
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                          Sem estoque ({gruposFiltrados.filter(grupoSemEstoque).length})
                        </span>
                        <span className="h-px flex-1 bg-[var(--card-border)]" aria-hidden />
                      </div>
                    )}
                    {/* Cabeçalho do produto — mobile: coluna; sm+: linha */}
                    <div
                      className={cn(
                        "flex min-w-0 cursor-pointer flex-col gap-3 px-3 py-3 sm:flex-row sm:flex-nowrap sm:items-center sm:gap-4 sm:px-4 sm:py-3 hover:bg-[var(--muted)]/10",
                        // Com o menu «...» aberto o card volta ao nítido: o dropdown fica
                        // dentro deste nó e herdaria a opacidade (menu translúcido vazando o
                        // card de baixo, achado do Sr Stark 26/12 — irmão do bug do modal).
                        semEstoque &&
                          !exp &&
                          "opacity-55 grayscale-[0.6] hover:opacity-80 has-[[data-menu-acoes][open]]:opacity-100 has-[[data-menu-acoes][open]]:grayscale-0"
                      )}
                      onClick={() => toggleExpandido(g.paiKey)}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3 overflow-visible sm:min-w-[0]">
                        <button
                          type="button"
                          className="-ml-1 mt-0.5 shrink-0 p-0.5 text-[var(--muted)] hover:text-[var(--foreground)]"
                          aria-label={exp ? "Recolher" : "Expandir"}
                        >
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            className={`transition ${exp ? "rotate-90" : ""}`}
                          >
                            <path d="M9 18l6-6-6-6" />
                          </svg>
                        </button>
                        <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[var(--card-border)] bg-[var(--muted)]/10">
                          <MiniaturaListaGrupo g={g} todosProdutos={produtos} />
                          {semEstoque && (
                            <span className="absolute inset-x-0 bottom-0 bg-neutral-900/80 py-px text-center text-[7px] font-bold uppercase tracking-wide text-white">
                              Esgotado
                            </span>
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold text-[var(--foreground)]">
                                <span className="min-w-0 break-words">{representante?.nome_produto}</span>
                                {linhas.some((l) => l.kit_componentes != null && l.kit_componentes.length > 0) && (
                                  <span
                                    className="shrink-0 rounded-full bg-emerald-600 px-2.5 py-0.5 text-[10px] font-bold text-white"
                                    title="Kit: a venda baixa automaticamente o estoque dos produtos que o compõem; o estoque do kit é calculado, não editável."
                                  >
                                    KIT
                                  </span>
                                )}
                                {todosInativos && (
                                  <span
                                    className={cn(
                                      AMBER_PREMIUM_SHELL,
                                      AMBER_PREMIUM_TEXT_PRIMARY,
                                      "shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold shadow-none"
                                    )}
                                  >
                                    Inativo
                                  </span>
                                )}
                                {semEstoque && !todosInativos && (
                                  <span className="shrink-0 rounded-full bg-[var(--muted)]/15 px-2.5 py-1 text-xs font-medium text-[var(--muted)]">
                                    Sem estoque
                                  </span>
                                )}
                                {statusAlteracaoGrupo(g) === "pendente" && (
                                  <span
                                    className={cn(
                                      AMBER_PREMIUM_SHELL,
                                      AMBER_PREMIUM_TEXT_PRIMARY,
                                      "shrink-0 rounded-full px-2.5 py-1 text-xs font-medium shadow-none"
                                    )}
                                    title="Alteração aguardando aprovação do admin"
                                  >
                                    Em análise
                                  </span>
                                )}
                                {statusAlteracaoGrupo(g) === "aprovado" && (
                                  <span className={cn(SUCCESS_PREMIUM_SHELL, SUCCESS_PREMIUM_TEXT_PRIMARY, "shrink-0 rounded-full px-2.5 py-1 text-xs font-medium")}>
                                    Aprovado
                                  </span>
                                )}
                                {statusAlteracaoGrupo(g) === "rejeitado" && (
                                  <span
                                    className={cn(DANGER_PREMIUM_SHELL, DANGER_PREMIUM_TEXT_PRIMARY, "shrink-0 rounded-full px-2.5 py-1 text-xs font-medium")}
                                    title={motivoRejeicaoGrupo(g) ? `Motivo: ${motivoRejeicaoGrupo(g)}` : undefined}
                                  >
                                    Reprovado
                                  </span>
                                )}
                                {operaNoCd && (
                                  <HelpBubble
                                    open={helpCdBadgeKey === g.paiKey}
                                    onOpen={() => setHelpCdBadgeKey(g.paiKey)}
                                    onClose={() => setHelpCdBadgeKey((k) => (k === g.paiKey ? null : k))}
                                    ariaLabel="Sobre o Centro de Distribuição"
                                    trigger={(props) => (
                                      <span
                                        {...props}
                                        className={cn(PRIMARY_ACTION_BLUE_BADGE_SOLID, "inline-flex shrink-0 cursor-help items-center rounded-full px-2.5 py-1 text-xs font-medium")}
                                      >
                                        CD
                                      </span>
                                    )}
                                  >
                                    <p>
                                      Este produto é administrado pelo{" "}
                                      <strong className="text-[var(--foreground)]">Centro de Distribuição DropCore</strong> —
                                      o estoque só muda por conferência física da operação, não editando aqui.
                                    </p>
                                    <p className="mt-2">
                                      Pra repor, declare remessa em{" "}
                                      <a href="/fornecedor/cd" className="font-medium underline underline-offset-2">
                                        Centro de Distribuição
                                      </a>
                                      .
                                    </p>
                                  </HelpBubble>
                                )}
                              </p>
                            </div>
                            <div className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
                              <details data-menu-acoes className="group relative open:z-40">
                                <summary
                                  aria-label="Ações do produto"
                                  className="flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-md text-[var(--muted)] transition hover:bg-[var(--muted)]/12 hover:text-[var(--foreground)] [&::-webkit-details-marker]:hidden"
                                >
                                  <IconTresPontosVerticais size={17} />
                                </summary>
                                <div className="absolute right-0 z-20 mt-1.5 min-w-[10rem] rounded-lg border border-[var(--card-border)] bg-[var(--card)] p-1 shadow-md">
                                  <Link
                                    href={hrefCriarVariantes(g.paiKey)}
                                    className="block rounded-md px-3 py-2 text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12"
                                  >
                                    Editar
                                  </Link>
                                  <Link
                                    href={`${hrefCriarVariantes(g.paiKey)}#midia`}
                                    className="block rounded-md px-3 py-2 text-sm text-[var(--foreground)] hover:bg-[var(--muted)]/12"
                                  >
                                    Trocar foto
                                  </Link>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (solicitandoExclusao === g.paiKey) return;
                                      if (statusAlteracaoGrupo(g) === "pendente") {
                                        setFormError(
                                          "Não é possível pedir exclusão enquanto houver alterações em análise neste produto. Aguarde a análise da DropCore."
                                        );
                                        return;
                                      }
                                      confirmarSolicitarExclusaoGrupo(g);
                                    }}
                                    disabled={solicitandoExclusao === g.paiKey}
                                    className="block w-full rounded-md px-3 py-2 text-left text-sm text-red-600 hover:bg-red-100 dark:text-red-400 dark:hover:bg-red-950/50 disabled:cursor-wait disabled:opacity-80"
                                    title={
                                      statusAlteracaoGrupo(g) === "pendente"
                                        ? "Há alterações em análise neste produto"
                                        : "Pedir exclusão (aprovação DropCore)"
                                    }
                                  >
                                    {solicitandoExclusao === g.paiKey ? "Enviando..." : "Excluir"}
                                  </button>
                                </div>
                              </details>
                            </div>
                          </div>
                          <p className="mt-0.5 break-words text-sm text-[var(--muted)]">
                            <span className="font-mono text-[var(--muted)] break-all">{g.paiKey}</span>
                            {baseVariantes.length > 0 && (
                              <span> · Variantes ({baseVariantes.length})</span>
                            )}
                          </p>
                          {(() => {
                            const custos = baseVariantes
                              .map((p) => p.custo_base)
                              .filter((c): c is number => c != null && Number.isFinite(c) && c > 0);
                            if (custos.length === 0) return null;
                            const min = Math.min(...custos);
                            const max = Math.max(...custos);
                            const txt = min === max ? fmtCustoBaseFornecedor(min) : `${fmtCustoBaseFornecedor(min)} a ${fmtCustoBaseFornecedor(max)}`;
                            const totalMin = calcularCustoTotal(min);
                            const totalMax = calcularCustoTotal(max);
                            const totalTxt =
                              totalMin === totalMax
                                ? fmtCustoBaseFornecedor(totalMin)
                                : `${fmtCustoBaseFornecedor(totalMin)} a ${fmtCustoBaseFornecedor(totalMax)}`;
                            return (
                              <div className="mt-1 flex flex-col gap-0.5 text-sm text-[var(--muted)] sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-1 sm:gap-y-0">
                                <span>
                                  Custo: <span className="font-semibold tabular-nums text-[var(--foreground)]">{txt}</span>
                                  <span className="text-[var(--muted)]"> / un.</span>
                                </span>
                                <span className="hidden text-[var(--muted)] sm:inline"> · </span>
                                <span className="flex items-center gap-1">
                                  <span>
                                    Seller paga: <span className="font-semibold tabular-nums text-[var(--foreground)]">{totalTxt}</span>
                                    <span className="text-[var(--muted)]"> / un.</span>
                                  </span>
                                  <HelpBubble
                                    open={helpSellerPagaKey === g.paiKey}
                                    onOpen={() => setHelpSellerPagaKey(g.paiKey)}
                                    onClose={() => setHelpSellerPagaKey((k) => (k === g.paiKey ? null : k))}
                                    ariaLabel="Sobre a taxa de intermediação DropCore"
                                  >
                                    <p>
                                      O DropCore soma uma <strong className="text-[var(--foreground)]">taxa de intermediação de 10%</strong> sobre
                                      o seu preço de custo — ela cobre crédito ao seller e manutenção da plataforma.
                                    </p>
                                    <p className="mt-2">
                                      Você continua recebendo <strong className="text-[var(--foreground)]">exatamente o valor de custo cadastrado</strong>, nunca menos.
                                    </p>
                                  </HelpBubble>
                                </span>
                                {operaNoCd && cdFulfillmentTaxa != null && (
                                  <>
                                    <span className="hidden text-[var(--muted)] sm:inline"> · </span>
                                    <span className="flex items-center gap-1">
                                      <span>
                                        Taxa CD:{" "}
                                        <span className="font-semibold tabular-nums text-[var(--foreground)]">
                                          {cdFulfillmentTaxa > 0
                                            ? BRL_CUSTO_FORNECEDOR.format(cdFulfillmentTaxa * pecasPorUnidade)
                                            : `${BRL_CUSTO_FORNECEDOR.format(0)} (isento)`}
                                        </span>
                                        <span className="text-[var(--muted)]">
                                          {cdFulfillmentTaxa > 0 && pecasPorUnidade > 1
                                            ? ` (${BRL_CUSTO_FORNECEDOR.format(cdFulfillmentTaxa)} × ${pecasPorUnidade} peças)`
                                            : " / peça"}
                                        </span>
                                      </span>
                                      <HelpBubble
                                        open={helpCdTaxaKey === g.paiKey}
                                        onOpen={() => setHelpCdTaxaKey(g.paiKey)}
                                        onClose={() => setHelpCdTaxaKey((k) => (k === g.paiKey ? null : k))}
                                        ariaLabel="Sobre a taxa de fulfillment do CD"
                                      >
                                        <p>
                                          Taxa cobrada <strong className="text-[var(--foreground)]">por peça</strong> que
                                          sair do Centro de Distribuição — multiplica pela quantidade: um kit de 2 peças
                                          (ou um pedido de 2 unidades) paga 2×, de 3 paga 3×.
                                        </p>
                                        <p className="mt-2">
                                          Sai do seu repasse (o que você recebe), nunca do valor que o seller paga.
                                        </p>
                                      </HelpBubble>
                                    </span>
                                  </>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    </div>

                    {/* Variantes: cartões (sem scroll horizontal) até lg; tabela a partir de lg */}
                    {exp && linhas.length > 0 && (
                      <>
                      <div className="border-t border-[var(--card-border)] bg-[var(--card)] px-3 py-2 sm:px-4 sm:py-2">
                        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-nowrap sm:items-center sm:justify-between sm:gap-2.5">
                        {/* Desktop: altura 28px, texto xs, largura só do conteúdo — não estica pela linha.
                            Pílulas soltas com gap (não coladas) — rounded-full em botões adjacentes sem
                            gap cria um entalhe na costura do meio; padrão real é o das abas do
                            seller/dashboard (pílulas independentes, gap-1.5). */}
                        <div className="flex h-8 w-full min-w-0 gap-1.5 sm:h-7 sm:w-auto sm:flex-none">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setModoListaVariantes("agrupado-cor");
                            }}
                            className={`flex h-full min-h-0 min-w-0 flex-1 items-center justify-center rounded-full px-2.5 text-center text-[11px] font-medium leading-none transition sm:flex-initial sm:px-3 sm:text-xs sm:font-normal ${
                              modoListaVariantes === "agrupado-cor"
                                ? "bg-emerald-600 text-white hover:bg-emerald-700 sm:font-medium"
                                : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--muted)] hover:bg-[var(--muted)]/10 hover:text-[var(--foreground)]"
                            }`}
                            title="Agrupado por cor"
                          >
                            <span className="sm:hidden">Por cor</span>
                            <span className="hidden sm:inline">Agrupado por cor</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setModoListaVariantes("sku");
                            }}
                            className={`flex h-full min-h-0 min-w-0 flex-1 items-center justify-center rounded-full px-2.5 text-center text-[11px] font-medium leading-none transition sm:flex-initial sm:px-3 sm:text-xs sm:font-normal ${
                              modoListaVariantes === "sku"
                                ? "bg-emerald-600 text-white hover:bg-emerald-700 sm:font-medium"
                                : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--muted)] hover:bg-[var(--muted)]/10 hover:text-[var(--foreground)]"
                            }`}
                            title="Detalhado por SKU"
                          >
                            <span className="sm:hidden">Por SKU</span>
                            <span className="hidden sm:inline">Detalhado por SKU</span>
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setMostrarFotosVariantes((v) => !v);
                          }}
                          className="inline-flex h-8 w-full shrink-0 items-center justify-center rounded-full border border-[var(--card-border)] bg-[var(--card)] px-3 text-[11px] font-medium text-[var(--foreground)] shadow-none transition hover:bg-[var(--muted)]/10 sm:h-7 sm:w-auto sm:px-2.5 sm:text-xs sm:font-normal"
                          title={mostrarFotosVariantes ? "Ocultar fotos das variantes" : "Mostrar fotos das variantes"}
                        >
                          <span className="sm:hidden">{mostrarFotosVariantes ? "Ocultar" : "Fotos"}</span>
                          <span className="hidden sm:inline">{mostrarFotosVariantes ? "Ocultar fotos" : "Mostrar fotos"}</span>
                        </button>
                        </div>
                      </div>
                      {!mostrarFotosVariantes ? (
                        <div className="border-t border-[var(--card-border)] bg-[var(--card)] px-3 py-4 text-sm text-[var(--muted)] sm:px-4">
                          Variantes ocultas nesta visualização.
                        </div>
                      ) : null}
                      {mostrarFotosVariantes && modoListaVariantes === "agrupado-cor" && (
                        <>
                          <div className="min-w-0 border-t border-[var(--card-border)] bg-[var(--card)] p-4">
                            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 md:gap-3">
                            {gruposCor.map((gc) => {
                              const rowCor = gc.itens[0];
                              if (!rowCor) return null;
                              const lfCor = getLinkFotos(rowCor, produtos) || rowCor.link_fotos;
                              const fallbackCor =
                                gc.itens
                                  .map((p) => (p.imagem_url ?? "").trim())
                                  .find((u) => u.length > 0) ?? null;
                              const custos = gc.itens
                                .map((p) => p.custo_base)
                                .filter((c): c is number => c != null && Number.isFinite(c) && c > 0);
                              const custoTxt =
                                custos.length === 0
                                  ? "—"
                                  : Math.min(...custos) === Math.max(...custos)
                                    ? fmtCustoBaseFornecedor(custos[0])
                                    : `${fmtCustoBaseFornecedor(Math.min(...custos))} a ${fmtCustoBaseFornecedor(Math.max(...custos))}`;
                              const ordemTamanho: Record<string, number> = {
                                XXPP: 0,
                                XPP: 1,
                                PP: 2,
                                P: 3,
                                M: 4,
                                G: 5,
                                GG: 6,
                                XG: 7,
                                XGG: 8,
                                EXG: 9,
                                EXGG: 10,
                                U: 11,
                                UN: 11,
                                UNICO: 11,
                                "ÚNICO": 11,
                              };
                              const itensOrdenados = [...gc.itens].sort((a, b) => {
                                const ta = (a.tamanho ?? "").trim().toUpperCase();
                                const tb = (b.tamanho ?? "").trim().toUpperCase();
                                const oa = ordemTamanho[ta] ?? 999;
                                const ob = ordemTamanho[tb] ?? 999;
                                if (oa !== ob) return oa - ob;
                                return ta.localeCompare(tb, "pt-BR", { numeric: true });
                              });
                              const estoqueTotal = itensOrdenados.reduce((acc, p) => acc + (p.estoque_atual ?? 0), 0);
                              return (
                                <div
                                  key={`m-${gc.key}`}
                                  className="min-w-0 rounded-2xl border border-[var(--card-border)] bg-[var(--card)] p-4 shadow-sm transition-colors hover:border-emerald-500/35"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {/* Cabeçalho: linha 1 = cor + ações; linha 2 = preço/estoque em largura total (evita quebra no meio de “Total em estoque”) */}
                                  <div className="min-w-0 space-y-2.5">
                                    <div className="flex min-w-0 flex-nowrap items-center justify-between gap-2">
                                      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                                        <p className="min-w-0 truncate text-sm font-bold tracking-tight text-[var(--foreground)]">
                                          {gc.corLabel}
                                        </p>
                                        <span className="inline-flex shrink-0 rounded-full bg-[var(--muted)]/12 px-2 py-0.5 text-xs font-medium text-[var(--foreground)]">
                                          {gc.itens.length} SKU(s)
                                        </span>
                                      </div>
                                      <details
                                        className="relative shrink-0"
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <summary
                                          className="flex h-9 w-9 cursor-pointer list-none items-center justify-center rounded-lg border border-[var(--card-border)] bg-[var(--card)] text-[var(--muted)] shadow-sm transition hover:bg-[var(--muted)]/10 hover:text-[var(--foreground)] [&::-webkit-details-marker]:hidden"
                                          aria-label="Mais opções desta cor"
                                        >
                                          <IconTresPontosVerticais size={18} />
                                        </summary>
                                        <div className="absolute right-0 top-[calc(100%+6px)] z-40 min-w-[12.5rem] rounded-xl border border-[var(--card-border)] bg-[var(--card)] py-1 shadow-lg ring-1 ring-[var(--foreground)]/[0.05]">
                                          <button
                                            type="button"
                                            className="block w-full px-3 py-2.5 text-left text-sm text-[var(--foreground)] transition hover:bg-[var(--muted)]/12"
                                            onClick={(e) => {
                                              closeFornecedorVariantMenu(e.currentTarget);
                                              openEdit(rowCor);
                                            }}
                                          >
                                            Editar
                                          </button>
                                          {lfCor ? (
                                            <a
                                              href={lfCor}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="block w-full px-3 py-2.5 text-left text-sm text-[var(--foreground)] transition hover:bg-[var(--muted)]/12"
                                              onClick={(e) => closeFornecedorVariantMenu(e.currentTarget)}
                                            >
                                              Ver fotos
                                            </a>
                                          ) : (
                                            <span className="block cursor-not-allowed px-3 py-2.5 text-left text-sm text-[var(--muted)] opacity-50">
                                              Ver fotos
                                            </span>
                                          )}
                                          <button
                                            type="button"
                                            className="block w-full px-3 py-2.5 text-left text-sm text-[var(--primary-blue)] transition hover:bg-[var(--muted)]/12"
                                            onClick={(e) => {
                                              closeFornecedorVariantMenu(e.currentTarget);
                                              fotoPorCorHandleRef.current[gc.key]?.pickFile();
                                            }}
                                          >
                                            Trocar foto
                                          </button>
                                          <button
                                            type="button"
                                            disabled={!rowCor.imagem_url}
                                            className="block w-full px-3 py-2.5 text-left text-sm text-[var(--danger)] transition hover:bg-[var(--muted)]/12 disabled:cursor-not-allowed disabled:opacity-40"
                                            onClick={(e) => {
                                              closeFornecedorVariantMenu(e.currentTarget);
                                              fotoPorCorHandleRef.current[gc.key]?.deleteImage();
                                            }}
                                          >
                                            Excluir foto
                                          </button>
                                        </div>
                                      </details>
                                    </div>
                                    <div className="flex min-w-0 flex-row items-center justify-between gap-2 rounded-lg bg-[var(--muted)]/8 px-3 py-2 text-xs leading-snug sm:text-sm">
                                      <span className="min-w-0 pr-1 text-[var(--foreground)]">
                                        <span className="font-normal">Preço </span>
                                        <span className="font-semibold tabular-nums">{custoTxt}</span>
                                      </span>
                                      <span
                                        className="h-3.5 w-px shrink-0 bg-[var(--card-border)] opacity-90 sm:h-4"
                                        aria-hidden
                                      />
                                      <span className="shrink-0 whitespace-nowrap pl-1 text-right text-[var(--muted)]">
                                        Total em estoque:{" "}
                                        <span className="font-semibold tabular-nums text-[var(--foreground)]">{estoqueTotal}</span>
                                      </span>
                                    </div>
                                  </div>

                                  {/* Mobile: foto em cima + tabela largura total (sem scroll lateral). md+: igual desktop, foto | tabela com links alinhados à GG. */}
                                  <div className="mt-4 flex min-w-0 flex-col gap-4 md:grid md:grid-cols-[10rem_minmax(0,1fr)] md:items-stretch md:gap-x-4">
                                    <div className="flex w-full min-w-0 max-w-full shrink-0 flex-col md:h-full md:min-h-0 md:max-w-[10rem]">
                                    {mostrarFotosVariantes ? (
                                      <FotoVariacaoCell
                                        ref={(node) => {
                                          if (node) fotoPorCorHandleRef.current[gc.key] = node;
                                          else delete fotoPorCorHandleRef.current[gc.key];
                                        }}
                                        variant="stacked"
                                        stackedSize="large"
                                        stackedHideInlineActions
                                        skuId={rowCor.id}
                                        imagemUrl={rowCor.imagem_url ?? null}
                                        fallbackImagemUrl={fallbackCor || fallbackImagemSkuPai(rowCor, g)}
                                        linkFotosUrl={lfCor}
                                        onUpdate={async (url) => {
                                          setProdutos((prev) =>
                                            prev.map((p) => (p.id === rowCor.id ? { ...p, imagem_url: url } : p))
                                          );
                                          const mesmaCor = linhas.filter((p) => (p.cor ?? "") === (rowCor.cor ?? ""));
                                          const primeiroDaCor = mesmaCor.sort((a, b) => a.sku.localeCompare(b.sku))[0];
                                          if (primeiroDaCor?.id === rowCor.id && url) {
                                            const sibs = mesmaCor.filter((p) => p.id !== rowCor.id);
                                            if (sibs.length > 0) {
                                              const { data } = await supabaseBrowser.auth.getSession();
                                              const token = data.session?.access_token;
                                              if (token) {
                                                await Promise.all(
                                                  sibs.map((p) =>
                                                    fetch(`/api/fornecedor/produtos/${p.id}`, {
                                                      method: "PATCH",
                                                      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                                                      body: JSON.stringify({ imagem_url: url }),
                                                    })
                                                  )
                                                );
                                                setProdutos((prev) =>
                                                  prev.map((p) => (sibs.some((s) => s.id === p.id) ? { ...p, imagem_url: url } : p))
                                                );
                                              }
                                            }
                                          }
                                        }}
                                        getToken={async () => {
                                          const { data } = await supabaseBrowser.auth.getSession();
                                          return data.session?.access_token ?? null;
                                        }}
                                      />
                                    ) : (
                                      <>
                                        <div className="hidden h-full min-h-0 flex-col md:flex">
                                          <div className="flex min-h-0 flex-1 flex-col items-center justify-end pb-0.5">
                                            <div className="h-40 w-40 shrink-0 rounded-xl border border-dashed border-[var(--card-border)] bg-[var(--muted)]/8" />
                                          </div>
                                          <div className="shrink-0 py-2" aria-hidden />
                                        </div>
                                        <div className="w-full md:hidden">
                                          <div className="aspect-square w-full shrink-0 rounded-xl border border-dashed border-[var(--card-border)] bg-[var(--muted)]/8" />
                                        </div>
                                      </>
                                    )}
                                    </div>
                                    <div className="min-w-0 w-full max-w-full overflow-x-visible rounded-xl bg-[var(--card)] max-md:overflow-hidden max-md:border-0 max-md:shadow-none md:border md:border-[var(--card-border)] md:shadow-sm md:overflow-x-auto md:[-webkit-overflow-scrolling:touch] md:overscroll-x-contain">
                                        <div className="grid w-full min-w-0 grid-cols-[4.5rem_minmax(0,1fr)_3rem] rounded-t-xl border-b border-[var(--card-border)] bg-[var(--surface-subtle)] px-2.5 py-2 text-[11px] font-bold text-[var(--muted)] md:rounded-t-none">
                                          <span>Numeração</span>
                                          <span className="min-w-0">SKU</span>
                                          <span className="text-right">Qtd.</span>
                                        </div>
                                        {itensOrdenados.map((p) => (
                                          <div
                                            key={p.id}
                                            className="grid w-full min-w-0 grid-cols-[4.5rem_minmax(0,1fr)_3rem] items-center border-b border-[var(--card-border)]/50 px-2.5 py-2 text-xs last:border-b-0 max-md:last:rounded-b-xl"
                                          >
                                            <span className="font-bold text-[var(--foreground)]">{(p.tamanho ?? "—").toUpperCase()}</span>
                                            <span className="min-w-0 whitespace-nowrap font-mono text-[11px] font-normal leading-snug text-[var(--muted)]">{p.sku}</span>
                                            <span
                                              className={`flex items-center justify-end text-right text-xs font-bold tabular-nums ${(p.estoque_atual ?? 0) <= 0 ? "text-[var(--danger)]" : "text-[var(--foreground)]"}`}
                                              title={tituloEstoqueMl(p)}
                                            >
                                              {p.estoque_atual != null ? p.estoque_atual : "—"}
                                              <AvisoSemCorrespondenciaMl produto={p} />
                                            </span>
                                          </div>
                                        ))}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                            </div>
                          </div>
                        </>
                      )}
                      {mostrarFotosVariantes && modoListaVariantes === "sku" && (
                        <>
                      <div className="min-w-0 border-t border-[var(--card-border)] bg-[var(--card)] p-3 lg:hidden">
                        {linhas.map((row) => {
                          const lf = getLinkFotos(row, produtos) || row.link_fotos;
                          return (
                            <div key={row.id} className="mb-3 min-w-0 rounded-2xl border border-[var(--card-border)] bg-[var(--card)] px-3 py-2.5 last:mb-0" onClick={(e) => e.stopPropagation()}>
                              <div className="flex gap-2.5 min-w-0 items-start">
                                <FotoVariacaoCell
                                  variant="table"
                                  skuId={row.id}
                                  imagemUrl={row.imagem_url ?? null}
                                  fallbackImagemUrl={fallbackImagemSkuPai(row, g)}
                                  linkFotosUrl={lf}
                                  onUpdate={async (url) => {
                                      setProdutos((prev) =>
                                        prev.map((p) => (p.id === row.id ? { ...p, imagem_url: url } : p))
                                      );
                                      const mesmaCor = linhas.filter((p) => (p.cor ?? "") === (row.cor ?? ""));
                                      const primeiroDaCor = mesmaCor.sort((a, b) => a.sku.localeCompare(b.sku))[0];
                                      if (primeiroDaCor?.id === row.id && url) {
                                        const sibs = mesmaCor.filter((p) => p.id !== row.id);
                                        if (sibs.length > 0) {
                                          const { data } = await supabaseBrowser.auth.getSession();
                                          const token = data.session?.access_token;
                                          if (token) {
                                            await Promise.all(
                                              sibs.map((p) =>
                                                fetch(`/api/fornecedor/produtos/${p.id}`, {
                                                  method: "PATCH",
                                                  headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                                                  body: JSON.stringify({ imagem_url: url }),
                                                })
                                              )
                                            );
                                            setProdutos((prev) =>
                                              prev.map((p) => (sibs.some((s) => s.id === p.id) ? { ...p, imagem_url: url } : p))
                                            );
                                          }
                                        }
                                      }
                                    }}
                                    getToken={async () => {
                                      const { data } = await supabaseBrowser.auth.getSession();
                                      return data.session?.access_token ?? null;
                                    }}
                                />
                                <div className="min-w-0 flex-1 pt-0.5">
                                  <div className="flex items-start justify-between gap-2 min-w-0">
                                    <div className="min-w-0 flex-1">
                                      <p className="text-sm font-medium leading-snug text-[var(--foreground)]">
                                        <CorCelulaProduto cor={row.cor} />
                                        <span className="mx-1 text-[var(--muted)]">·</span>
                                        <span className="font-normal text-[var(--muted)]">{row.tamanho || "—"}</span>
                                      </p>
                                      <p className="mt-0.5 break-all font-mono text-xs leading-tight text-[var(--muted)]">{row.sku}</p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => openEdit(row)}
                                      className="-mr-1 shrink-0 rounded-md border border-[var(--card-border)] px-2 py-1.5 text-[11px] font-medium text-[var(--foreground)] transition hover:bg-[var(--muted)]/12 touch-manipulation"
                                    >
                                      Editar
                                    </button>
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[var(--muted)]">
                                    <span>
                                      Custo{" "}
                                      <span className="tabular-nums font-medium text-[var(--foreground)]">
                                        {fmtCustoBaseFornecedor(row.custo_base)}
                                      </span>
                                    </span>
                                    <span>
                                      Seller paga{" "}
                                      <span className="tabular-nums font-medium text-[var(--foreground)]">
                                        {row.custo_base != null && row.custo_base > 0
                                          ? fmtCustoBaseFornecedor(calcularCustoTotal(row.custo_base))
                                          : "—"}
                                      </span>
                                    </span>
                                    <span>
                                      Estoque{" "}
                                      <span
                                        className={`tabular-nums font-medium ${(row.estoque_atual ?? 0) <= 0 ? "text-[var(--danger)]" : "text-[var(--foreground)]"}`}
                                        title={tituloEstoqueMl(row)}
                                      >
                                        {row.estoque_atual != null ? row.estoque_atual : "—"}
                                        <AvisoSemCorrespondenciaMl produto={row} />
                                      </span>
                                    </span>
                                    {lf ? (
                                      <a
                                        href={lf}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="font-medium text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 underline underline-offset-2 break-all"
                                      >
                                        Link fotos
                                      </a>
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      <div className="hidden min-w-0 overflow-x-auto border-t border-[var(--card-border)]/60 lg:block">
                        <table className="w-full min-w-[700px] table-fixed text-sm">
                          <thead>
                            <tr className="bg-[var(--muted)]/10 text-left text-xs text-[var(--muted)]">
                              <th className="w-[4.25rem] px-2 py-2 font-medium lg:px-3">
                                <span className="block">Foto</span>
                                <span className="block text-[10px] font-normal text-[var(--muted)]">SKU</span>
                              </th>
                              <th className="w-[15%] px-2 py-2 font-medium lg:px-3">Cor</th>
                              <th className="w-[7%] px-2 py-2 font-medium lg:px-3">Tam.</th>
                              <th className="w-[15%] px-2 py-2 font-medium lg:px-3">SKU</th>
                              <th className="w-[10%] px-2 py-2 text-right font-medium lg:px-3">Custo</th>
                              <th className="w-[10%] px-2 py-2 text-right font-medium lg:px-3">Seller paga</th>
                              <th className="w-[6%] px-2 py-2 text-right font-medium lg:px-3">Est.</th>
                              <th className="w-[9%] px-2 py-2 font-medium lg:px-3">
                                <span className="block">Fotos</span>
                                <span className="block text-[10px] font-normal text-[var(--muted)]">Álbum</span>
                              </th>
                              <th className="w-[4.5rem] px-2 py-2 text-right font-medium lg:pl-3 lg:pr-4">Ações</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--card-border)]/60">
                            {linhas.map((row) => {
                              const lf = getLinkFotos(row, produtos) || row.link_fotos;
                              return (
                                <tr key={row.id} className="hover:bg-[var(--muted)]/8">
                                  <td className="px-2 py-1.5 align-top lg:px-3">
                                    <FotoVariacaoCell
                                      skuId={row.id}
                                      imagemUrl={row.imagem_url ?? null}
                                      fallbackImagemUrl={fallbackImagemSkuPai(row, g)}
                                      linkFotosUrl={lf}
                                      onUpdate={async (url) => {
                                        setProdutos((prev) =>
                                          prev.map((p) => (p.id === row.id ? { ...p, imagem_url: url } : p))
                                        );
                                        const mesmaCor = linhas.filter((p) => (p.cor ?? "") === (row.cor ?? ""));
                                        const primeiroDaCor = mesmaCor.sort((a, b) => a.sku.localeCompare(b.sku))[0];
                                        if (primeiroDaCor?.id === row.id && url) {
                                          const sibs = mesmaCor.filter((p) => p.id !== row.id);
                                          if (sibs.length > 0) {
                                            const { data } = await supabaseBrowser.auth.getSession();
                                            const token = data.session?.access_token;
                                            if (token) {
                                              await Promise.all(
                                                sibs.map((p) =>
                                                  fetch(`/api/fornecedor/produtos/${p.id}`, {
                                                    method: "PATCH",
                                                    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                                                    body: JSON.stringify({ imagem_url: url }),
                                                  })
                                                )
                                              );
                                              setProdutos((prev) =>
                                                prev.map((p) => (sibs.some((s) => s.id === p.id) ? { ...p, imagem_url: url } : p))
                                              );
                                            }
                                          }
                                        }
                                      }}
                                      getToken={async () => {
                                        const { data } = await supabaseBrowser.auth.getSession();
                                        return data.session?.access_token ?? null;
                                      }}
                                    />
                                  </td>
                                  <td className="px-2 py-1.5 align-top break-words text-xs text-[var(--foreground)] lg:px-3">
                                    <CorCelulaProduto cor={row.cor} />
                                  </td>
                                  <td className="px-2 py-1.5 align-top text-xs text-[var(--foreground)] lg:px-3">{row.tamanho || "—"}</td>
                                  <td className="px-2 py-1.5 align-top font-mono text-[11px] leading-snug text-[var(--muted)] break-all lg:px-3">{row.sku}</td>
                                  <td className="px-2 py-1.5 align-top text-right text-xs tabular-nums font-medium text-[var(--foreground)] lg:px-3">
                                    {fmtCustoBaseFornecedor(row.custo_base)}
                                  </td>
                                  <td className="px-2 py-1.5 align-top text-right text-xs tabular-nums font-medium text-[var(--foreground)] lg:px-3">
                                    {row.custo_base != null && row.custo_base > 0
                                      ? fmtCustoBaseFornecedor(calcularCustoTotal(row.custo_base))
                                      : "—"}
                                  </td>
                                  <td className="px-2 py-1.5 align-top text-right text-xs tabular-nums text-[var(--foreground)] lg:px-3">
                                    <span className="inline-flex items-center justify-end" title={tituloEstoqueMl(row)}>
                                      {row.estoque_atual != null ? row.estoque_atual : "—"}
                                      <AvisoSemCorrespondenciaMl produto={row} />
                                    </span>
                                  </td>
                                  <td className="min-w-0 px-2 py-1.5 align-top lg:px-3">
                                    {lf ? (
                                      <a
                                        href={lf}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 text-xs break-all line-clamp-2 block"
                                      >
                                        Ver
                                      </a>
                                    ) : (
                                      <span className="text-[var(--muted)] text-xs">—</span>
                                    )}
                                  </td>
                                  <td className="px-2 py-1.5 text-right align-top lg:pl-3 lg:pr-4">
                                    <button
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); openEdit(row); }}
                                      className="inline-flex items-center rounded-md px-2 py-1 text-xs font-medium text-emerald-600 hover:bg-emerald-100 dark:text-emerald-400 dark:hover:bg-emerald-950/50 dark:hover:text-emerald-300"
                                    >
                                      Editar
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                      </>
                    )}
                      {representante ? (
                        <>
                          <ProdutoResumoListaGrupo
                            grupoKey={g.paiKey}
                            pai={g.pai}
                            filhosVariantes={g.filhos}
                            representante={representante}
                            linkAlbum={getLinkFotos(representante, produtos) || representante.link_fotos}
                            editHref={hrefCriarVariantes(g.paiKey)}
                            fornecedorExpedicao={fornecedorExpedicao}
                          />
                        </>
                      ) : null}
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Modal Edit */}
      {modal === "edit" && editando && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/50 backdrop-blur-md" onClick={() => !formLoading && setModal("none")}>
          <div
            className="w-full max-w-md max-h-[min(92dvh,40rem)] min-w-0 overflow-y-auto overscroll-contain rounded-xl border border-[var(--card-border)] bg-[var(--card)] p-4 shadow-xl sm:p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-4 break-words text-base font-semibold text-[var(--foreground)]">Editar produto · {editando.sku}</h3>
            <form onSubmit={handleEdit} className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs text-[var(--muted)]">Nome do produto *</label>
                <input
                  type="text"
                  value={editNome}
                  onChange={(e) => setEditNome(e.target.value)}
                  onBlur={() => setEditNome(toTitleCase(editNome))}
                  placeholder="Ex: Camiseta Básica"
                  className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="mb-1.5 block text-xs text-[var(--muted)]">Cor</label>
                  <input
                    type="text"
                    value={editCor}
                    onChange={(e) => setEditCor(e.target.value)}
                    onBlur={() => setEditCor(toTitleCase(editCor))}
                    placeholder="Ex: Preto"
                    className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs text-[var(--muted)]">Tamanho</label>
                  <input
                    type="text"
                    value={editTamanho}
                    onChange={(e) => setEditTamanho(e.target.value)}
                    onBlur={() => setEditTamanho(editTamanho.trim().toUpperCase())}
                    placeholder="Ex: M"
                    className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-[var(--muted)]">Descrição</label>
                <textarea
                  value={editDescricao}
                  onChange={(e) => setEditDescricao(e.target.value)}
                  onBlur={() => setEditDescricao(toTitleCase(editDescricao))}
                  placeholder="Descrição do produto"
                  rows={2}
                  className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40 resize-none"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1.5 block text-xs text-[var(--muted)]">Comp (cm)</label>
                  <input
                    type="text"
                    value={editComp}
                    onChange={(e) => setEditComp(e.target.value)}
                    placeholder="—"
                    className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs text-[var(--muted)]">Larg (cm)</label>
                  <input
                    type="text"
                    value={editLarg}
                    onChange={(e) => setEditLarg(e.target.value)}
                    placeholder="—"
                    className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs text-[var(--muted)]">Alt (cm)</label>
                  <input
                    type="text"
                    value={editAlt}
                    onChange={(e) => setEditAlt(e.target.value)}
                    placeholder="—"
                    className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-[var(--muted)]">Peso (kg)</label>
                <input type="text" inputMode="decimal" value={editPeso} onChange={(e) => setEditPeso(e.target.value)} placeholder="—" className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40" />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="mb-1.5 block text-xs text-[var(--muted)]">Custo por unidade (R$)</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={editCusto}
                    onChange={(e) => setEditCusto(e.target.value)}
                    placeholder="0"
                    className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>
                <div>
                  <label className="mb-1.5 block text-xs text-[var(--muted)]">Estoque</label>
                  {operaNoCd ? (
                    <div className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--muted)]/10 px-3 py-2.5 text-sm text-[var(--muted)]">
                      {editEstoque || "0"} <span className="text-[11px]">(somente leitura — Centro de Distribuição)</span>
                    </div>
                  ) : (
                    <input
                      type="text"
                      inputMode="numeric"
                      value={editEstoque}
                      onChange={(e) => setEditEstoque(e.target.value)}
                      placeholder="0"
                      className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                    />
                  )}
                </div>
              </div>
              {operaNoCd && (
                <p className="text-[11px] text-[var(--muted)]">
                  Esse SKU é administrado pelo Centro de Distribuição DropCore — o estoque só muda pela conferência
                  física de entrada. Declare uma remessa em{" "}
                  <a href="/fornecedor/cd" className="font-medium text-emerald-700 dark:text-emerald-400 hover:underline">
                    Centro de Distribuição
                  </a>.
                </p>
              )}
              <div>
                <label className="mb-1.5 block text-xs text-[var(--muted)]">Link das fotos (esta variante)</label>
                <input
                  type="url"
                  value={editLinkFotos}
                  onChange={(e) => setEditLinkFotos(e.target.value)}
                  placeholder="https://drive.google.com/... ou link do Dropbox, etc."
                  className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40"
                />
                <p className="text-[11px] text-[var(--muted)] mt-1">Cada variante pode ter seu próprio link de fotos</p>
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-[var(--muted)]">
                  Despacho / CD desta variante (opcional)
                </label>
                <textarea
                  value={editExpedicao}
                  onChange={(e) => setEditExpedicao(e.target.value)}
                  rows={3}
                  placeholder="Só preencha se for diferente do CD padrão no cadastro da empresa. Ex.: CD Santa Catarina + endereço completo."
                  className="w-full rounded-lg border border-[var(--card-border)] bg-[var(--surface-subtle)] px-3 py-2.5 text-sm text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/40 resize-y min-h-[4rem]"
                />
                <p className={cn("mt-1 text-[10px] leading-snug", AMBER_PREMIUM_TEXT_BODY)}>
                  Alterações seguem para análise da DropCore como os outros campos.
                </p>
              </div>
              {formError && <p className="text-sm text-[var(--danger)]">{formError}</p>}
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => !formLoading && setModal("none")}
                  className="flex-1 rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--muted)] hover:bg-[var(--muted)]/10"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={formLoading}
                  className="flex-1 rounded-md bg-emerald-600 text-white font-semibold px-2.5 py-1.5 text-[11px] hover:bg-emerald-700 disabled:opacity-60 shadow-sm"
                >
                  {formLoading ? "Salvando..." : "Salvar"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {confirmacaoExclusaoGrupo ? (
        <ModalOverlay onBackdropClick={() => setConfirmacaoExclusaoGrupo(null)}>
          <div className={cn(MODAL_PANEL_BODY_CLASS, "p-5")}>
            <p className="font-semibold text-[var(--foreground)]">{confirmacaoExclusaoGrupo.titulo}</p>
            <p className="mt-1.5 text-sm text-[var(--muted)]">{confirmacaoExclusaoGrupo.mensagem}</p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmacaoExclusaoGrupo(null)}
                className="rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const g = confirmacaoExclusaoGrupo.g;
                  setConfirmacaoExclusaoGrupo(null);
                  void handleSolicitarExclusaoGrupo(g);
                }}
                className="rounded-md bg-[var(--danger)] px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:opacity-90 dark:bg-red-500 dark:hover:bg-red-400 dark:ring-1 dark:ring-inset dark:ring-white/20"
              >
                Pedir exclusão
              </button>
            </div>
          </div>
        </ModalOverlay>
      ) : null}

      {kitModalAberto
        ? (() => {
            // Kit não pode ser componente de kit — grupos cujo código já é de kit ficam fora.
            const gruposElegiveis = grupos.filter((g) => !g.paiKey.toUpperCase().includes("KIT"));
            const grupoSel = gruposElegiveis.find((g) => g.paiKey === kitGrupoKey) ?? null;

            // ---- modo "Cor única": N unidades do mesmo SKU, 1 variante por cor/tamanho já cadastrado ----
            const componentesUnica = grupoSel
              ? grupoSel.filhos.length > 0
                ? grupoSel.filhos
                : grupoSel.pai
                  ? [grupoSel.pai]
                  : []
              : [];
            const nomeBase = (grupoSel?.pai ?? grupoSel?.filhos[0])?.nome_produto ?? "";
            const custoUnit = componentesUnica[0]?.custo_base ?? null;

            // ---- modo "Cores variadas": combos de 2+ cores do mesmo grupo ----
            const coresDisponiveis = grupoSel
              ? dedupeSemCase(grupoSel.filhos.map((f) => f.cor).filter((c): c is string => !!c))
              : [];
            const tamanhosDisponiveis = grupoSel
              ? ordenarTamanhosKit(dedupeSemCase(grupoSel.filhos.map((f) => f.tamanho).filter((t): t is string => !!t)))
              : [];

            const prefixoDoGrupo = (() => {
              const rep = componentesUnica[0] ?? grupoSel?.filhos[0] ?? grupoSel?.pai;
              return rep?.sku.match(/^[A-Za-z]+/)?.[0] ?? "";
            })();

            function toggleComboCor(comboId: string, cor: string) {
              setKitCombos((prev) =>
                prev.map((c) => {
                  if (c.id !== comboId) return c;
                  const tem = c.cores.includes(cor);
                  const cores = tem ? c.cores.filter((x) => x !== cor) : [...c.cores, cor];
                  const quantidades = { ...c.quantidades };
                  if (tem) delete quantidades[cor];
                  else quantidades[cor] = quantidades[cor] ?? "1";
                  return { ...c, cores, quantidades, nome: c.nomeEditado ? c.nome : cores.join(" e ") };
                })
              );
            }
            function setComboQtd(comboId: string, cor: string, valor: string) {
              setKitCombos((prev) =>
                prev.map((c) => (c.id === comboId ? { ...c, quantidades: { ...c.quantidades, [cor]: valor } } : c))
              );
            }
            function setComboNome(comboId: string, nome: string) {
              setKitCombos((prev) => prev.map((c) => (c.id === comboId ? { ...c, nome, nomeEditado: true } : c)));
            }
            function addCombo() {
              kitComboIdRef.current += 1;
              setKitCombos((prev) => [
                ...prev,
                { id: `combo-${kitComboIdRef.current}`, cores: [], quantidades: {}, nome: "", nomeEditado: false },
              ]);
            }
            function removeCombo(id: string) {
              setKitCombos((prev) => prev.filter((c) => c.id !== id));
            }
            function toggleTamanhoSel(t: string) {
              setKitTamanhosSelecionados((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));
            }

            // Prévia do modo "variada": 1 linha por combo×tamanho que tiver SKU casado em todas as cores.
            const previaVariada = grupoSel
              ? kitCombos
                  .filter((c) => c.cores.length >= 2)
                  .flatMap((combo) =>
                    kitTamanhosSelecionados.map((tamanho) => {
                      const itens = combo.cores.map((cor) => ({
                        cor,
                        qtd: Number(combo.quantidades[cor] || 1),
                        filho: filhoPorCorTamanho(grupoSel, cor, tamanho),
                      }));
                      const completo = itens.every((i) => i.filho != null);
                      const estoqueKits = completo
                        ? Math.min(...itens.map((i) => Math.max(Math.floor(Number(i.filho!.estoque_atual ?? 0) / i.qtd), 0)))
                        : null;
                      return { combo, tamanho, itens, completo, estoqueKits };
                    })
                  )
              : [];

            const podeSalvarUnica = grupoSel != null && componentesUnica.length > 0 && kitNome.trim().length > 0;
            const podeSalvarVariada =
              grupoSel != null &&
              kitNome.trim().length > 0 &&
              previaVariada.some((p) => p.completo);
            const podeSalvar = kitTipo === "unica" ? podeSalvarUnica : podeSalvarVariada;

            const criarKit = async () => {
              if (!fornecedorIdAdmin || kitSalvando || !podeSalvar) return;
              setKitSalvando(true);
              setKitErro(null);
              try {
                const variantes =
                  kitTipo === "unica"
                    ? componentesUnica.map((c) => ({
                        cor: c.cor,
                        tamanho: c.tamanho,
                        componentes: [{ componenteSku: c.sku, quantidade: kitQtd }],
                      }))
                    : previaVariada
                        .filter((p) => p.completo)
                        .map((p) => ({
                          cor: p.combo.nome || p.combo.cores.join(" e "),
                          tamanho: p.tamanho,
                          componentes: p.itens.map((i) => ({ componenteSku: i.filho!.sku, quantidade: i.qtd })),
                        }));

                const res = await fetch("/api/org/kits", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    fornecedorId: fornecedorIdAdmin,
                    prefixo: prefixoDoGrupo,
                    nomeProduto: kitNome.trim(),
                    variantes,
                  }),
                });
                const json = (await res.json().catch(() => null)) as
                  | { ok?: boolean; error?: string; variantes?: { sku: string; cor: string | null; tamanho: string | null; estoque_atual: number }[] }
                  | null;
                if (!res.ok || !json?.ok) {
                  setKitErro(json?.error ?? "Erro ao criar o kit.");
                  return;
                }
                setKitCriados(json.variantes ?? []);
                await load();
              } catch {
                setKitErro("Erro de rede ao criar o kit.");
              } finally {
                setKitSalvando(false);
              }
            };

            return (
              <ModalOverlay onBackdropClick={() => (kitSalvando ? null : setKitModalAberto(false))}>
                <div className={cn(MODAL_PANEL_BODY_CLASS, "max-w-lg p-5")}>
                  {kitCriados ? (
                    <>
                      <p className="font-semibold text-[var(--foreground)]">Kit criado</p>
                      <p className="mt-1.5 text-sm text-[var(--muted)]">
                        Família criada com pai + {Math.max(kitCriados.length - 1, 0)} variante(s). O seller já pode usar
                        esses SKUs nos anúncios — o estoque é calculado dos componentes e recalcula sozinho a cada venda.
                      </p>
                      <ul className="mt-3 space-y-1 text-sm">
                        {kitCriados.map((v) => (
                          <li key={v.sku} className="flex items-center justify-between gap-3">
                            <span className="font-mono text-[13px] text-[var(--foreground)]">{v.sku}</span>
                            <span className="text-[var(--muted)]">
                              {v.cor || v.tamanho ? `${v.cor ?? "—"} · ${v.tamanho ?? "—"}` : "pai"} · estoque {v.estoque_atual}
                            </span>
                          </li>
                        ))}
                      </ul>
                      <div className="mt-4 flex justify-end">
                        <button
                          type="button"
                          onClick={() => setKitModalAberto(false)}
                          className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700"
                        >
                          Fechar
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="font-semibold text-[var(--foreground)]">Criar kit</p>
                      <p className="mt-1.5 text-sm text-[var(--muted)]">
                        O kit vira um produto novo no catálogo (pai + variantes) cuja venda baixa automaticamente as
                        peças do produto base. <span className="font-medium text-[var(--foreground)]">Estoque do kit é
                        calculado dos componentes — nunca editado na mão.</span>
                      </p>

                      <div className="mt-4 grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setKitTipo("unica")}
                          className={cn(
                            "rounded-md border px-3 py-2 text-left text-sm transition-colors",
                            kitTipo === "unica"
                              ? "border-emerald-500 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300"
                              : "border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                          )}
                        >
                          <span className="block font-semibold">Cor única</span>
                          <span className="block text-xs text-[var(--muted)]">N unidades da mesma cor/tamanho</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setKitTipo("variada");
                            if (kitCombos.length === 0) addCombo();
                          }}
                          className={cn(
                            "rounded-md border px-3 py-2 text-left text-sm transition-colors",
                            kitTipo === "variada"
                              ? "border-emerald-500 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300"
                              : "border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                          )}
                        >
                          <span className="block font-semibold">Cores variadas</span>
                          <span className="block text-xs text-[var(--muted)]">Combina 2+ cores num mesmo kit</span>
                        </button>
                      </div>

                      <label className="mt-4 block text-xs font-semibold text-[var(--muted)]">Produto base</label>
                      <select
                        value={kitGrupoKey}
                        onChange={(e) => {
                          const key = e.target.value;
                          setKitGrupoKey(key);
                          const g = gruposElegiveis.find((x) => x.paiKey === key);
                          // Nome default é montado pelo useEffect central (pluralização
                          // + sufixo por modo); aqui só cuida do reset dos combos.
                          if (kitTipo === "variada") {
                            const tamanhosNovoGrupo = g
                              ? ordenarTamanhosKit(dedupeSemCase(g.filhos.map((f) => f.tamanho).filter((t): t is string => !!t)))
                              : [];
                            setKitTamanhosSelecionados(tamanhosNovoGrupo);
                            kitComboIdRef.current += 1;
                            setKitCombos([{ id: `combo-${kitComboIdRef.current}`, cores: [], quantidades: {}, nome: "", nomeEditado: false }]);
                          }
                        }}
                        className="mt-1 w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-2 text-sm text-[var(--foreground)]"
                      >
                        <option value="">Selecione…</option>
                        {gruposElegiveis.map((g) => {
                          const rep = g.pai ?? g.filhos[0];
                          return (
                            <option key={g.paiKey} value={g.paiKey}>
                              {rep?.nome_produto ?? g.paiKey} ({g.paiKey})
                            </option>
                          );
                        })}
                      </select>

                      {kitTipo === "unica" ? (
                        <>
                          <label className="mt-3 block text-xs font-semibold text-[var(--muted)]">Peças por kit</label>
                          <select
                            value={kitQtd}
                            onChange={(e) => {
                              // Nome recalculado pelo useEffect central ao mudar kitQtd.
                              setKitQtd(Number(e.target.value));
                            }}
                            className="mt-1 w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-2 text-sm text-[var(--foreground)]"
                          >
                            {[2, 3, 4, 5, 6].map((q) => (
                              <option key={q} value={q}>
                                {q} peças
                              </option>
                            ))}
                          </select>
                        </>
                      ) : null}

                      <label className="mt-3 block text-xs font-semibold text-[var(--muted)]">Nome do kit</label>
                      <input
                        value={kitNome}
                        onChange={(e) => {
                          setKitNome(e.target.value);
                          setKitNomeEditado(true);
                        }}
                        placeholder="Kit 2x Camisa…"
                        className="mt-1 w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-2 text-sm text-[var(--foreground)]"
                      />

                      {kitTipo === "unica" && grupoSel ? (
                        <div className="mt-4 rounded-xl border border-[var(--card-border)]/70 bg-[var(--muted)]/5 p-3">
                          <p className="text-xs font-semibold text-[var(--muted)]">
                            Prévia ({componentesUnica.length} variante{componentesUnica.length === 1 ? "" : "s"}
                            {custoUnit != null ? ` · custo do kit R$ ${(custoUnit * kitQtd).toFixed(2).replace(".", ",")}` : ""})
                          </p>
                          <ul className="mt-2 space-y-1 text-sm">
                            {componentesUnica.map((c) => (
                              <li key={c.sku} className="flex items-center justify-between gap-3">
                                <span className="text-[var(--foreground)]">
                                  {c.cor ?? "—"} · {c.tamanho ?? "—"}{" "}
                                  <span className="font-mono text-[12px] text-[var(--muted)]">({kitQtd}× {c.sku})</span>
                                </span>
                                <span className="text-[var(--muted)]">
                                  ~{Math.max(Math.floor(Number(c.estoque_atual ?? 0) / kitQtd), 0)} kits
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

                      {kitTipo === "variada" && grupoSel ? (
                        <div className="mt-4 space-y-3">
                          {coresDisponiveis.length < 2 ? (
                            <p className={cn("rounded-md px-3 py-2 text-sm", AMBER_PREMIUM_SHELL, AMBER_PREMIUM_TEXT_PRIMARY)}>
                              Esse produto tem menos de 2 cores cadastradas — cores variadas precisa de 2+.
                            </p>
                          ) : (
                            <>
                              <div>
                                <p className="text-xs font-semibold text-[var(--muted)]">Tamanhos do kit</p>
                                <div className="mt-1.5 flex flex-wrap gap-1.5">
                                  {tamanhosDisponiveis.map((t) => (
                                    <button
                                      key={t}
                                      type="button"
                                      onClick={() => toggleTamanhoSel(t)}
                                      className={cn(
                                        "rounded-full px-3 py-1.5 text-[11px] font-medium transition-colors",
                                        kitTamanhosSelecionados.includes(t)
                                          ? "bg-emerald-600 text-white"
                                          : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                                      )}
                                    >
                                      {t}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              {kitCombos.map((combo) => (
                                <div key={combo.id} className="rounded-xl border border-[var(--card-border)]/70 bg-[var(--muted)]/5 p-3">
                                  <div className="flex items-start justify-between gap-2">
                                    <p className="text-xs font-semibold text-[var(--muted)]">Combinação</p>
                                    {kitCombos.length > 1 ? (
                                      <button
                                        type="button"
                                        onClick={() => removeCombo(combo.id)}
                                        className="text-xs text-[var(--muted)] hover:text-[var(--foreground)]"
                                      >
                                        Remover
                                      </button>
                                    ) : null}
                                  </div>
                                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                                    {coresDisponiveis.map((cor) => (
                                      <button
                                        key={cor}
                                        type="button"
                                        onClick={() => toggleComboCor(combo.id, cor)}
                                        className={cn(
                                          "rounded-full px-3 py-1.5 text-[11px] font-medium transition-colors",
                                          combo.cores.includes(cor)
                                            ? "bg-emerald-600 text-white"
                                            : "border border-[var(--card-border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                                        )}
                                      >
                                        {cor}
                                      </button>
                                    ))}
                                  </div>
                                  {combo.cores.length > 0 ? (
                                    <div className="mt-2 space-y-1">
                                      {combo.cores.map((cor) => (
                                        <div key={cor} className="flex items-center justify-between gap-2 text-sm">
                                          <span className="text-[var(--foreground)]">{cor}</span>
                                          <label className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
                                            Qtd
                                            <input
                                              type="text"
                                              inputMode="numeric"
                                              value={combo.quantidades[cor] ?? "1"}
                                              onChange={(e) => setComboQtd(combo.id, cor, e.target.value)}
                                              className="w-12 rounded-md border border-[var(--card-border)] bg-[var(--card)] px-1.5 py-1 text-center text-[var(--foreground)]"
                                            />
                                          </label>
                                        </div>
                                      ))}
                                      <div>
                                        <label className="mt-1.5 block text-[11px] text-[var(--muted)]">Rótulo da cor (no anúncio)</label>
                                        <input
                                          value={combo.nome}
                                          onChange={(e) => setComboNome(combo.id, e.target.value)}
                                          className="mt-0.5 w-full rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2 py-1 text-sm text-[var(--foreground)]"
                                        />
                                      </div>
                                    </div>
                                  ) : (
                                    <p className="mt-2 text-xs text-[var(--muted)]">Selecione 2 ou mais cores pra formar o combo.</p>
                                  )}
                                </div>
                              ))}

                              <button
                                type="button"
                                onClick={addCombo}
                                className="rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10"
                              >
                                + Adicionar combinação
                              </button>

                              {previaVariada.length > 0 ? (
                                <div className="rounded-xl border border-[var(--card-border)]/70 bg-[var(--muted)]/5 p-3">
                                  <p className="text-xs font-semibold text-[var(--muted)]">Prévia</p>
                                  <ul className="mt-2 space-y-1 text-sm">
                                    {previaVariada.map((p, i) => (
                                      <li key={i} className="flex items-center justify-between gap-3">
                                        <span className="text-[var(--foreground)]">
                                          {p.combo.nome || p.combo.cores.join(" e ") || "—"} · {p.tamanho}{" "}
                                          <span className="font-mono text-[12px] text-[var(--muted)]">
                                            ({p.itens.map((i2) => `${i2.qtd}× ${i2.filho?.sku ?? "?"}`).join(" + ")})
                                          </span>
                                        </span>
                                        <span className="text-[var(--muted)]">
                                          {p.completo ? `~${p.estoqueKits} kits` : "sem SKU nesse tamanho"}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}
                            </>
                          )}
                        </div>
                      ) : null}

                      {kitErro ? (
                        <p className={cn("mt-3 rounded-md px-3 py-2 text-sm", DANGER_PREMIUM_SHELL, DANGER_PREMIUM_TEXT_PRIMARY)}>
                          {kitErro}
                        </p>
                      ) : null}

                      <div className="mt-4 flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={kitSalvando}
                          onClick={() => setKitModalAberto(false)}
                          className="rounded-md border border-[var(--card-border)] bg-[var(--card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--foreground)] hover:bg-[var(--muted)]/10 disabled:opacity-60"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          disabled={kitSalvando || !podeSalvar}
                          onClick={criarKit}
                          className="rounded-md bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {kitSalvando ? "Criando…" : "Criar kit"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </ModalOverlay>
            );
          })()
        : null}

      {!modoAdmin && <FornecedorNav active="produtos" wide />}
    </div>
  );
}
