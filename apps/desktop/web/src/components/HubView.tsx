import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Globe,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  User,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { backend, type HubScriptDetail, type HubScriptSummary } from '@/api';
import { cn } from '@/lib/cn';
import { openScript, refreshScripts } from '@/store/actions';
import { useAuth } from '@/store/auth';
import { useHub } from '@/store/hub';
import { useUi } from '@/store/ui';
import { confirmDialog } from './Dialogs';
import { previewImage } from './ImagePreview';
import { ReadOnlyCanvas } from './ReadOnlyCanvas';
import { Button, Empty, Input } from './ui';

function formatDate(iso: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

export function HubView() {
  const user = useAuth((s) => s.user);
  const setUi = useUi((s) => s.set);
  const notify = useUi((s) => s.notify);
  const checkingSync = useHub((s) => s.checking);

  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [activeTag, setActiveTag] = useState('');
  const [sort, setSort] = useState<'updated' | 'popular'>('updated');
  const [mineOnly, setMineOnly] = useState(false);

  const [items, setItems] = useState<HubScriptSummary[]>([]);
  const [hotTags, setHotTags] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<HubScriptDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [autoUpdateOnImport, setAutoUpdateOnImport] = useState(true);
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (mineOnly) {
        const mine = await backend.hubListMine();
        setItems(mine);
        setTotal(mine.length);
      } else {
        const res = await backend.hubList({
          q: activeQuery || undefined,
          tag: activeTag || undefined,
          sort,
          page: 1,
          pageSize: 50,
        });
        setItems(res.items);
        setTotal(res.total);
        setHotTags(res.tags);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [activeQuery, activeTag, sort, mineOnly]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    setAutoUpdateOnImport(true);
    void backend
      .hubDetail(selectedId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((e) => {
        if (!cancelled) {
          setDetail(null);
          setDetailError(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const targetThumbs = useMemo(() => {
    if (!detail) return [];
    const bySha = new Map(detail.assets.map((a) => [a.sha256, a]));
    const list: { name: string; sha: string; url: string; width: number; height: number }[] = [];
    for (const [name, target] of Object.entries(detail.ir.targets)) {
      if (target.type === 'template' && target.asset) {
        const asset = bySha.get(target.asset);
        if (asset) {
          list.push({ name, sha: asset.sha256, url: asset.url, width: asset.width, height: asset.height });
        }
      }
    }
    return list;
  }, [detail]);

  const handleImport = async () => {
    if (!detail) return;
    setImporting(true);
    try {
      const record = await backend.hubImport(detail.id, autoUpdateOnImport);
      await refreshScripts();
      await openScript(record.id);
      setUi({ mainView: 'editor', leftTab: 'scripts' });
      notify(`已导入广场脚本「${record.name}」`);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setImporting(false);
    }
  };

  const handleDelete = async () => {
    if (!detail) return;
    const ok = await confirmDialog({
      title: '从广场下架脚本',
      message: `确定下架「${detail.title}」吗？下架后其他用户将无法在广场看到该脚本，但已导入到本地的副本不受影响。`,
      confirmText: '确认下架',
      danger: true,
    });
    if (ok !== true) return;
    setDeleting(true);
    try {
      await backend.hubDelete(detail.id);
      notify(`已下架「${detail.title}」`);
      setSelectedId(null);
      await loadList();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setDeleting(false);
    }
  };

  if (selectedId) {
    const isOwner = !!(user && detail && user.id === detail.authorId);
    return (
      <div className="flex h-full min-h-0 flex-1 flex-col bg-canvas">
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line bg-panel px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <Button variant="ghost" onClick={() => setSelectedId(null)}>
              <ArrowLeft size={14} /> 返回广场
            </Button>
            {detail && (
              <>
                <div className="h-4 w-px bg-line" />
                <h2 className="truncate text-sm font-semibold text-ink">{detail.title}</h2>
                <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent">
                  v{detail.version}
                </span>
              </>
            )}
          </div>
          {detail && (
            <div className="flex shrink-0 items-center gap-3">
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-mute select-none hover:text-ink">
                <input
                  type="checkbox"
                  checked={autoUpdateOnImport}
                  onChange={(e) => setAutoUpdateOnImport(e.target.checked)}
                  className="accent-accent"
                />
                <span>跟随广场自动更新</span>
              </label>
              {isOwner && (
                <Button variant="danger" disabled={deleting} onClick={() => void handleDelete()}>
                  {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                  下架
                </Button>
              )}
              <Button variant="primary" disabled={importing || !detail.compatible} onClick={() => void handleImport()}>
                {importing ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
                一键导入
              </Button>
            </div>
          )}
        </div>

        {detailLoading ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-mute">
            <Loader2 size={16} className="animate-spin" />
            <span>正在加载脚本详情与流程图…</span>
          </div>
        ) : detailError || !detail ? (
          <Empty>
            <div className="flex flex-col items-center gap-2">
              <div className="text-danger">{detailError || '无法加载脚本详情'}</div>
              <Button onClick={() => setSelectedId(null)}>返回列表</Button>
            </div>
          </Empty>
        ) : (
          <div className="flex min-h-0 flex-1">
            <div className="relative min-w-0 flex-1 border-r border-line">
              <div className="pointer-events-none absolute top-3 left-3 z-10 rounded-md border border-line bg-panel/90 px-2.5 py-1 text-[11px] text-mute backdrop-blur">
                只读流程图预览（{detail.nodeCount} 个节点 · {detail.targetCount} 个目标）
              </div>
              <ReadOnlyCanvas ir={detail.ir} viewKey={`${detail.id}-v${detail.version}`} />
            </div>

            <aside className="flex w-[340px] shrink-0 flex-col gap-4 overflow-y-auto bg-panel p-4">
              {!detail.compatible && (
                <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
                  该脚本 IR 版本为 v{detail.irVersion}，与当前客户端不兼容。
                </div>
              )}

              <div className="flex items-center gap-2.5">
                {detail.authorAvatar ? (
                  <img src={detail.authorAvatar} alt={detail.authorName} className="h-8 w-8 rounded-full object-cover" />
                ) : (
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-raised text-xs text-mute">
                    <User size={14} />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium text-ink">{detail.authorName || '匿名作者'}</div>
                  <div className="text-[11px] text-mute">
                    更新于 {formatDate(detail.updatedAt)} · 导入 {detail.downloadCount} 次
                  </div>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="text-[11px] font-medium text-mute">脚本简介</div>
                <p className="text-xs leading-5 whitespace-pre-wrap text-ink">
                  {detail.description || <span className="text-mute">作者暂无简介</span>}
                </p>
              </div>

              {detail.changelog && (
                <div className="flex flex-col gap-1 rounded-lg border border-line bg-canvas/60 p-2.5">
                  <div className="text-[11px] font-medium text-mute">v{detail.version} 更新说明</div>
                  <p className="text-xs leading-5 whitespace-pre-wrap text-ink">{detail.changelog}</p>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2 rounded-lg border border-line bg-canvas/60 p-2.5 text-[11px] text-mute">
                <div>节点数：{detail.nodeCount}</div>
                <div>目标数：{detail.targetCount}</div>
                <div>IR 版本：v{detail.irVersion}</div>
                <div className="truncate" title={detail.resolutionHint || '未注明'}>
                  参考分辨率：{detail.resolutionHint || '未注明'}
                </div>
              </div>

              {detail.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {detail.tags.map((tag) => (
                    <span key={tag} className="rounded-full bg-raised px-2 py-0.5 text-[11px] text-ink">
                      #{tag}
                    </span>
                  ))}
                </div>
              )}

              <div className="flex flex-col gap-2 border-t border-line pt-3">
                <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
                  <ImageIcon size={13} className="text-mute" />
                  <span>模板目标缩略图（{targetThumbs.length}）</span>
                </div>
                {targetThumbs.length === 0 ? (
                  <div className="text-[11px] text-mute">该脚本未包含模板图片目标。</div>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    {targetThumbs.map((t) => (
                      <button
                        key={`${t.name}-${t.sha}`}
                        type="button"
                        onClick={() => previewImage(t.url, `${t.name} (${t.width}×${t.height})`)}
                        className="flex flex-col items-center gap-1 rounded-lg border border-line bg-canvas p-1.5 text-left transition-colors hover:border-accent"
                        title={`${t.name} · ${t.width}×${t.height}（点击查看大图）`}
                      >
                        <div className="flex h-16 w-full items-center justify-center overflow-hidden rounded bg-panel">
                          <img src={t.url} alt={t.name} className="max-h-full max-w-full object-contain" loading="lazy" />
                        </div>
                        <span className="w-full truncate text-center text-[11px] text-ink">{t.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </aside>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-canvas">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-panel px-4 py-2.5">
        <div className="flex items-center gap-2 text-sm font-semibold text-ink">
          <Globe size={15} className="text-accent" />
          <span>脚本广场</span>
          <span className="text-xs font-normal text-mute">({total})</span>
        </div>

        <div className="ml-2 flex min-w-[220px] max-w-sm flex-1 items-center gap-1.5">
          <Input
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setMineOnly(false);
                setActiveQuery(queryInput.trim());
              }
            }}
            placeholder="搜索脚本标题、简介或标签…"
          />
          <Button
            onClick={() => {
              setMineOnly(false);
              setActiveQuery(queryInput.trim());
            }}
          >
            <Search size={13} /> 搜索
          </Button>
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          {!mineOnly && (
            <div className="flex rounded-md border border-line bg-canvas p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setSort('updated')}
                className={cn('rounded px-2 py-1 transition-colors', sort === 'updated' ? 'bg-raised text-ink' : 'text-mute hover:text-ink')}
              >
                最新更新
              </button>
              <button
                type="button"
                onClick={() => setSort('popular')}
                className={cn('rounded px-2 py-1 transition-colors', sort === 'popular' ? 'bg-raised text-ink' : 'text-mute hover:text-ink')}
              >
                最多导入
              </button>
            </div>
          )}
          {user && (
            <Button variant={mineOnly ? 'primary' : 'default'} onClick={() => setMineOnly((v) => !v)}>
              我的发布
            </Button>
          )}
          <Button
            disabled={checkingSync}
            onClick={() => void useHub.getState().syncHubScripts({ silent: false })}
            title="检查本地已导入的广场脚本是否有新版本"
          >
            {checkingSync ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
            检查脚本更新
          </Button>
          <Button variant="ghost" disabled={loading} onClick={() => void loadList()} title="刷新广场列表">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </Button>
        </div>
      </div>

      {!mineOnly && hotTags.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line/70 bg-panel/60 px-4 py-2">
          <button
            type="button"
            onClick={() => setActiveTag('')}
            className={cn(
              'rounded-full px-2.5 py-0.5 text-[11px] transition-colors',
              activeTag === '' ? 'bg-accent text-white' : 'bg-raised text-mute hover:text-ink',
            )}
          >
            全部
          </button>
          {hotTags.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => setActiveTag((prev) => (prev === tag ? '' : tag))}
              className={cn(
                'rounded-full px-2.5 py-0.5 text-[11px] transition-colors',
                activeTag === tag ? 'bg-accent text-white' : 'bg-raised text-mute hover:text-ink',
              )}
            >
              #{tag}
            </button>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {loading ? (
          <div className="flex h-48 items-center justify-center gap-2 text-xs text-mute">
            <Loader2 size={16} className="animate-spin" />
            <span>正在加载脚本广场…</span>
          </div>
        ) : error ? (
          <Empty>
            <div className="flex flex-col items-center gap-2">
              <div className="text-danger">{error}</div>
              <Button onClick={() => void loadList()}>重试</Button>
            </div>
          </Empty>
        ) : items.length === 0 ? (
          <Empty>
            <div>
              <div className="mb-1 text-sm text-ink">{mineOnly ? '你还没有发布过广场脚本' : '暂未找到匹配的广场脚本'}</div>
              <div className="text-xs text-mute">
                {mineOnly ? '可在左侧脚本列表悬停任意脚本，点击「发布到广场」图标进行发布。' : '试试更换搜索关键词或清除标签筛选。'}
              </div>
            </div>
          </Empty>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedId(item.id)}
                className="flex flex-col gap-2.5 rounded-xl border border-line bg-panel p-4 text-left transition-colors hover:border-accent"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-ink">{item.title}</div>
                    <div className="mt-0.5 text-[11px] text-mute">
                      {item.authorName || '匿名作者'} · {formatDate(item.updatedAt)}
                    </div>
                  </div>
                  <span className="shrink-0 rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent">
                    v{item.version}
                  </span>
                </div>

                <p className="line-clamp-2 min-h-[2.5rem] text-xs leading-5 text-mute">
                  {item.description || '暂无简介'}
                </p>

                {item.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {item.tags.slice(0, 5).map((t) => (
                      <span key={t} className="rounded-full bg-raised px-2 py-0.5 text-[10px] text-ink">
                        #{t}
                      </span>
                    ))}
                  </div>
                )}

                <div className="mt-auto flex items-center justify-between border-t border-line/60 pt-2 text-[11px] text-mute">
                  <span>
                    {item.nodeCount} 节点 · {item.targetCount} 目标
                  </span>
                  <span className="flex items-center gap-1">
                    <Download size={11} /> {item.downloadCount}
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
