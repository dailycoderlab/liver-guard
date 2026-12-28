import * as Dialog from '@radix-ui/react-dialog';
import { Check, Copy, Loader2, LogIn, Share2, ShieldAlert, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { backend } from '@/api';
import type { ScriptRecord, ShareReceipt } from '@/api/types';
import { useAssetUrl } from '@/hooks/useAsset';
import { useAuth } from '@/store/auth';
import { useEditor } from '@/store/editor';
import { useUi } from '@/store/ui';
import { previewImage } from './ImagePreview';
import { Button, Field, Input, Select } from './ui';

function AssetThumb({ name, sha }: { name: string; sha: string }) {
  const url = useAssetUrl(sha);
  return (
    <button
      type="button"
      onClick={() => url && previewImage(url, name)}
      className="flex flex-col items-center gap-1 rounded-md border border-line bg-canvas p-1.5 text-left transition-colors hover:border-accent"
      title={`${name}（点击查看大图检查隐私）`}
    >
      <div className="flex h-12 w-20 items-center justify-center overflow-hidden rounded bg-panel">
        {url ? (
          <img src={url} alt={name} className="max-h-full max-w-full object-contain" draggable={false} />
        ) : (
          <span className="text-[10px] text-mute">加载中</span>
        )}
      </div>
      <span className="w-20 truncate text-center text-[10px] text-mute">{name}</span>
    </button>
  );
}

const EXPIRE_OPTIONS: { value: string; label: string }[] = [
  { value: '7', label: '7 天' },
  { value: '30', label: '30 天（推荐）' },
  { value: '90', label: '90 天' },
  { value: '0', label: '长期有效' },
];

export function ShareDialog({
  scriptId,
  scriptName,
  onClose,
}: {
  scriptId: string | null;
  scriptName: string;
  onClose: () => void;
}) {
  const open = scriptId !== null;
  const isCurrentDirty = useEditor((s) => s.scriptId === scriptId && s.dirty);
  const user = useAuth((s) => s.user);
  const loggingIn = useAuth((s) => s.loggingIn);
  const authError = useAuth((s) => s.error);

  const [record, setRecord] = useState<ScriptRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [resolutionHint, setResolutionHint] = useState('');
  const [expireDays, setExpireDays] = useState('30');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ShareReceipt | null>(null);
  const [copied, setCopied] = useState<'code' | 'url' | null>(null);

  useEffect(() => {
    if (!scriptId) return;
    setRecord(null);
    setLoading(true);
    setTitle(scriptName);
    setDescription('');
    setTagsText('');
    setResolutionHint('');
    setExpireDays('30');
    setError(null);
    setResult(null);
    setCopied(null);

    let cancelled = false;
    void backend
      .getScript(scriptId)
      .then((loaded) => {
        if (cancelled) return;
        setRecord(loaded);
        setTitle(loaded.name);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scriptId, scriptName]);

  const templateAssets = useMemo(() => {
    if (!record) return [];
    const items: { name: string; sha: string }[] = [];
    const seen = new Set<string>();
    for (const [name, target] of Object.entries(record.ir.targets)) {
      if (target.type === 'template' && target.asset && !seen.has(target.asset)) {
        seen.add(target.asset);
        items.push({ name, sha: target.asset });
      }
    }
    return items;
  }, [record]);

  const copyText = async (text: string, kind: 'code' | 'url') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      useUi.getState().notify(kind === 'code' ? '分享码已复制' : '分享链接已复制');
      setTimeout(() => setCopied((cur) => (cur === kind ? null : cur)), 1800);
    } catch {
      useUi.getState().notify('复制失败，请手动选中复制');
    }
  };

  const handleSubmit = async () => {
    if (!scriptId) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('请填写分享标题');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const tags = tagsText
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 10);
      const days = Number(expireDays);
      const created = await backend.shareCreate({
        scriptId,
        title: trimmedTitle,
        description: description.trim(),
        tags,
        resolutionHint: resolutionHint.trim(),
        expireDays: days > 0 ? days : null,
      });
      setResult(created);
      useUi.getState().notify(`脚本已分享，分享码 LG-${created.code}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('登录')) {
        useAuth.getState().clearLocal();
      }
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[8%] left-1/2 z-50 flex max-h-[84vh] w-[540px] max-w-[92vw] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl outline-none"
        >
          <div className="flex h-11 shrink-0 items-center justify-between border-b border-line px-4">
            <Dialog.Title className="flex items-center gap-2 text-sm font-semibold">
              <Share2 size={15} />
              <span>在线分享脚本</span>
            </Dialog.Title>
            <Dialog.Close className="text-mute hover:text-ink">
              <X size={16} />
            </Dialog.Close>
          </div>

          {!user ? (
            <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-full bg-accent/15 text-accent">
                <LogIn size={20} />
              </div>
              <div className="text-sm font-medium text-ink">分享脚本需要先登录账号</div>
              <p className="max-w-sm text-xs leading-5 text-mute">
                使用本地脚本或通过分享码导入他人脚本无需登录；发布与管理自己分享的脚本需要先通过 Casdoor 完成登录。
              </p>
              {authError && <p className="break-all text-xs text-danger">{authError}</p>}
              <div className="mt-2 flex gap-2">
                <Button
                  onClick={() => {
                    if (loggingIn) useAuth.getState().cancelLogin();
                    onClose();
                  }}
                >
                  取消
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    if (loggingIn) useAuth.getState().cancelLogin();
                    else void useAuth.getState().startLogin();
                  }}
                >
                  {loggingIn ? <Loader2 size={13} className="animate-spin" /> : <LogIn size={13} />}
                  {loggingIn ? '等待浏览器登录（点击取消）' : '去浏览器登录'}
                </Button>
              </div>
            </div>
          ) : result ? (
            <div className="flex flex-col gap-4 p-4">
              <p className="text-xs leading-5 text-ok">分享成功！对方在 LiverGuard 中输入分享码或打开链接即可导入。</p>

              <div className="flex flex-col gap-2 rounded-lg border border-line bg-canvas p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[11px] text-mute">分享码</div>
                    <div className="font-mono text-base font-semibold tracking-wider text-ink">LG-{result.code}</div>
                  </div>
                  <Button variant="primary" onClick={() => void copyText(`LG-${result.code}`, 'code')}>
                    {copied === 'code' ? <Check size={13} /> : <Copy size={13} />}
                    {copied === 'code' ? '已复制' : '复制分享码'}
                  </Button>
                </div>

                <div className="border-t border-line/70 pt-2">
                  <div className="text-[11px] text-mute">短链地址</div>
                  <div className="mt-1 flex items-center gap-2">
                    <Input readOnly value={result.shareUrl} className="font-mono text-[11px]" />
                    <Button onClick={() => void copyText(result.shareUrl, 'url')}>
                      {copied === 'url' ? <Check size={13} /> : <Copy size={13} />}
                      复制
                    </Button>
                  </div>
                </div>
              </div>

              <p className="text-[11px] leading-4 text-mute">
                后续可随时在顶栏头像或「设置 → 在线服务 → 我的分享」中查看导入次数并撤回此分享。
              </p>

              <div className="flex justify-end">
                <Button variant="primary" onClick={onClose}>
                  完成
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
              {isCurrentDirty && (
                <div className="mb-3 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-[11px] text-warn">
                  当前脚本有未保存的修改，在线分享将上传最近一次已保存的版本。
                </div>
              )}

              <div className="flex flex-col gap-3">
                <Field label="分享标题">
                  <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="给分享的脚本起个名字" />
                </Field>

                <Field label="使用说明（可选）">
                  <textarea
                    rows={3}
                    maxLength={1000}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="例如：窗口模式运行、需停留在主界面开始…"
                    className="w-full rounded-md border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink outline-none placeholder:text-mute focus:border-accent"
                  />
                </Field>

                <div className="grid grid-cols-2 gap-3">
                  <Field label="标签（可选，逗号或空格分隔）">
                    <Input value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="日常, 签到" />
                  </Field>
                  <Field label="有效期">
                    <Select value={expireDays} onChange={(e) => setExpireDays(e.target.value)}>
                      {EXPIRE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>

                <Field label="录制分辨率提示（可选）" hint="帮助他人判断跨机器是否需要重录模板，例如 1920x1080@2x">
                  <Input value={resolutionHint} maxLength={64} onChange={(e) => setResolutionHint(e.target.value)} placeholder="1920x1080@2x" />
                </Field>

                <div className="flex flex-col gap-2 rounded-lg border border-warn/35 bg-warn/5 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-warn">
                    <ShieldAlert size={14} />
                    <span>隐私检查：以下 {templateAssets.length} 张模板图片将随分享上传</span>
                  </div>
                  <p className="text-[11px] leading-4 text-mute">
                    请确认截图不包含个人 UID、昵称、聊天内容等敏感信息（点击缩略图可放大）。应用设置与 Webhook 密钥绝不会随脚本上传。
                  </p>
                  {loading ? (
                    <div className="flex items-center gap-1.5 pt-1 text-xs text-mute">
                      <Loader2 size={13} className="animate-spin" /> 读取模板素材…
                    </div>
                  ) : templateAssets.length === 0 ? (
                    <div className="text-[11px] text-mute">当前脚本未引用模板图片。</div>
                  ) : (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {templateAssets.map((item) => (
                        <AssetThumb key={item.sha} name={item.name} sha={item.sha} />
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {error && <p className="mt-3 break-all text-xs text-danger">{error}</p>}

              <div className="mt-4 flex justify-end gap-2">
                <Button onClick={onClose} disabled={submitting}>
                  取消
                </Button>
                <Button variant="primary" onClick={() => void handleSubmit()} disabled={loading || submitting || !record}>
                  {submitting ? <Loader2 size={13} className="animate-spin" /> : <Share2 size={13} />}
                  {submitting ? '上传中…' : '确认并生成分享码'}
                </Button>
              </div>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
