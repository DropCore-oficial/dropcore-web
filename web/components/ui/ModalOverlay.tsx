"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { MODAL_OVERLAY_CLASS, MODAL_PANEL_CLASS } from "@/lib/modalOverlay";
import { cn } from "@/lib/utils";

export type ModalOverlayProps = {
  children: React.ReactNode;
  /** Clique no backdrop (fora do painel). */
  onBackdropClick?: () => void;
  className?: string;
  panelClassName?: string;
  /** z-index do backdrop (padrão 50). */
  zIndexClass?: string;
};

/**
 * Modal centralizado na viewport. Preferir este componente ou MODAL_OVERLAY_CLASS + MODAL_PANEL_CLASS.
 *
 * Renderiza via PORTAL no <body> (2026-12-26): `position: fixed` deixa de valer quando um
 * ancestral tem `filter`/`transform` (o containing block vira o ancestral) — caso real no
 * card desbotado de produto sem estoque (grayscale/opacity): o modal "Publicar no ML"
 * abria preso/translúcido DENTRO do card e o backdrop virava um cinzão só no retângulo
 * dele ("parece bug" — Sr Stark). No portal, o modal nunca herda efeito de card nenhum.
 */
export function ModalOverlay({
  children,
  onBackdropClick,
  className,
  panelClassName,
  zIndexClass,
}: ModalOverlayProps) {
  // Portal só existe no client; o guard evita mismatch de hidratação no 1º render SSR.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  return createPortal(
    <div
      className={cn(MODAL_OVERLAY_CLASS, zIndexClass, className)}
      role="presentation"
      onClick={onBackdropClick}
    >
      <div
        className={cn(MODAL_PANEL_CLASS, panelClassName)}
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}
