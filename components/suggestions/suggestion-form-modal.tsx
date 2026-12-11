'use client';

import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Lightbulb, Bug, Paperclip, Link2, Plus, Trash2, Loader2, FileText, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { uploadAttachment } from '@/lib/attachment-upload';
import { MAX_ATTACHMENT_TOTAL_BYTES, MAX_ATTACHMENT_TOTAL_LABEL } from '@/lib/attachment-limits';
import type { Attachment } from '@/lib/types';
import { SUGGESTION_IMPACTS, SUGGESTION_LIMITS, SUGGESTION_MODULES, type SuggestionType } from '@/lib/suggestions';
import { SuggestionModal, btnPrimary, btnSecondary, inputClass, labelClass } from './suggestion-modal';
import { SuggestionsApi, type SuggestionItem } from './suggestions-client';

// Envio de ideia ou relato de erro (2026-12-11). Anexo entra por botão,
// Ctrl+V (print) ou arrastando — sobe na hora pelo armazenamento do Desk
// (uploadAttachment → /api/files), nunca vai em base64 no corpo.

type Pending = { key: string; name: string; uploading: boolean; attachment?: Attachment; preview?: string };

export function SuggestionFormModal({ open, onClose, onCreated, initialType = 'ideia' }: {
  open: boolean;
  onClose: () => void;
  onCreated: (item: SuggestionItem) => void;
  initialType?: SuggestionType;
}) {
  const [type, setType] = useState<SuggestionType>(initialType);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [moduleName, setModuleName] = useState('');
  const [impact, setImpact] = useState('');
  const [links, setLinks] = useState<string[]>([]);
  const [files, setFiles] = useState<Pending[]>([]);
  const [anonymous, setAnonymous] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  // Prévias de imagem (blob:) — liberadas ao reabrir o formulário e ao desmontar.
  const previewsRef = useRef<string[]>([]);
  const releasePreviews = () => { previewsRef.current.forEach(u => URL.revokeObjectURL(u)); previewsRef.current = []; };
  useEffect(() => releasePreviews, []);

  useEffect(() => {
    if (!open) return;
    releasePreviews();
    setType(initialType); setTitle(''); setDescription(''); setModuleName(''); setImpact('');
    setLinks([]); setFiles([]); setAnonymous(false); setSaving(false); setDragging(false);
  }, [open, initialType]);

  const uploading = files.some(f => f.uploading);

  async function addFiles(list: File[]) {
    if (!list.length) return;
    const room = SUGGESTION_LIMITS.attachments - files.length;
    if (room <= 0) { toast.error(`Máximo de ${SUGGESTION_LIMITS.attachments} anexos por envio.`); return; }
    const accepted = list.slice(0, room);
    if (accepted.length < list.length) toast.warning(`Só ${SUGGESTION_LIMITS.attachments} anexos por envio — os demais ficaram de fora.`);
    const total = accepted.reduce((s, f) => s + f.size, 0) + files.reduce((s, f) => s + (f.attachment?.size || 0), 0);
    if (total > MAX_ATTACHMENT_TOTAL_BYTES) { toast.error(`Os anexos passam de ${MAX_ATTACHMENT_TOTAL_LABEL}.`); return; }
    const entries: Pending[] = accepted.map(f => ({
      key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      name: f.name || 'arquivo',
      uploading: true,
      preview: f.type.startsWith('image/') ? URL.createObjectURL(f) : undefined,
    }));
    entries.forEach(e => { if (e.preview) previewsRef.current.push(e.preview); });
    setFiles(prev => [...prev, ...entries]);
    await Promise.all(accepted.map(async (file, i) => {
      const key = entries[i].key;
      try {
        const name = file.name && file.name !== 'image.png' ? file.name : `imagem-colada-${Date.now()}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
        const att = await uploadAttachment(file, name);
        setFiles(prev => prev.map(p => p.key === key ? { ...p, uploading: false, attachment: att, name: att.name } : p));
      } catch (err: any) {
        toast.error(err?.message || `Não foi possível anexar ${file.name}.`);
        setFiles(prev => prev.filter(p => p.key !== key));
      }
    }));
  }

  function onPaste(e: React.ClipboardEvent) {
    const items = Array.from(e.clipboardData?.items || []);
    const pasted = items.filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean) as File[];
    if (!pasted.length) return;
    e.preventDefault();
    addFiles(pasted);
  }

  async function submit() {
    if (saving || uploading) return;
    const t = title.trim();
    const d = description.trim();
    if (t.length < 5) { toast.error('Escreva um título com pelo menos 5 caracteres.'); return; }
    if (d.length < 10) { toast.error('Descreva com um pouco mais de detalhe (mínimo de 10 caracteres).'); return; }
    const cleanLinks = links.map(l => l.trim()).filter(Boolean);
    const bad = cleanLinks.find(l => !/^https?:\/\/\S+$/i.test(l));
    if (bad) { toast.error('Os links precisam começar com http:// ou https://.'); return; }
    setSaving(true);
    try {
      const { item } = await SuggestionsApi.create({
        type, title: t, description: d, module: moduleName,
        impact: type === 'erro' ? impact : undefined,
        links: cleanLinks,
        attachments: files.map(f => f.attachment!).filter(Boolean),
        anonymous: type === 'ideia' && anonymous,
      });
      toast.success(type === 'ideia' ? `Ideia #${item.number} enviada. Obrigado!` : `Erro #${item.number} relatado. Obrigado!`);
      onCreated(item);
      onClose();
    } catch (err: any) {
      toast.error(err?.message || 'Não foi possível enviar.');
    } finally {
      setSaving(false);
    }
  }

  const typeBtn = (t: SuggestionType, Icon: any, label: string, hint: string) => (
    <button
      type="button"
      onClick={() => setType(t)}
      aria-pressed={type === t}
      className={cn(
        'flex flex-1 items-start gap-3 rounded-xl border p-3 text-left transition-colors',
        type === t ? 'border-[var(--border-accent-soft)] bg-[var(--tint-accent-strong)]' : 'border-[var(--border-default)] hover:bg-[var(--surface-pill)]'
      )}
    >
      <Icon size={20} className={type === t ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]'} />
      <span>
        <span className="block text-sm font-bold text-[var(--text-primary)]">{label}</span>
        <span className="block text-xs text-[var(--text-tertiary)]">{hint}</span>
      </span>
    </button>
  );

  return (
    <SuggestionModal
      open={open}
      onClose={() => { if (!saving) onClose(); }}
      title="Enviar sugestão"
      subtitle="Ideia de melhoria ou erro encontrado no sistema."
      size="lg"
      footer={
        <>
          <button type="button" className={btnSecondary} onClick={onClose} disabled={saving}>Cancelar</button>
          <button type="button" className={btnPrimary} onClick={submit} disabled={saving || uploading}>
            {(saving || uploading) && <Loader2 size={16} className="animate-spin" />}
            {uploading ? 'Enviando anexos...' : type === 'ideia' ? 'Enviar ideia' : 'Relatar erro'}
          </button>
        </>
      }
    >
      <div
        className={cn('space-y-4', dragging && 'rounded-xl outline-2 outline-dashed outline-[var(--accent)]')}
        onPaste={onPaste}
        onDragOver={e => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false); }}
        onDrop={e => { if (e.dataTransfer?.files?.length) { e.preventDefault(); setDragging(false); addFiles(Array.from(e.dataTransfer.files)); } }}
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          {typeBtn('ideia', Lightbulb, 'Ideia', 'Algo que deixaria o sistema melhor')}
          {typeBtn('erro', Bug, 'Erro', 'Algo que não funciona como deveria')}
        </div>
        {type === 'erro' && (
          <p className="rounded-xl bg-[var(--surface-info)] px-3 py-2 text-xs text-[var(--text-info)]">
            Relatos de erro ficam visíveis só para você e para quem faz a triagem.
          </p>
        )}

        <div>
          <label className={labelClass} htmlFor="sug-title">Título</label>
          <input id="sug-title" data-autofocus className={inputClass} maxLength={SUGGESTION_LIMITS.title} value={title} onChange={e => setTitle(e.target.value)}
            placeholder={type === 'ideia' ? 'Ex.: Filtrar chamados por produto no Kanban' : 'Ex.: Botão Salvar não responde no chamado'} />
          <div className="mt-1 text-right text-[11px] text-[var(--text-tertiary)]">{title.length}/{SUGGESTION_LIMITS.title}</div>
        </div>

        <div>
          <label className={labelClass} htmlFor="sug-desc">Descrição</label>
          <textarea id="sug-desc" className={cn(inputClass, 'min-h-[140px] resize-y')} maxLength={SUGGESTION_LIMITS.description} value={description} onChange={e => setDescription(e.target.value)}
            placeholder={type === 'ideia' ? 'O que você gostaria e por que ajudaria no dia a dia.' : 'O que você fez, o que esperava e o que aconteceu. Cole prints com Ctrl+V.'} />
          <div className="mt-1 text-right text-[11px] text-[var(--text-tertiary)]">{description.length}/{SUGGESTION_LIMITS.description}</div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelClass} htmlFor="sug-mod">Módulo</label>
            <select id="sug-mod" className={inputClass} value={moduleName} onChange={e => setModuleName(e.target.value)}>
              <option value="">Não sei / vários</option>
              {SUGGESTION_MODULES.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          {type === 'erro' && (
            <div>
              <label className={labelClass} htmlFor="sug-imp">Impacto</label>
              <select id="sug-imp" className={inputClass} value={impact} onChange={e => setImpact(e.target.value)}>
                <option value="">Não informar</option>
                {SUGGESTION_IMPACTS.map(i => <option key={i.id} value={i.id}>{i.label} — {i.hint}</option>)}
              </select>
            </div>
          )}
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className={labelClass}>Links</span>
            {links.length < SUGGESTION_LIMITS.links && (
              <button type="button" onClick={() => setLinks(l => [...l, ''])} className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent-text)] hover:underline">
                <Plus size={14} /> Adicionar link
              </button>
            )}
          </div>
          {links.length === 0 ? (
            <p className="text-xs text-[var(--text-tertiary)]">Opcional: chamado, vídeo, página de referência.</p>
          ) : (
            <div className="space-y-2">
              {links.map((l, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Link2 size={14} className="shrink-0 text-[var(--text-tertiary)]" />
                  <input className={inputClass} value={l} placeholder="https://" onChange={e => setLinks(prev => prev.map((x, j) => j === i ? e.target.value : x))} aria-label={`Link ${i + 1}`} />
                  <button type="button" aria-label={`Remover link ${i + 1}`} onClick={() => setLinks(prev => prev.filter((_, j) => j !== i))} className="rounded-lg p-1.5 text-[var(--text-tertiary)] hover:text-[var(--text-danger)]">
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className={labelClass}>Anexos ({files.length}/{SUGGESTION_LIMITS.attachments})</span>
            <button type="button" onClick={() => fileInput.current?.click()} disabled={files.length >= SUGGESTION_LIMITS.attachments}
              className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent-text)] hover:underline disabled:opacity-50">
              <Paperclip size={14} /> Anexar arquivo
            </button>
            <input ref={fileInput} type="file" multiple className="hidden" onChange={e => { addFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
          </div>
          <p className="mb-2 text-xs text-[var(--text-tertiary)]">Cole um print (Ctrl+V) ou arraste arquivos para esta janela.</p>
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {files.map(f => (
                <div key={f.key} className="relative flex h-20 w-28 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--surface-page)]">
                  {f.preview ? <img src={f.preview} alt={f.name} className="h-full w-full object-cover" /> : (
                    <div className="flex flex-col items-center gap-1 px-2 text-center">
                      <FileText size={18} className="text-[var(--text-tertiary)]" />
                      <span className="line-clamp-2 text-[10px] text-[var(--text-secondary)]">{f.name}</span>
                    </div>
                  )}
                  {f.uploading && <div className="absolute inset-0 flex items-center justify-center bg-black/40"><Loader2 size={18} className="animate-spin text-white" /></div>}
                  {!f.uploading && (
                    <button type="button" aria-label={`Remover ${f.name}`} onClick={() => setFiles(prev => prev.filter(p => p.key !== f.key))}
                      className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white hover:bg-black/80">
                      <X size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {type === 'ideia' && (
          <label className="flex items-start gap-2 text-sm text-[var(--text-secondary)]">
            <input type="checkbox" className="mt-0.5" checked={anonymous} onChange={e => setAnonymous(e.target.checked)} />
            <span>
              Enviar sem mostrar meu nome
              <span className="block text-xs text-[var(--text-tertiary)]">Os colegas não verão quem enviou. Quem faz a triagem continua vendo, para poder falar com você.</span>
            </span>
          </label>
        )}
      </div>
    </SuggestionModal>
  );
}
