import * as Dialog from '@radix-ui/react-dialog';
import { Bell, Eye, EyeOff, MonitorCog, Send, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { backend } from '@/api';
import type { AppConfig, NotifyChannel, NotifyConfig } from '@/api/types';
import { cn } from '@/lib/cn';
import { guarded } from '@/store/actions';
import { useUi } from '@/store/ui';
import { Button, Field, Input, Select } from './ui';

type SettingsTab = 'background' | 'webhook';
type TestState = { kind: 'idle' } | { kind: 'sending' } | { kind: 'ok' } | { kind: 'error'; text: string };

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
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNotifySaved?: (config: NotifyConfig) => void;
}) {
  const [tab, setTab] = useState<SettingsTab>('background');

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

  useEffect(() => {
    if (!open) return;
    setAppLoaded(false);
    setAppError(null);
    setSysTest({ kind: 'idle' });
    setNotifyLoaded(false);
    setReveal(false);
    setWebhookTest({ kind: 'idle' });
    setNotifyError(null);

    void guarded(() => backend.getAppConfig()).then((value) => {
      setAppConfig(value ?? DEFAULT_APP);
      setAppLoaded(true);
    });
    void guarded(() => backend.getNotifyConfig()).then((value) => {
      setNotifyConfig(value ?? EMPTY_NOTIFY);
      setNotifyLoaded(true);
    });
  }, [open]);

  const patchApp = (next: Partial<AppConfig>) => {
    setAppConfig((c) => ({ ...c, ...next }));
    setAppError(null);
  };

  const saveApp = async () => {
    setAppSaving(true);
    setAppError(null);
    try {
      await backend.saveAppConfig(appConfig);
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
                onClick={() => setTab('webhook')}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors',
                  tab === 'webhook' ? 'bg-raised font-medium text-ink' : 'text-mute hover:bg-raised/50 hover:text-ink',
                )}
              >
                <Bell size={14} />
                <span>Webhook 告警</span>
              </button>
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
                  <ToggleRow
                    label="运行结束后发送系统通知"
                    hint="脚本运行完成或失败后，通过操作系统右上角横幅提醒，不会自动弹出主窗口；手动停止时不发送。"
                    checked={appConfig.systemNotify}
                    onChange={(systemNotify) => patchApp({ systemNotify })}
                  />
                  <ToggleRow
                    label="运行时阻止系统休眠与息屏"
                    hint="长时间挂机时防止电脑自动息屏、休眠或被系统降频（macOS App Nap），运行结束后自动恢复。"
                    checked={appConfig.preventSleep}
                    onChange={(preventSleep) => patchApp({ preventSleep })}
                  />
                </div>

                {sysTest.kind === 'ok' && <p className="mt-3 text-xs text-emerald-400">已发送测试系统通知，请留意屏幕右上角提示。</p>}
                {sysTest.kind === 'error' && <p className="mt-3 break-all text-xs text-red-400">发送失败：{sysTest.text}</p>}
                {appError && <p className="mt-3 break-all text-xs text-red-400">{appError}</p>}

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
            ) : (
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

                {webhookTest.kind === 'ok' && <p className="mt-3 text-xs text-emerald-400">测试消息已发出，请到群里确认收到。</p>}
                {webhookTest.kind === 'error' && <p className="mt-3 break-all text-xs text-red-400">发送失败：{webhookTest.text}</p>}
                {notifyError && <p className="mt-3 break-all text-xs text-red-400">{notifyError}</p>}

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
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
