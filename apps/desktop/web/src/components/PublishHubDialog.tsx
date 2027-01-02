import * as Dialog from '@radix-ui/react-dialog';
import { Globe, Loader2, LogIn, ShieldAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { backend } from '@/api';
import type { HubScriptSummary, ScriptRecord } from '@/api/types';
import { useAssetUrl } from '@/hooks/useAsset';
import { useAuth } from '@/store/auth';
import { useEditor } from '@/store/editor';
import { useUi } from '@/store/ui';
import { previewImage } from './ImagePreview';
import { Button, Field, Input, Select } from './ui';

function PrivacyThumb({ name, sha }: { name: string; sha: string }) {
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

export function PublishHubDialog({
  scriptId,
  scriptName,
  onClose,
  onPublished,
}: {
  scriptId: string | null;
  scriptName: string;
  onClose: () => void;
  onPublished?: (summary: HubScriptSummary) => void;
}) {
  const open = scriptId !== null;
  const isCurrentDirty = useEditor((s) => s.scriptId === scriptId && s.dirty);
  const user = useAuth((s) => s.user);
  const loggingIn = useAuth((s) => s.loggingIn);
  const authError = useAuth((s) => s.error);

  const [record, setRecord] = useState<ScriptRecord | null>(null);
  const [myPublished, setMyPublished] = useState<HubScriptSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [targetHubId, setTargetHubId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [changelog, setChangelog] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const modeInitializedRef = useRef(false);

  useEffect(() => {
    if (!scriptId) return;
    modeInitializedRef.current = false;
    setRecord(null);
    setLoading(true);
    setTargetHubId('');
    setTitle(scriptName);
    setDescription('');
    setTagsText('');
    setChangelog('');
    setError(null);

    let cancelled = false;
    void backend
      .getScript(scriptId)
      .then((loaded) => {
        if (cancelled) return;
        setRecord(loaded);
        setTitle(loaded.name);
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
  }, [scriptId, scriptName]);

  useEffect(() => {
    if (!open || !user) {
      setMyPublished([]);
      return;
    }
    let cancelled = false;
    void backend
      .hubListMine()
      .then((items) => {
        if (!cancelled) setMyPublished(items);
      })
      .catch(() => {
        if (!cancelled) setMyPublished([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, user]);

  useEffect(() => {
    if (!open || !record || myPublished.length === 0 || modeInitializedRef.current) return;
    const preferred =
      (record.origin?.source === 'hub' ? myPublished.find((i) => i.id === record.origin?.hubId) : undefined) ??
      myPublished.find((i) => i.title.trim() === record.name.trim()) ??
      myPublished[0];
    if (!preferred) return;
    modeInitializedRef.current = true;
    setTargetHubId(preferred.id);
    setTitle(preferred.title);
    setDescription(preferred.description);
    setTagsText(preferred.tags.join(' '));
  }, [open, record, myPublished]);

  const handleSelectTarget = (nextId: string) => {
    modeInitializedRef.current = true;
    setTargetHubId(nextId);
    const existing = myPublished.find((i) => i.id === nextId);
    if (existing) {
      setTitle(existing.title);
      setDescription(existing.description);
      setTagsText(existing.tags.join(' '));
    } else {
      setTitle(record?.name ?? scriptName);
      setDescription('');
      setTagsText('');
      setChangelog('');
    }
  };

  const thumbs = useMemo(() => {
    if (!record) return [];
    const list: { name: string; sha: string }[] = [];
    for (const [name, target] of Object.entries(record.ir.targets)) {
      if (target.type === 'template' && target.asset) {
        list.push({ name, sha: target.asset });
      }
    }
    return list;
  }, [record]);

  const handleSubmit = async () => {
    if (!scriptId) return;
    if (!title.trim()) {
      setError('请填写脚本标题');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const tags = tagsText
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 10);
      const summary = await backend.hubPublish({
        scriptId,
        hubId: targetHubId || null,
        title: title.trim(),
        description: description.trim(),
        tags,
        changelog: changelog.trim(),
      });
      useUi.getState().notify(
        targetHubId ? `已发布「${summary.title}」v${summary.version}` : `已发布「${summary.title}」到脚本广场`,
      );
      onPublished?.(summary);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const modeOptions = [
    ...myPublished.map((item) => ({
      value: item.id,
      label: `更新已有脚本：${item.title}（v${item.version} → v${item.version + 1}）`,
    })),
    { value: '', label: '作为新脚本发布到广场（v1）' },
  ];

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
              <Globe size={15} className="text-accent" />
              <span>发布到脚本广场</span>
            </Dialog.Title>
            <Dialog.Close className="text-mute hover:text-ink">
              <X size={16} />
            </Dialog.Close>
          </div>

          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
            {!user ? (
              <div className="flex flex-col items-start gap-2.5 rounded-lg border border-line bg-canvas/70 p-4">
                <div className="text-sm font-medium text-ink">请先登录账号</div>
                <p className="text-xs leading-5 text-mute">
                  浏览和导入脚本广场无需登录；发布脚本或更新版本号需要登录账号，以便归属作者并防止他人覆盖你的脚本。
                </p>
                <Button
                  variant="primary"
                  onClick={() => {
                    if (loggingIn) useAuth.getState().cancelLogin();
                    else void useAuth.getState().startLogin();
                  }}
                >
                  {loggingIn ? <Loader2 size={14} className="animate-spin" /> : <LogIn size={14} />}
                  {loggingIn ? '等待浏览器登录中（点击取消）' : '打开浏览器登录'}
                </Button>
                {authError && <div className="text-xs text-danger">{authError}</div>}
              </div>
            ) : loading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-mute">
                <Loader2 size={15} className="animate-spin" />
                <span>正在读取脚本与模板素材…</span>
              </div>
            ) : (
              <>
                {isCurrentDirty && (
                  <div className="rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
                    当前编辑器中有未保存的修改。发布将使用磁盘上已保存的版本，建议先按 ⌘S / Ctrl+S 保存。
                  </div>
                )}

                {myPublished.length > 0 && (
                  <Field label="发布方式">
                    <Select value={targetHubId} onChange={(e) => handleSelectTarget(e.target.value)}>
                      {modeOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}

                <Field label="脚本标题">
                  <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="如：契灵自动刷本" maxLength={120} />
                </Field>

                <Field label="简介与使用说明" hint="告诉其他用户适用场景、前置条件或注意事项">
                  <textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={3}
                    maxLength={1000}
                    placeholder="简要说明脚本功能和运行前的界面要求…"
                    className="w-full rounded-md border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  />
                </Field>

                <Field label="标签" hint="空格或逗号分隔，最多 10 个">
                  <Input value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="如：契灵 挂机 刷本" />
                </Field>

                {targetHubId && (
                  <Field label="本次更新说明（可选）" hint="其他订阅此脚本的用户在收到更新提示时会看到">
                    <Input
                      value={changelog}
                      onChange={(e) => setChangelog(e.target.value)}
                      placeholder="如：优化结算界面等待时间，修复重试分支"
                      maxLength={1000}
                    />
                  </Field>
                )}

                <div className="flex flex-col gap-2 rounded-lg border border-warn/35 bg-warn/5 p-3">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-warn">
                    <ShieldAlert size={14} />
                    <span>隐私检查：以下 {thumbs.length} 张模板图片将公开展示在广场详情页</span>
                  </div>
                  <p className="text-[11px] leading-4 text-mute">
                    请确认截图不包含账号 UID、昵称或其他敏感信息。本机 Webhook 与系统设置绝不会随脚本上传。
                  </p>
                  {thumbs.length > 0 ? (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {thumbs.map((t) => (
                        <PrivacyThumb key={`${t.name}-${t.sha}`} name={t.name} sha={t.sha} />
                      ))}
                    </div>
                  ) : (
                    <div className="text-[11px] text-mute">当前脚本未引用模板图片。</div>
                  )}
                </div>

                {error && <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">{error}</div>}
              </>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line px-4 py-3">
            <Button onClick={onClose}>取消</Button>
            {user && (
              <Button variant="primary" disabled={loading || submitting || !title.trim()} onClick={() => void handleSubmit()}>
                {submitting && <Loader2 size={13} className="animate-spin" />}
                {targetHubId ? '发布新版本' : '确认发布到广场'}
              </Button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
