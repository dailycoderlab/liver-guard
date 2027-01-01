import { Channel, invoke } from '@tauri-apps/api/core';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';
import type { IrDoc, Problem, Target } from '@/ir/model';
import type {
  AppConfig,
  AuthUser,
  Backend,
  Bounds,
  CreateShareInput,
  FramePacket,
  HubScriptDetail,
  HubScriptList,
  HubScriptSummary,
  HubSyncReport,
  LoginPollResult,
  LoginSession,
  MyShareItem,
  NotifyConfig,
  PermissionInfo,
  ProbeRow,
  PublishHubInput,
  Rect,
  RunDetail,
  RunMessage,
  RunSummary,
  ScriptRecord,
  ScriptSummary,
  SharePreview,
  ShareReceipt,
  Surface,
  UpdateProgress,
  WindowInfo,
} from './types';

/** `seq u64 | x y w h scale f64 | image bytes`, all little endian. */
export const FRAME_HEADER_BYTES = 48;

export function parseFrame(buffer: ArrayBuffer, mime: string): FramePacket {
  if (buffer.byteLength <= FRAME_HEADER_BYTES) throw new Error('truncated frame');
  const view = new DataView(buffer);
  const bounds: Bounds = {
    x: view.getFloat64(8, true),
    y: view.getFloat64(16, true),
    w: view.getFloat64(24, true),
    h: view.getFloat64(32, true),
    scale: view.getFloat64(40, true),
  };
  return {
    seq: Number(view.getBigUint64(0, true)),
    bounds,
    image: new Blob([buffer.slice(FRAME_HEADER_BYTES)], { type: mime }),
  };
}

function toBytes(value: unknown): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
  if (Array.isArray(value)) return new Uint8Array(value as number[]).buffer;
  throw new Error('unexpected binary payload');
}

type LiveMessage = { kind: 'error'; message: string };

/** The update `checkUpdate` found last; `installUpdate` installs exactly that one. */
let pendingUpdate: Update | null = null;

