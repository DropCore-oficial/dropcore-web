import { describe, expect, it } from "vitest";
import { buildSingleSheetXlsx } from "./xlsxWriteLite";
import { readFirstSheetMatrixFromBytes } from "./xlsxLite";

describe("xlsxWriteLite", () => {
  it("gera um .xlsx que o leitor do projeto lê de volta igualzinho", () => {
    const bytes = buildSingleSheetXlsx([
      ["SKU", "Quantidade"],
      ["ABC001001", 3],
      ["DJU002001", 12],
    ]);

    const matrix = readFirstSheetMatrixFromBytes(bytes);

    expect(matrix).toEqual([
      ["SKU", "Quantidade"],
      ["ABC001001", 3],
      ["DJU002001", 12],
    ]);
  });

  it("escapa caracteres especiais em texto sem quebrar o XML", () => {
    const bytes = buildSingleSheetXlsx([["SKU & Cia <teste>", 1]]);
    const matrix = readFirstSheetMatrixFromBytes(bytes);
    expect(matrix).toEqual([["SKU & Cia <teste>", 1]]);
  });
});
