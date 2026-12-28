/**
 * Gera a IMAGEM da tabela de medidas que o TikTok Shop exige em categoria de vestuário
 * ("size chart image is empty" — erro real na 1ª publicação, 2026-12-27). O ML aceita a
 * guia como DADOS (chart via API); o TikTok só aceita imagem — então a gente desenha a
 * tabela em SVG a partir das medidas que o fornecedor JÁ cadastra no DropCore
 * (corporais de–até, com fallback pras medidas da peça) e converte pra PNG com sharp.
 *
 * Nenhum dado novo é pedido a ninguém: mesmo insumo da guia de medidas do ML.
 *
 * FONTE EMBUTIDA (2026-12-28): a serverless da Vercel não tem NENHUMA fonte de sistema
 * — a 1ª tabela gerada em produção saiu com quadradinhos (tofu) no lugar das letras,
 * conferido no anúncio real publicado. Solução: Noto Sans embarcada em `fonts/`
 * (subset latin, OFL, copiada do @vercel/og que o próprio Next traz) + fonts.conf
 * gerado em runtime apontando pra ela via FONTCONFIG_FILE ANTES do primeiro render
 * (fontconfig inicializa preguiçoso e só lê o env uma vez por processo). O bundle da
 * rota leva a pasta via outputFileTracingIncludes no next.config.ts.
 */
import sharp from "sharp";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseMedidasCorporaisRecord, CAMPOS_CORPORAIS, type CampoCorporal } from "@/lib/medidasCorporais";
import { parseEquivalenciasRecord } from "@/lib/equivalenciaTamanhoMl";
import { ordenarTamanhosLista } from "@/lib/fornecedorVariantesUi";

export type TabelaMedidasDados = {
  colunas: string[];
  linhas: Array<{ tamanho: string; valores: string[] }>;
  rodape: string | null;
};

const ROTULO_CORPORAL: Record<CampoCorporal, string> = {
  busto: "Busto",
  cintura: "Cintura",
  quadril: "Quadril",
  altura: "Altura",
};

/** Campos de medida DA PEÇA que podem aparecer em `medidas.linhas` (mesmos do ML). */
const CAMPOS_PECA = ["busto", "comprimento", "ombro", "manga", "cintura", "quadril"] as const;
const ROTULO_PECA: Record<(typeof CAMPOS_PECA)[number], string> = {
  busto: "Busto",
  comprimento: "Comprimento",
  ombro: "Ombro",
  manga: "Manga",
  cintura: "Cintura",
  quadril: "Quadril",
};

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * Extrai os dados da tabela a partir de `detalhes_produto_json.medidas` — exportada pura
 * pra teste. Preferência: bloco CORPORAL (faixas de quem veste, o mais útil pro
 * comprador); fallback: medidas da peça (`linhas`). null = sem medida nenhuma utilizável
 * (aí a publicação explica o que falta em vez de mandar tabela vazia).
 */
