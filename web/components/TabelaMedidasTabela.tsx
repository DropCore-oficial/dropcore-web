"use client";

import {
  chavesColunasTabelaMedidas,
  tamanhosOrdenadosTabelaMedidas,
  type TabelaMedidasPayload,
} from "@/lib/fornecedorTabelaMedidas";
import { getColunasTabelaMedidas, type TipoProduto } from "@/lib/tipoProduto";
import { CAMPOS_CORPORAIS, ROTULO_CAMPO_CORPORAL } from "@/lib/medidasCorporais";
import { ordenarTamanhosLista } from "@/lib/fornecedorVariantesUi";

type Props = {
  data: TabelaMedidasPayload;
  className?: string;
  tableClassName?: string;
};

/** Faixa "de–até" formatada de um campo corporal (ex.: "78–110"); "—" quando falta. */
function faixaCorporal(row: Record<string, number>, campo: string): string {
  const de = row[`${campo}_de`];
  const ate = row[`${campo}_ate`];
  if (Number.isFinite(de) && Number.isFinite(ate)) return `${de}–${ate}`;
  if (Number.isFinite(de)) return `${de}+`;
  if (Number.isFinite(ate)) return `até ${ate}`;
  return "—";
}

/** Tabela de medidas de consulta (seller/fornecedor): mostra o que EXISTE — só a da
 * peça, só a corporal (faixas de–até), ou as duas com título separando (decisão do
 * Sr Stark 2026-12-25). */
export function TabelaMedidasTabela({ data, className, tableClassName }: Props) {
  const tipo = (data.tipo_produto ?? "generico") as TipoProduto;
  const colunas = getColunasTabelaMedidas(tipo);
  const medidas = data.medidas ?? {};
  const colKeys = chavesColunasTabelaMedidas(tipo, medidas);
  const tamanhos = tamanhosOrdenadosTabelaMedidas(medidas);
  const temPeca = tamanhos.some((tam) => Object.keys(medidas[tam] ?? {}).length > 0);

  const corporais = data.medidas_corporais ?? null;
  const tamanhosCorporais = corporais ? ordenarTamanhosLista(Object.keys(corporais)) : [];
  const temCorporal = tamanhosCorporais.length > 0;

  // Equivalência de tamanho pro filtro do ML ("ÚNICO → P-XG") — coluna logo após
  // Tamanho, igual à guia do ML, quando algum tamanho tem equivalência cadastrada.
  const equivalencias = data.equivalencias ?? null;
  const temEquivalencia = Object.values(equivalencias ?? {}).some((v) => String(v ?? "").trim().length > 0);

  const wrapClass = className ?? "dropcore-scroll-x rounded-lg border border-card-border";
  const tblClass = tableClassName ?? "w-full min-w-[280px] border-collapse text-xs";

  return (
    <div className="space-y-2">
      {temPeca && (
        <div>
          {temCorporal && <p className="mb-1 text-[11px] font-medium text-muted">Medidas da peça</p>}
          <div className={wrapClass}>
            <table className={tblClass}>
              <thead>
                <tr className="border-b border-card-border bg-background">
                  <th className="px-3 py-2 text-left font-medium text-muted">Tamanho</th>
                  {temEquivalencia && <th className="px-3 py-2 text-left font-medium text-muted">Equivalência</th>}
                  {colKeys.map((col) => {
                    const label = colunas.find((c) => c.key === col)?.label ?? `${col.replace(/_/g, " ")} (cm)`;
                    return (
                      <th key={col} className="px-3 py-2 text-left font-medium text-muted">
                        {label}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {tamanhos.map((tam) => {
                  const row = medidas[tam] ?? {};
                  return (
                    <tr key={tam} className="border-b border-card-border">
                      <td className="px-3 py-2 font-medium text-foreground">{tam}</td>
                      {temEquivalencia && <td className="px-3 py-2 text-muted">{equivalencias?.[tam] ?? "—"}</td>}
                      {colKeys.map((col) => (
                        <td key={col} className="px-3 py-2 text-muted">
                          {Number.isFinite(row[col]) ? row[col] : "—"}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {temCorporal && (
        <div>
          {temPeca && <p className="mb-1 text-[11px] font-medium text-muted">Medidas corporais (de quem veste)</p>}
          <div className={wrapClass}>
            <table className={tblClass}>
              <thead>
                <tr className="border-b border-card-border bg-background">
                  <th className="px-3 py-2 text-left font-medium text-muted">Tamanho</th>
                  {temEquivalencia && <th className="px-3 py-2 text-left font-medium text-muted">Equivalência</th>}
                  {CAMPOS_CORPORAIS.map((campo) => (
                    <th key={campo} className="px-3 py-2 text-left font-medium text-muted">
                      {ROTULO_CAMPO_CORPORAL[campo]} (cm)
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tamanhosCorporais.map((tam) => {
                  const row = corporais?.[tam] ?? {};
                  return (
                    <tr key={`corp-${tam}`} className="border-b border-card-border">
                      <td className="px-3 py-2 font-medium text-foreground">{tam}</td>
                      {temEquivalencia && <td className="px-3 py-2 text-muted">{equivalencias?.[tam] ?? "—"}</td>}
                      {CAMPOS_CORPORAIS.map((campo) => (
                        <td key={campo} className="px-3 py-2 text-muted">
                          {faixaCorporal(row, campo)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {!temPeca && !temCorporal && (
        <p className="text-xs text-muted">Sem medidas cadastradas.</p>
      )}
    </div>
  );
}
