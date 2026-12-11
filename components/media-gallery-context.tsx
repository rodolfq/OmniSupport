'use client';

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { Attachment } from '@/lib/types';
import { AttachmentPreviewModal, MediaGalleryItem } from '@/components/attachment-gallery';

// Galeria compartilhada (2026-12-09, pedido do usuário: "no ticket interno,
// ao clicar numa foto, ir passando para o lado por todas as fotos do
// ticket", como já é no chat widget). A tela monta UMA lista com todas as
// mídias e envolve o conteúdo neste provedor; ChatAttachmentList e
// HtmlComImagensAmpliaveis, quando estão dentro dele, abrem a mídia aqui (com
// setas, teclado, deslizar e miniaturas) em vez do modal próprio de uma foto.
// Fora de um provedor, os dois continuam como sempre.

interface MediaGalleryContextValue {
  open: (attachment: Attachment) => void;
}

const MediaGalleryContext = createContext<MediaGalleryContextValue | null>(null);

export function useMediaGallery(): MediaGalleryContextValue | null {
  return useContext(MediaGalleryContext);
}

export function MediaGalleryProvider({ items, children }: { items: MediaGalleryItem[]; children: React.ReactNode }) {
  const [current, setCurrent] = useState<Attachment | null>(null);
  const open = useCallback((attachment: Attachment) => setCurrent(attachment), []);
  const value = useMemo(() => ({ open }), [open]);

  return (
    <MediaGalleryContext.Provider value={value}>
      {children}
      <AttachmentPreviewModal
        attachment={current}
        onClose={() => setCurrent(null)}
        gallery={items}
        onNavigate={setCurrent}
      />
    </MediaGalleryContext.Provider>
  );
}

function formatWhen(timestamp: string | number | Date | undefined): string {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Imagens coladas num HTML do editor, no formato que HtmlComImagensAmpliaveis
 * usa ao abrir (id = URL absoluta, igual a `img.src` no navegador) — é o que
 * faz a imagem clicada ser achada na galeria. Imagem dentro de link fica de
 * fora (lá o clique segue o link).
 */
export function inlineImagesFromHtml(html: string | undefined | null): Attachment[] {
  if (!html || typeof window === 'undefined' || !html.includes('<img')) return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const result: Attachment[] = [];
  doc.querySelectorAll('img').forEach(img => {
    if (img.closest('a')) return;
    const raw = img.getAttribute('src');
    if (!raw) return;
    let src = raw;
    try { src = new URL(raw, window.location.href).href; } catch { /* mantém como veio */ }
    const name = img.getAttribute('alt')?.trim() || 'Imagem da nota';
    result.push({ id: src, name, type: 'image/*', url: src, size: 0 });
  });
  return result;
}

export function galleryItem(attachment: Attachment, who?: string, timestamp?: string): MediaGalleryItem {
  const when = formatWhen(timestamp);
  const subtitle = [who, when].filter(Boolean).join(' · ');
  return { attachment, subtitle: subtitle || undefined };
}
