import * as Dialog from '@radix-ui/react-dialog';
import { ArrowUpCircle, Bell, Cloud, Copy, Eye, EyeOff, Loader2, LogIn, LogOut, MonitorCog, Moon, Palette, RefreshCw, Send, Sun, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { backend } from '@/api';
import type { AppConfig, MyShareItem, NotifyChannel, NotifyConfig } from '@/api/types';
import { cn } from '@/lib/cn';
import type { Theme } from '@/lib/theme';
import { guarded } from '@/store/actions';
import { useAuth } from '@/store/auth';
import { useUi } from '@/store/ui';
import { updatableVersion, useUpdate } from '@/store/update';
import { triggerUpdateFlow } from './UpdateButton';
import { Button, Field, Input, Select } from './ui';

export type SettingsTab = 'background' | 'appearance' | 'webhook' | 'cloud';
type TestState = { kind: 'idle' } | { kind: 'sending' } | { kind: 'ok' } | { kind: 'error'; text: string };

const THEMES: { id: Theme; label: string; hint: string; swatch: { bg: string; panel: string; ink: string; accent: string } }[] = [
  {
    id: 'dark',
    label: '深色',
    hint: '低亮度深色界面，适合暗光环境或长时间挂机观察。',
    swatch: { bg: '#0e1117', panel: '#151a23', ink: '#e6eaf2', accent: '#4c8dff' },
  },
  {
    id: 'light',
    label: '浅色',
    hint: '清爽明亮的白色界面，适合日常办公或明亮环境。',
    swatch: { bg: '#f4f6f9', panel: '#ffffff', ink: '#111827', accent: '#2563eb' },
  },
];

const DEFAULT_APP: AppConfig = {
  hideOnRun: false,
  closeToTray: true,
  systemNotify: true,
  preventSleep: true,
};

const CHANNELS: { id: NotifyChannel; label: string; hint: string }[] = [
  { id: 'dingtalk', label: '钉钉群机器人', hint: '群设置 → 智能群助手 → 添加机器人 → 自定义。安全设置选「加签」或「自定义关键词」都可以，对应填在下面。' },
  { id: 'wecom', label: '企业微信群机器人', hint: '群聊 → 添加群机器人，复制 Webhook 地址。' },
  { id: 'feishu', label: '飞书群机器人', hint: '群设置 → 机器人 → 添加自定义机器人。安全设置选「签名校验」或「自定义关键词」都可以，对应填在下面。' },
  { id: 'generic', label: '通用 Webhook', hint: '向该地址 POST 一个 JSON：{ event, title, text, details }，details 里有脚本名、节点、原因、轮次等字段。' },
];

const EMPTY_NOTIFY: NotifyConfig = { channel: 'dingtalk', url: '', secret: '', keyword: '' };

/** Alerts are on exactly when a webhook URL is configured. */
export const isNotifyOn = (config: NotifyConfig) => config.url.trim() !== '';

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-line/70 bg-canvas/50 px-3 py-2.5 transition-colors hover:border-line">
      <div className="min-w-0">
        <div className="text-xs font-medium text-ink">{label}</div>
        <div className="mt-0.5 text-[11px] leading-4 text-mute">{hint}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors',
          checked ? 'border-accent bg-accent' : 'border-line bg-raised',
        )}
      >
        <span
          className={cn(
            'inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform',
            checked ? 'translate-x-4' : 'translate-x-0.5',
          )}
        />
      </button>
    </label>
  );
}