export const tauriBackend: Backend = {
  native: true,

  listScripts: () => invoke<ScriptSummary[]>('list_scripts'),
  getScript: (id) => invoke<ScriptRecord>('get_script', { id }),
  createScript: (name) => invoke<ScriptRecord>('create_script', { name }),
  saveScript: (id, ir) => invoke<void>('save_script', { id, ir }),
  renameScript: (id, name) => invoke<void>('rename_script', { id, name }),
  duplicateScript: (id, name) => invoke<ScriptRecord>('duplicate_script', { id, name }),
  exportScript: (id) => invoke<string | null>('export_script', { id }),
  importScript: () => invoke<ScriptRecord | null>('import_script'),
  getNotifyConfig: () => invoke<NotifyConfig>('get_notify_config'),
  saveNotifyConfig: (config) => invoke<void>('save_notify_config', { config }),
  sendTestNotification: (config) => invoke<void>('send_test_notification', { config }),
  getAppConfig: () => invoke<AppConfig>('get_app_config'),
  saveAppConfig: (config) => invoke<void>('save_app_config', { config }),
  authGetUser: () => invoke<AuthUser | null>('auth_get_user'),
  authRefreshMe: () => invoke<AuthUser | null>('auth_refresh_me'),
  authStartLogin: () => invoke<LoginSession>('auth_start_login'),
  authPollLogin: (sessionId: string) => invoke<LoginPollResult>('auth_poll_login', { sessionId }),
  authLogout: () => invoke<void>('auth_logout'),
  shareCreate: (input: CreateShareInput) => invoke<ShareReceipt>('share_create', { input }),
  sharePreview: (input: string) => invoke<SharePreview>('share_preview', { input }),
  shareImport: (input: string) => invoke<ScriptRecord>('share_import', { input }),
  shareListMine: () => invoke<MyShareItem[]>('share_list_mine'),
  shareDelete: (code: string) => invoke<void>('share_delete', { code }),
  hubList: (params) =>
    invoke<HubScriptList>('hub_list', {
      q: params?.q ?? null,
      tag: params?.tag ?? null,
      sort: params?.sort ?? null,
      page: params?.page ?? 1,
      pageSize: params?.pageSize ?? 20,
    }),
  hubDetail: (id) => invoke<HubScriptDetail>('hub_detail', { id }),
  hubListMine: () => invoke<HubScriptSummary[]>('hub_list_mine'),
  hubPublish: (input: PublishHubInput) => invoke<HubScriptSummary>('hub_publish', { input }),
  hubDelete: (id) => invoke<void>('hub_delete', { id }),
  hubImport: (id, autoUpdate = true) => invoke<ScriptRecord>('hub_import', { id, autoUpdate }),
  hubSyncCheck: (allowAutoApply = true) => invoke<HubSyncReport>('hub_sync_check', { allowAutoApply }),
  hubApplyUpdate: (localScriptId) => invoke<ScriptRecord>('hub_apply_update', { localScriptId }),
  scriptSetOrigin: (id, patch) =>
    invoke<ScriptSummary>('script_set_origin', {
      id,
      autoUpdate: patch.autoUpdate ?? null,
      ignoredVersion: patch.ignoredVersion === undefined ? null : patch.ignoredVersion,
    }),
  takePendingDeepLink: () => invoke<string | null>('take_pending_deep_link'),
  openWebPage: (path: string) => invoke<void>('open_web_page', { path }),
  sendTestSystemNotification: () => invoke<void>('send_test_system_notification'),
  quitApp: () => invoke<void>('quit_app'),
  deleteScript: (id) => invoke<void>('delete_script', { id }),
  validate: (ir: IrDoc) => invoke<Problem[]>('validate_ir', { ir }),

  listWindows: () => invoke<WindowInfo[]>('list_windows'),
  permissions: () => invoke<PermissionInfo>('permissions'),
  requestPermissions: () => invoke<PermissionInfo>('request_permissions'),
  openPermissionSettings: (kind) => invoke<void>('open_permission_settings', { kind }),

  async liveStart(surface: Surface, onFrame, onError) {
    const channel = new Channel<ArrayBuffer | LiveMessage>();
    channel.onmessage = (message) => {
      if (message && typeof message === 'object' && 'kind' in message && message.kind === 'error') {
        onError(message.message);
        return;
      }
      try {
        onFrame(parseFrame(toBytes(message), 'image/jpeg'));
      } catch (error) {
        onError(String(error));
      }
    };
    await invoke('live_start', { surface, onFrame: channel });
    return () => invoke<void>('live_stop');
  },

  async snapshot() {
    return parseFrame(toBytes(await invoke<ArrayBuffer>('snapshot')), 'image/png');
  },
  async loadImage(image) {
    const bytes = new Uint8Array(await image.arrayBuffer());
    return parseFrame(toBytes(await invoke<ArrayBuffer>('load_image', bytes)), 'image/png');
  },
  detectCandidates: (seq, x, y) => invoke<Rect[]>('detect_candidates', { seq, x, y }),
  createTemplate: (seq, rect) => invoke<Target>('create_template', { seq, rect }),
  refineTemplate: (target, rect) => invoke<Target>('refine_template', { target, rect }),
  async assetPng(sha) {
    return new Blob([toBytes(await invoke<ArrayBuffer>('asset_png', { sha }))], { type: 'image/png' });
  },

  async runStart(ir, surface, repeat, onMessage, options) {
    const channel = new Channel<RunMessage>();
    channel.onmessage = onMessage;
    return invoke<string>('run_start', {
      ir,
      surface,
      repeat,
      surfaceLabel: options?.surfaceLabel ?? null,
      hideOnRun: options?.hideOnRun ?? null,
      sendWebhook: options?.sendWebhook ?? null,
      onMessage: channel,
    });
  },
  runStop: (runId) => invoke<void>('run_stop', { runId: runId ?? null }),
  probe: (ir, surface) => invoke<ProbeRow[]>('probe', { ir, surface }),
  listRuns: () => invoke<RunSummary[]>('list_runs'),
  getRun: (id) => invoke<RunDetail>('get_run', { id }),

  async checkUpdate() {
    const previous = pendingUpdate;
    pendingUpdate = await check();
    if (previous) await previous.close().catch(() => undefined);
    if (!pendingUpdate) return null;
    const { version, currentVersion, body } = pendingUpdate;
    return { version, currentVersion, notes: body?.trim() || null };
  },
  async installUpdate(onProgress?: (progress: UpdateProgress) => void) {
    if (!pendingUpdate) throw new Error('没有可安装的更新，请先检查更新');
    let downloaded = 0;
    let total: number | null = null;
    onProgress?.({ stage: 'connecting' });
    await pendingUpdate.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        downloaded = 0;
        total = event.data.contentLength ?? null;
        onProgress?.({ stage: 'downloading', downloaded, total });
      } else if (event.event === 'Progress') {
        downloaded += event.data.chunkLength;
        onProgress?.({ stage: 'downloading', downloaded, total });
      } else if (event.event === 'Finished') {
        onProgress?.({ stage: 'installing', downloaded, total });
      }
    });
    await relaunch();
  },
};