export function extrairTabelaMedidas(medidasJson: unknown): TabelaMedidasDados | null {
  const medidas = (medidasJson ?? null) as {
    linhas?: Array<Record<string, unknown>> | null;
    corporais?: unknown;
    equivalencias?: unknown;
  } | null;
  if (!medidas) return null;

  const equivalencias = parseEquivalenciasRecord(medidas.equivalencias) ?? {};

  // 1) Corporal (faixas de–até) — só campos com faixa completa em pelo menos um tamanho.
  const corporais = parseMedidasCorporaisRecord(medidas.corporais) ?? {};
  const tamanhosCorporais = Object.keys(corporais);
  if (tamanhosCorporais.length > 0) {
    const camposPresentes = CAMPOS_CORPORAIS.filter((campo) =>
      tamanhosCorporais.some((t) => num(corporais[t]?.[`${campo}_de`]) && num(corporais[t]?.[`${campo}_ate`]))
    );
    if (camposPresentes.length > 0) {
      const temEquivalencia = tamanhosCorporais.some((t) => equivalencias[t]?.trim());
      const colunas = [
        ...camposPresentes.map((c) => `${ROTULO_CORPORAL[c]} (cm)`),
        ...(temEquivalencia ? ["Veste"] : []),
      ];
      const linhas = ordenarTamanhosLista(tamanhosCorporais).map((t) => {
        const row = corporais[t] ?? {};
        const valores = camposPresentes.map((campo) => {
          const de = num(row[`${campo}_de`]);
          const ate = num(row[`${campo}_ate`]);
          return de && ate ? `${de} – ${ate}` : "—";
        });
        if (temEquivalencia) valores.push(equivalencias[t]?.trim() || "—");
        return { tamanho: t, valores };
      });
      return { colunas, linhas, rodape: "Medidas de quem veste (contorno do corpo, em centímetros)." };
    }
  }

  // 2) Medidas da peça (roupa deitada, valor único por campo).
  const linhasPeca = Array.isArray(medidas.linhas) ? medidas.linhas : [];
  const porTamanho = new Map<string, Record<string, number>>();
  for (const l of linhasPeca) {
    const tam = typeof l.tamanho === "string" ? l.tamanho.trim().toUpperCase() : "";
    if (!tam) continue;
    const row: Record<string, number> = {};
    for (const campo of CAMPOS_PECA) {
      const v = num(l[campo]);
      if (v) row[campo] = v;
    }
    if (Object.keys(row).length > 0) porTamanho.set(tam, row);
  }
  if (porTamanho.size === 0) return null;

  const camposPresentes = CAMPOS_PECA.filter((campo) => [...porTamanho.values()].some((r) => r[campo]));
  const colunas = camposPresentes.map((c) => `${ROTULO_PECA[c]} (cm)`);
  const linhas = ordenarTamanhosLista([...porTamanho.keys()]).map((t) => ({
    tamanho: t,
    valores: camposPresentes.map((campo) => {
      const v = porTamanho.get(t)?.[campo];
      return v ? String(v) : "—";
    }),
  }));
  return { colunas, linhas, rodape: "Medidas da peça (roupa deitada, em centímetros)." };
}

