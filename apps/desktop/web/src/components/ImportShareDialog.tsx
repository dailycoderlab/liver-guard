import * as Dialog from '@radix-ui/react-dialog';
import { AlertTriangle, Download, Link2, Loader2, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { backend } from '@/api';
import type { SharePreview } from '@/api/types';
import { openScript, refreshScripts } from '@/store/actions';
import { useUi } from '@/store/ui';
import { Button, Field, Input } from './ui';

export function ImportShareDialog({
  open,
  onOpenChange,
  initialInput = '',
  triggerNonce = 0,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialInput?: string;
  triggerNonce?: number;
}) {
  const [input, setInput] = useState('');
  const [preview, setPreview] = useState<SharePreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const initial = initialInput.trim();
    setInput(initial);
    setPreview(null);
    setError(null);
    setImporting(false);
    if (!initial) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void backend
      .sharePreview(initial)
      .then((result) => {
        if (!cancelled) setPreview(result);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, initialInput, triggerNonce]);

  const handleLookup = async () => {
    const trimmed = input.trim();
    if (!trimmed) {
      setError('请输入分享码或分享链接');
      return;
    }
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const result = await backend.sharePreview(trimmed);
      setPreview(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleImport = async () => {
    if (!preview) return;
    setImporting(true);
    setError(null);
    try {
      const record = await backend.shareImport(preview.code);
      await refreshScripts();
      await openScript(record.id);
      useUi.getState().notify(`已导入脚本「${record.name}」`);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[12%] left-1/2 z-50 flex w-[480px] max-w-[92vw] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl outline-none"
        >
          <div className="flex h-11 items-center justify-between border-b border-line px-4">
            <Dialog.Title className="flex items-center gap-2 text-sm font-semibold">
              <Link2 size={15} />
              <span>通过分享码导入</span>
            </Dialog.Title>
            <Dialog.Close className="text-mute hover:text-ink">
              <X size={16} />
            </Dialog.Close>
          </div>

          <div className="flex flex-col gap-3 p-4">
            <Field label="分享码或分享链接" hint="支持 LG-XXXXXXXX、8 位短码或完整分享链接">
              <div className="flex gap-2">
                <Input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !loading) void handleLookup();
                  }}
                  placeholder="粘贴分享码或链接…"
                  autoFocus
                />
                <Button onClick={() => void handleLookup()} disabled={loading || !input.trim()}>
                  {loading ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
                  查询
                </Button>
              </div>
            </Field>

            {preview && (
              <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-canvas p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-ink">{preview.title}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-mute">LG-{preview.code}</div>
                  </div>
                  <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-[11px] text-mute">IR v{preview.irVersion}</span>
                </div>

                {preview.description && <p className="whitespace-pre-wrap text-xs leading-5 text-mute">{preview.description}</p>}

                {preview.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {preview.tags.map((tag) => (
                      <span key={tag} className="rounded-full bg-raised px-2 py-0.5 text-[11px] text-ink">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-1.5 rounded bg-panel/70 px-2.5 py-2 text-[11px] text-mute">
                  <div>节点数：{preview.nodeCount}</div>
                  <div>模板素材：{preview.assetCount} 张</div>
                  <div>录制系统：{preview.osHint || '未注明'}</div>
                  <div>分辨率：{preview.resolutionHint || '未注明'}</div>
                </div>

                {!preview.compatible && (
                  <div className="flex items-center gap-1.5 rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-xs text-danger">
                    <AlertTriangle size={14} />
                    <span>该脚本的 IR 版本不受当前客户端支持，请升级后再导入。</span>
                  </div>
                )}
              </div>
            )}

            {error && <p className="break-all text-xs text-danger">{error}</p>}

            <div className="mt-1 flex justify-end gap-2">
              <Button onClick={() => onOpenChange(false)} disabled={importing}>
                取消
              </Button>
              <Button variant="primary" onClick={() => void handleImport()} disabled={!preview || !preview.compatible || importing}>
                {importing ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                {importing ? '导入中…' : '确认导入'}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