/** App-wide settings dialog: background execution / system notifications + Webhook alerts. */
export function SettingsDialog({
  open,
  onOpenChange,
  onNotifySaved,
  initialTab = 'background',
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNotifySaved?: (config: NotifyConfig) => void;
  initialTab?: SettingsTab;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const theme = useUi((s) => s.theme);
  const setTheme = useUi((s) => s.setTheme);
  const updateState = useUpdate((s) => s.state);
  const foundUpdate = updatableVersion(updateState);
  const updateBusy = updateState.phase === 'checking' || updateState.phase === 'installing';
  const user = useAuth((s) => s.user);
  const loggingIn = useAuth((s) => s.loggingIn);
  const authError = useAuth((s) => s.error);

  // Background & OS notification settings
  const [appConfig, setAppConfig] = useState<AppConfig>(DEFAULT_APP);
  const [appLoaded, setAppLoaded] = useState(false);
  const [appSaving, setAppSaving] = useState(false);
  const [appError, setAppError] = useState<string | null>(null);
  const [sysTest, setSysTest] = useState<TestState>({ kind: 'idle' });

  // Webhook alert settings
  const [notifyConfig, setNotifyConfig] = useState<NotifyConfig>(EMPTY_NOTIFY);
  const [notifyLoaded, setNotifyLoaded] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [webhookTest, setWebhookTest] = useState<TestState>({ kind: 'idle' });
  const [notifySaving, setNotifySaving] = useState(false);
  const [notifyError, setNotifyError] = useState<string | null>(null);

  // Account & my shares
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [myShares, setMyShares] = useState<MyShareItem[]>([]);
  const [sharesLoading, setSharesLoading] = useState(false);
  const [deletingCode, setDeletingCode] = useState<string | null>(null);

  const loadMyShares = async () => {
    if (!useAuth.getState().user) {
      setMyShares([]);
      return;
    }
    setSharesLoading(true);
    setCloudError(null);
    try {
      const list = await backend.shareListMine();
      setMyShares(list);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('登录')) {
        useAuth.getState().clearLocal();
        setMyShares([]);
      } else {
        setCloudError(msg);
      }
    } finally {
      setSharesLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setAppLoaded(false);
    setAppError(null);
    setSysTest({ kind: 'idle' });
    setNotifyLoaded(false);
    setReveal(false);
    setWebhookTest({ kind: 'idle' });
    setNotifyError(null);
    setCloudError(null);

    void guarded(() => backend.getAppConfig()).then((value) => {
      setAppConfig(value ?? DEFAULT_APP);
      setAppLoaded(true);
    });
    void guarded(() => backend.getNotifyConfig()).then((value) => {
      setNotifyConfig(value ?? EMPTY_NOTIFY);
      setNotifyLoaded(true);
    });
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || tab !== 'cloud') return;
    if (user) {
      void loadMyShares();
    } else {
      setMyShares([]);
    }
  }, [open, tab, user]);

  const patchApp = (next: Partial<AppConfig>) => {
    setAppConfig((c) => ({ ...c, ...next }));
    setAppError(null);
  };

  const saveApp = async () => {
    setAppSaving(true);
    setAppError(null);
    try {
      await backend.saveAppConfig({ ...appConfig, systemNotify: true, preventSleep: true });
      useUi.getState().notify('后台运行设置已保存');
      onOpenChange(false);
    } catch (e) {
      setAppError(e instanceof Error ? e.message : String(e));
    } finally {
      setAppSaving(false);
    }
  };

  const sendTestSystem = async () => {
    setSysTest({ kind: 'sending' });
    try {
      await backend.sendTestSystemNotification();
      setSysTest({ kind: 'ok' });
    } catch (e) {
      setSysTest({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const channel = CHANNELS.find((c) => c.id === notifyConfig.channel) ?? CHANNELS[0];
  const supportsSecret = notifyConfig.channel === 'dingtalk' || notifyConfig.channel === 'feishu';
  const supportsKeyword = notifyConfig.channel !== 'wecom';
  const patchNotify = (next: Partial<NotifyConfig>) => {
    setNotifyConfig((c) => ({ ...c, ...next }));
    setWebhookTest({ kind: 'idle' });
    setNotifyError(null);
  };

  const sendTestWebhook = async () => {
    setWebhookTest({ kind: 'sending' });
    try {
      await backend.sendTestNotification(notifyConfig);
      setWebhookTest({ kind: 'ok' });
    } catch (e) {
      setWebhookTest({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const saveNotify = async () => {
    setNotifySaving(true);
    setNotifyError(null);
    try {
      await backend.saveNotifyConfig(notifyConfig);
      onNotifySaved?.(notifyConfig);
      useUi.getState().notify(isNotifyOn(notifyConfig) ? 'Webhook 告警已开启' : 'Webhook 告警已关闭（未填写 Webhook 地址）');
      onOpenChange(false);
    } catch (e) {
      setNotifyError(e instanceof Error ? e.message : String(e));
    } finally {
      setNotifySaving(false);
    }
  };

  const revokeShare = async (code: string) => {
    setDeletingCode(code);
    setCloudError(null);
    try {
      await backend.shareDelete(code);
      setMyShares((list) => list.filter((item) => item.code !== code));
      useUi.getState().notify(`已撤回分享 LG-${code}`);
    } catch (e) {
      setCloudError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeletingCode(null);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/55" />
        <Dialog.Content aria-describedby={undefined} className="fixed top-[10%] left-1/2 z-50 flex w-[640px] max-w-[92vw] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl outline-none">
          <div className="flex h-11 items-center justify-between border-b border-line px-4">
            <Dialog.Title className="text-sm font-semibold">设置</Dialog.Title>
            <Dialog.Close className="text-mute hover:text-ink">
              <X size={16} />
            </Dialog.Close>
          </div>

          <div className="flex min-h-[380px]">
            <nav className="flex w-40 shrink-0 flex-col gap-1 border-r border-line bg-canvas/40 p-2">
              <button
                type="button"
                onClick={() => setTab('background')}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors',
                  tab === 'background' ? 'bg-raised font-medium text-ink' : 'text-mute hover:bg-raised/50 hover:text-ink',
                )}
              >
                <MonitorCog size={14} />
                <span>后台运行</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('appearance')}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors',
                  tab === 'appearance' ? 'bg-raised font-medium text-ink' : 'text-mute hover:bg-raised/50 hover:text-ink',
                )}
              >
                <Palette size={14} />
                <span>外观</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('webhook')}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors',
                  tab === 'webhook' ? 'bg-raised font-medium text-ink' : 'text-mute hover:bg-raised/50 hover:text-ink',
                )}
              >
                <Bell size={14} />
                <span>Webhook 告警</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('cloud')}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors',
                  tab === 'cloud' ? 'bg-raised font-medium text-ink' : 'text-mute hover:bg-raised/50 hover:text-ink',
                )}
              >
                <Cloud size={14} />
                <span>在线服务</span>
              </button>
              {backend.native && (
                <div className="mt-auto border-t border-line pt-2">
                  <button
                    type="button"
                    disabled={updateBusy}
                    onClick={() => void triggerUpdateFlow({ onBeforeConfirm: () => onOpenChange(false) })}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors disabled:opacity-50',
                      foundUpdate ? 'text-ok hover:bg-raised/50' : 'text-mute hover:bg-raised/50 hover:text-ink',
                    )}
                  >
                    {updateBusy ? (
                      <Loader2 size={14} className="shrink-0 animate-spin" />
                    ) : (
                      <ArrowUpCircle size={14} className="shrink-0" />
                    )}
                    <span className="truncate">
                      {updateState.phase === 'installing'
                        ? '正在安装…'
                        : updateState.phase === 'checking'
                          ? '检查中…'
                          : foundUpdate
                            ? `更新 ${foundUpdate.version}`
                            : '检查更新'}
                    </span>
                  </button>
                </div>
              )}
            </nav>

            {tab === 'background' ? (
              <div className="flex min-w-0 flex-1 flex-col p-4">
                <p className="mb-3 text-[11px] leading-5 text-mute">
                  控制 LiverGuard 自身在脚本运行时的后台行为与系统消息提醒。这些设置仅保存在本机，不会随脚本导出。
                </p>

                <div className={cn('flex flex-col gap-2.5', !appLoaded && 'pointer-events-none opacity-50')}>
                  <ToggleRow
                    label="运行时自动隐藏到托盘"
                    hint="点击「运行」或「循环」后，自动将 LiverGuard 主窗口隐藏到系统托盘，避免遮挡画面；可随时在托盘查看轮次或停止。"
                    checked={appConfig.hideOnRun}
                    onChange={(hideOnRun) => patchApp({ hideOnRun })}
                  />
                  <ToggleRow
                    label="关闭窗口时隐藏到托盘"
                    hint="点击窗口关闭按钮时不退出程序，也不中断正在运行的脚本；需要真正退出时请使用托盘菜单或系统退出命令。"
                    checked={appConfig.closeToTray}
                    onChange={(closeToTray) => patchApp({ closeToTray })}
                  />
                </div>

                {sysTest.kind === 'ok' && <p className="mt-3 text-xs text-ok">已发送测试系统通知，请留意屏幕右上角提示。</p>}
                {sysTest.kind === 'error' && <p className="mt-3 break-all text-xs text-danger">发送失败：{sysTest.text}</p>}
                {appError && <p className="mt-3 break-all text-xs text-danger">{appError}</p>}

                <div className="mt-auto flex items-center justify-between gap-2 pt-4">
                  <Button onClick={sendTestSystem} disabled={!appLoaded || sysTest.kind === 'sending'} title="发送一条系统级横幅测试消息，首次使用可触发系统授权">
                    <Send size={13} /> {sysTest.kind === 'sending' ? '发送中…' : '发送测试系统通知'}
                  </Button>
                  <div className="flex gap-2">
                    <Button onClick={() => onOpenChange(false)}>取消</Button>
                    <Button variant="primary" onClick={saveApp} disabled={!appLoaded || appSaving}>
                      保存
                    </Button>
                  </div>
                </div>
              </div>
            ) : tab === 'appearance' ? (
              <div className="flex min-w-0 flex-1 flex-col p-4">
                <p className="mb-3 text-[11px] leading-5 text-mute">选择界面的配色主题，切换后立即生效并保存在本机。</p>

                <div className="grid grid-cols-2 gap-3">
                  {THEMES.map((item) => {
                    const active = theme === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setTheme(item.id)}
                        className={cn(
                          'flex flex-col gap-2.5 rounded-lg border p-3 text-left transition-colors',
                          active ? 'border-accent bg-accent/10' : 'border-line/70 bg-canvas/50 hover:border-line',
                        )}
                      >
                        <div
                          className="flex h-16 w-full overflow-hidden rounded-md border border-line/80"
                          style={{ background: item.swatch.bg }}
                        >
                          <div className="w-7 border-r border-black/10 p-1.5" style={{ background: item.swatch.panel }}>
                            <div className="h-1.5 w-full rounded-sm opacity-40" style={{ background: item.swatch.ink }} />
                            <div className="mt-1.5 h-1.5 w-3/4 rounded-sm" style={{ background: item.swatch.accent }} />
                          </div>
                          <div className="flex flex-1 flex-col justify-center gap-1.5 p-2">
                            <div className="h-2.5 w-12 rounded-sm" style={{ background: item.swatch.panel, border: `1px solid ${item.swatch.accent}` }} />
                            <div className="h-2 w-16 rounded-sm opacity-25" style={{ background: item.swatch.ink }} />
                          </div>
                        </div>
                        <div>
                          <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
                            {item.id === 'dark' ? <Moon size={13} /> : <Sun size={13} />}
                            <span>{item.label}</span>
                          </div>
                          <div className="mt-0.5 text-[11px] leading-4 text-mute">{item.hint}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="mt-auto flex justify-end pt-4">
                  <Button onClick={() => onOpenChange(false)}>关闭</Button>
                </div>
              </div>
            ) : tab === 'webhook' ? (
              <div className="flex min-w-0 flex-1 flex-col p-4">
                <p className="mb-3 text-[11px] leading-5 text-mute">
                  填写 Webhook 地址即开启告警，清空即关闭。脚本因未处理的失败中止时向群机器人发消息；循环执行（多于一轮）全部成功时发一条完成通知。仅保存在本机，不会随脚本导出。
                </p>

                <div className={cn('flex flex-col gap-3', !notifyLoaded && 'pointer-events-none opacity-50')}>
                  <Field label="接收方" hint={channel.hint}>
                    <Select value={notifyConfig.channel} onChange={(e) => patchNotify({ channel: e.target.value as NotifyChannel })}>
                      {CHANNELS.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Webhook 地址" hint="含访问令牌，等同密码：只保存在本机的设置文件里，不会写进日志或导出文件。">
                    <div className="relative">
                      <Input type={reveal ? 'text' : 'password'} autoComplete="off" spellCheck={false} className="pr-8" placeholder="https://…" value={notifyConfig.url} onChange={(e) => patchNotify({ url: e.target.value })} />
                      <button type="button" className="absolute inset-y-0 right-2 text-mute hover:text-ink" title={reveal ? '隐藏' : '显示'} onClick={() => setReveal((r) => !r)}>
                        {reveal ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </Field>
                  {supportsSecret && (
                    <Field label={notifyConfig.channel === 'dingtalk' ? '加签密钥（可选，SEC 开头）' : '签名密钥（可选）'}>
                      <Input type={reveal ? 'text' : 'password'} autoComplete="off" spellCheck={false} value={notifyConfig.secret} onChange={(e) => patchNotify({ secret: e.target.value })} />
                    </Field>
                  )}
                  {supportsKeyword && (
                    <Field label="自定义关键词（可选）" hint="机器人设置了关键词时填它；消息里没有这个词时会自动加在开头。">
                      <Input value={notifyConfig.keyword} onChange={(e) => patchNotify({ keyword: e.target.value })} />
                    </Field>
                  )}
                </div>

                {webhookTest.kind === 'ok' && <p className="mt-3 text-xs text-ok">测试消息已发出，请到群里确认收到。</p>}
                {webhookTest.kind === 'error' && <p className="mt-3 break-all text-xs text-danger">发送失败：{webhookTest.text}</p>}
                {notifyError && <p className="mt-3 break-all text-xs text-danger">{notifyError}</p>}

                <div className="mt-auto flex items-center justify-between gap-2 pt-4">
                  <Button onClick={sendTestWebhook} disabled={!notifyLoaded || !notifyConfig.url.trim() || webhookTest.kind === 'sending'} title="用当前填写的内容发一条测试消息（不需要先保存）">
                    <Send size={13} /> {webhookTest.kind === 'sending' ? '发送中…' : '发送测试通知'}
                  </Button>
                  <div className="flex gap-2">
                    <Button onClick={() => onOpenChange(false)}>取消</Button>
                    <Button variant="primary" onClick={saveNotify} disabled={!notifyLoaded || notifySaving}>
                      保存
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 flex-col p-4">
                <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-line bg-canvas/70 px-3 py-2.5">
                  {user ? (
                    <>
                      <div className="flex min-w-0 items-center gap-2.5">
                        {user.avatarUrl ? (
                          <img src={user.avatarUrl} alt={user.displayName || user.username} className="h-8 w-8 shrink-0 rounded-full object-cover" />
                        ) : (
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/20 text-xs font-semibold text-accent">
                            {(user.displayName || user.username || '?').slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-ink">{user.displayName || user.username}</div>
                          <div className="truncate text-[11px] text-mute">@{user.username}{user.email ? ` · ${user.email}` : ''}</div>
                        </div>
                      </div>
                      <Button onClick={() => void useAuth.getState().logout()}>
                        <LogOut size={13} /> 退出登录
                      </Button>
                    </>
                  ) : (
                    <>
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-ink">未登录账号</div>
                        <div className="mt-0.5 text-[11px] text-mute">分享脚本与管理我的分享需要登录；导入他人脚本无需登录。</div>
                      </div>
                      <Button
                        variant="primary"
                        onClick={() => {
                          if (loggingIn) useAuth.getState().cancelLogin();
                          else void useAuth.getState().startLogin();
                        }}
                      >
                        {loggingIn ? <Loader2 size={13} className="animate-spin" /> : <LogIn size={13} />}
                        {loggingIn ? '等待登录…' : '登录账号'}
                      </Button>
                    </>
                  )}
                </div>
                {authError && <p className="mb-2 break-all text-xs text-danger">{authError}</p>}
                {cloudError && <p className="mb-2 break-all text-xs text-danger">{cloudError}</p>}

                <div className="mt-1 flex min-h-0 flex-1 flex-col">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-ink">我的分享（{myShares.length}）</span>
                    {user && (
                      <Button variant="ghost" disabled={sharesLoading} onClick={() => void loadMyShares()} title="刷新列表">
                        <RefreshCw size={12} className={sharesLoading ? 'animate-spin' : ''} /> 刷新
                      </Button>
                    )}
                  </div>
                  {!user ? (
                    <p className="text-[11px] text-mute">登录后可查看并管理你在任意设备上发出的脚本分享。</p>
                  ) : sharesLoading && myShares.length === 0 ? (
                    <p className="flex items-center gap-1.5 text-[11px] text-mute">
                      <Loader2 size={12} className="animate-spin" /> 加载分享列表…
                    </p>
                  ) : myShares.length === 0 ? (
                    <p className="text-[11px] text-mute">暂无分享记录。在左侧脚本列表点击分享图标即可生成分享码。</p>
                  ) : (
                    <ul className="flex max-h-60 flex-col gap-1.5 overflow-y-auto pr-1">
                      {myShares.map((item) => (
                        <li
                          key={item.code}
                          className="flex items-center justify-between gap-2 rounded-md border border-line/70 bg-canvas/60 px-2.5 py-1.5 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-medium text-ink">{item.title}</span>
                              {item.expired && <span className="shrink-0 rounded bg-danger/15 px-1 text-[10px] text-danger">已过期</span>}
                            </div>
                            <div className="font-mono text-[11px] text-mute">
                              LG-{item.code} · 导入 {item.downloadCount} 次
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              title="复制分享码"
                              onClick={() => {
                                void navigator.clipboard.writeText(`LG-${item.code}`);
                                useUi.getState().notify(`已复制分享码 LG-${item.code}`);
                              }}
                            >
                              <Copy size={12} />
                            </Button>
                            <Button
                              title="撤回分享"
                              disabled={deletingCode === item.code}
                              onClick={() => void revokeShare(item.code)}
                            >
                              {deletingCode === item.code ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} className="text-danger" />}
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="mt-3 flex justify-end">
                  <Button onClick={() => onOpenChange(false)}>关闭</Button>
                </div>
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