function esc(s: string): string {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** Desenha a tabela em SVG — exportada pura pra teste (fundo branco, texto escuro,
 * zebra leve; sem cor de marca de propósito: é material neutro pro anúncio). */
export function montarTabelaMedidasSvg(dados: TabelaMedidasDados): string {
  const COL_TAMANHO = 180;
  const COL = 220;
  const ROW = 64;
  const PAD = 40;
  const TITULO_H = 90;
  const HEADER_H = 64;
  const RODAPE_H = dados.rodape ? 56 : 0;

  const largura = Math.max(640, PAD * 2 + COL_TAMANHO + COL * dados.colunas.length);
  const altura = Math.max(480, PAD * 2 + TITULO_H + HEADER_H + ROW * dados.linhas.length + RODAPE_H);

  const xCol = (i: number) => PAD + COL_TAMANHO + COL * i;
  const yRow = (i: number) => PAD + TITULO_H + HEADER_H + ROW * i;

  const partes: string[] = [];
  partes.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${largura}" height="${altura}" viewBox="0 0 ${largura} ${altura}">`
  );
  partes.push(`<rect width="${largura}" height="${altura}" fill="#ffffff"/>`);
  partes.push(
    `<text x="${PAD}" y="${PAD + 48}" font-family="Noto Sans, Arial, Helvetica, sans-serif" font-size="40" font-weight="bold" fill="#111111">Tabela de Medidas</text>`
  );

  // Cabeçalho
  const headerY = PAD + TITULO_H;
  partes.push(
    `<rect x="${PAD}" y="${headerY}" width="${largura - PAD * 2}" height="${HEADER_H}" fill="#f0f0f0"/>`
  );
  partes.push(
    `<text x="${PAD + 16}" y="${headerY + 41}" font-family="Noto Sans, Arial, Helvetica, sans-serif" font-size="26" font-weight="bold" fill="#111111">Tamanho</text>`
  );
  dados.colunas.forEach((c, i) => {
    partes.push(
      `<text x="${xCol(i) + 16}" y="${headerY + 41}" font-family="Noto Sans, Arial, Helvetica, sans-serif" font-size="26" font-weight="bold" fill="#111111">${esc(c)}</text>`
    );
  });

  // Linhas (zebra)
  dados.linhas.forEach((linha, li) => {
    const y = yRow(li);
    if (li % 2 === 1) {
      partes.push(`<rect x="${PAD}" y="${y}" width="${largura - PAD * 2}" height="${ROW}" fill="#fafafa"/>`);
    }
    partes.push(
      `<text x="${PAD + 16}" y="${y + 41}" font-family="Noto Sans, Arial, Helvetica, sans-serif" font-size="26" font-weight="bold" fill="#111111">${esc(linha.tamanho)}</text>`
    );
    linha.valores.forEach((v, i) => {
      partes.push(
        `<text x="${xCol(i) + 16}" y="${y + 41}" font-family="Noto Sans, Arial, Helvetica, sans-serif" font-size="26" fill="#333333">${esc(v)}</text>`
      );
    });
  });

  // Bordas da grade
  const gradeTopo = headerY;
  const gradeFim = yRow(dados.linhas.length);
  partes.push(
    `<rect x="${PAD}" y="${gradeTopo}" width="${largura - PAD * 2}" height="${gradeFim - gradeTopo}" fill="none" stroke="#d4d4d4" stroke-width="2"/>`
  );
  for (let i = 0; i <= dados.linhas.length; i++) {
    const y = PAD + TITULO_H + HEADER_H + ROW * i;
    partes.push(`<line x1="${PAD}" y1="${y}" x2="${largura - PAD}" y2="${y}" stroke="#d4d4d4" stroke-width="1"/>`);
  }
  for (let i = 0; i < dados.colunas.length; i++) {
    partes.push(
      `<line x1="${xCol(i)}" y1="${gradeTopo}" x2="${xCol(i)}" y2="${gradeFim}" stroke="#d4d4d4" stroke-width="1"/>`
    );
  }

  if (dados.rodape) {
    partes.push(
      `<text x="${PAD}" y="${gradeFim + 40}" font-family="Noto Sans, Arial, Helvetica, sans-serif" font-size="22" fill="#666666">${esc(dados.rodape)}</text>`
    );
  }

  partes.push("</svg>");
  return partes.join("");
}

let fontconfigPronto = false;

/** Aponta o fontconfig pra Noto Sans embarcada — precisa rodar ANTES do 1º render de
 * texto do processo (depois disso o fontconfig já leu a config e não relê). Se a fonte
 * não estiver no bundle por algum motivo, segue sem travar (melhor tabela com fonte de
 * sistema — quando existir — do que publicação quebrada). */
function garantirFonteEmbutida(): void {
  if (fontconfigPronto) return;
  fontconfigPronto = true;
  try {
    const fontesDir = path.join(process.cwd(), "fonts");
    if (!existsSync(path.join(fontesDir, "NotoSans-Regular.ttf"))) {
      console.error("[tiktokShopTabelaMedidasImagem] fonts/NotoSans-Regular.ttf não encontrada no bundle");
      return;
    }
    const cacheDir = path.join(tmpdir(), "dropcore-fontconfig-cache");
    mkdirSync(cacheDir, { recursive: true });
    const confPath = path.join(tmpdir(), "dropcore-fonts.conf");
    writeFileSync(
      confPath,
      `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${fontesDir}</dir><cachedir>${cacheDir}</cachedir></fontconfig>`
    );
    process.env.FONTCONFIG_FILE = confPath;
    process.env.FONTCONFIG_PATH = tmpdir();
  } catch (e: unknown) {
    console.error("[tiktokShopTabelaMedidasImagem] preparar fontconfig:", e);
  }
}

/** SVG → PNG (sharp). */
export async function gerarTabelaMedidasPng(dados: TabelaMedidasDados): Promise<Buffer> {
  garantirFonteEmbutida();
  return sharp(Buffer.from(montarTabelaMedidasSvg(dados)), { density: 144 }).png().toBuffer();
}
