import * as Popover from '@radix-ui/react-popover';
import {
  ArrowUpCircle,
  ChevronDown,
  Copy,
  Download,
  FilePlus2,
  Globe,
  Link2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { backend, type HubUpdateCandidate, type ScriptSummary } from '@/api';
import { cn } from '@/lib/cn';
import { createScript, deleteScript, duplicateScript, exportScript, importScript, openScript, refreshScripts, renameScript } from '@/store/actions';
import { useEditor } from '@/store/editor';
import { useHub } from '@/store/hub';
import { useUi } from '@/store/ui';
import { HubUpdateDialog } from './HubUpdateDialog';
import { PublishHubDialog } from './PublishHubDialog';
import { ShareDialog } from './ShareDialog';
import { Button, Empty } from './ui';

function MenuItem({
  icon,
  label,
  danger,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors',
        danger ? 'text-danger hover:bg-danger/10' : 'text-ink hover:bg-raised',
      )}
    >
      <span className="shrink-0 opacity-80">{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  );
}

export function ScriptsPanel() {
  const scripts = useUi((s) => s.scripts);
  const openImportShare = useUi((s) => s.openImportShare);
  const pendingByScript = useHub((s) => s.pendingByScript);
  const current = useEditor((s) => s.scriptId);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<{ id: string; name: string } | null>(null);
  const [publishTarget, setPublishTarget] = useState<{ id: string; name: string } | null>(null);
  const [updateTarget, setUpdateTarget] = useState<HubUpdateCandidate | null>(null);
  useEffect(() => void refreshScripts(), []);

  const toggleAutoUpdate = async (script: ScriptSummary) => {
    if (!script.origin) return;
    const next = !script.origin.autoUpdate;
    try {
      await backend.scriptSetOrigin(script.id, { autoUpdate: next });
      await refreshScripts();
      useUi.getState().notify(next ? `已开启「${script.name}」的广场自动更新` : `已关闭「${script.name}」的广场自动更新`);
    } catch (e) {
      useUi.getState().notify(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex gap-1.5 p-3">
        <Button className="min-w-0 flex-1" variant="primary" onClick={createScript}>
          <FilePlus2 size={14} /> 新建脚本
        </Button>
        <Popover.Root open={importMenuOpen} onOpenChange={setImportMenuOpen}>
          <Popover.Trigger asChild>
            <Button title="通过分享码或本地文件导入脚本">
              导入 <ChevronDown size={13} />
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="end"
              sideOffset={4}
              className="z-50 w-44 rounded-lg border border-line bg-panel p-1 shadow-xl outline-none"
            >
              <MenuItem
                icon={<Link2 size={13} />}
                label="通过分享码导入"
                onClick={() => {
                  setImportMenuOpen(false);
                  openImportShare();
                }}
              />
              <MenuItem
                icon={<Upload size={13} />}
                label="从本地文件导入"
                onClick={() => {
                  setImportMenuOpen(false);
                  void importScript();
                }}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
      {scripts.length === 0 ? (
        <Empty>还没有脚本</Empty>
      ) : (
        <ul className="flex-1 overflow-y-auto px-2 pb-2">
          {scripts.map((s) => {
            const pending = pendingByScript[s.id];
            const menuOpen = openMenuId === s.id;
            return (
              <li
                key={s.id}
                onClick={() => openScript(s.id)}
                className={cn(
                  'group flex cursor-pointer items-center gap-1 rounded-md px-2 py-1.5',
                  s.id === current ? 'bg-accent/15 font-medium text-ink' : 'hover:bg-raised',
                )}
              >
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                {pending && (
                  <button
                    type="button"
                    className="flex shrink-0 items-center gap-0.5 rounded bg-ok/15 px-1.5 py-0.5 text-[10px] font-medium text-ok hover:bg-ok/25"
                    title={
                      pending.locallyModified
                        ? `广场有 v${pending.latestVersion} 更新（本地已修改，点击选择处理方式）`
                        : `广场有 v${pending.latestVersion} 更新，点击更新`
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      setUpdateTarget(pending);
                    }}
                  >
                    <ArrowUpCircle size={11} />
                    <span>v{pending.latestVersion}</span>
                  </button>
                )}
                {s.origin?.source === 'hub' && !pending && (
                  <button
                    type="button"
                    className={cn(
                      'shrink-0 rounded px-1 py-0.5 font-mono text-[10px] transition-colors',
                      s.origin.autoUpdate ? 'text-accent hover:bg-accent/15' : 'text-mute hover:bg-raised',
                    )}
                    title={`来自脚本广场 v${s.origin.version}（点击${s.origin.autoUpdate ? '关闭' : '开启'}自动更新${s.locallyModified ? ' · 本地已修改' : ''}）`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void toggleAutoUpdate(s);
                    }}
                  >
                    <span className="inline-flex items-center gap-0.5">
                      {s.origin.autoUpdate && <RefreshCw size={9} />}v{s.origin.version}
                    </span>
                  </button>
                )}
                <Popover.Root open={menuOpen} onOpenChange={(next) => setOpenMenuId(next ? s.id : null)}>
                  <Popover.Trigger asChild>
                    <button
                      type="button"
                      title="更多操作"
                      onClick={(e) => e.stopPropagation()}
                      className={cn(
                        'shrink-0 rounded p-0.5 text-mute transition-colors hover:bg-raised hover:text-ink',
                        menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
                      )}
                    >
                      <MoreHorizontal size={14} />
                    </button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      align="end"
                      sideOffset={4}
                      onClick={(e) => e.stopPropagation()}
                      className="z-50 w-44 rounded-lg border border-line bg-panel p-1 shadow-xl outline-none"
                    >
                      <MenuItem
                        icon={<Share2 size={13} />}
                        label="在线分享"
                        onClick={() => {
                          setOpenMenuId(null);
                          setShareTarget({ id: s.id, name: s.name });
                        }}
                      />
                      <MenuItem
                        icon={<Globe size={13} />}
                        label="发布到脚本广场"
                        onClick={() => {
                          setOpenMenuId(null);
                          setPublishTarget({ id: s.id, name: s.name });
                        }}
                      />
                      <div className="my-1 h-px bg-line" />
                      <MenuItem
                        icon={<Pencil size={13} />}
                        label="重命名"
                        onClick={() => {
                          setOpenMenuId(null);
                          void renameScript(s.id, s.name);
                        }}
                      />
                      <MenuItem
                        icon={<Copy size={13} />}
                        label="复制"
                        onClick={() => {
                          setOpenMenuId(null);
                          void duplicateScript(s.id, s.name);
                        }}
                      />
                      <MenuItem
                        icon={<Download size={13} />}
                        label="导出为本地文件"
                        onClick={() => {
                          setOpenMenuId(null);
                          void exportScript(s.id);
                        }}
                      />
                      <div className="my-1 h-px bg-line" />
                      <MenuItem
                        icon={<Trash2 size={13} />}
                        label="删除"
                        danger
                        onClick={() => {
                          setOpenMenuId(null);
                          void deleteScript(s.id, s.name);
                        }}
                      />
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
              </li>
            );
          })}
        </ul>
      )}
      <ShareDialog
        scriptId={shareTarget?.id ?? null}
        scriptName={shareTarget?.name ?? ''}
        onClose={() => setShareTarget(null)}
      />
      <PublishHubDialog
        scriptId={publishTarget?.id ?? null}
        scriptName={publishTarget?.name ?? ''}
        onClose={() => setPublishTarget(null)}
      />
      <HubUpdateDialog candidate={updateTarget} onClose={() => setUpdateTarget(null)} />
    </div>
  );
}
