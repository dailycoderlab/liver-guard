// The contract between the UI and the Rust side (apps/desktop/src-tauri/src/commands.rs).
// Commands are hand-typed; the IR itself is typed from the Rust JSON Schema.

import type { IrDoc, Problem, Target } from '@/ir/model';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Bounds extends Rect {
  scale: number;
}

export interface ScriptOrigin {
  source: string;
  hubId: string;
  version: number;
  autoUpdate: boolean;
  baseHash: string;
  ignoredVersion?: number | null;
}

export interface ScriptSummary {
  id: string;
  name: string;
  origin?: ScriptOrigin | null;
  locallyModified?: boolean;
}

export interface ScriptRecord {
  id: string;
  name: string;
  ir: IrDoc;
  origin?: ScriptOrigin | null;
}

export interface WindowInfo {
  /** Window id: CGWindowNumber on macOS, HWND on Windows. */
  number: number;
  owner: string;
  title: string;
  bounds: Rect;
  label: string;
}

/** What a script drives: the whole display or a single window. */
export type Surface = { kind: 'fullScreen' } | { kind: 'window'; number: number };

export interface PermissionInfo {
  platform: 'macos' | 'windows' | 'other';
  /** macOS only. */
  accessibility: boolean;
  /** macOS only. */
  screenRecording: boolean;
  /** Who to tick in System Settings. */
  owner: string;
  problems: string[];
  ok: boolean;
}

export interface FramePacket {
  seq: number;
  bounds: Bounds;
  /** JPEG for the live stream, PNG for a snapshot. */
  image: Blob;
}

export interface ProbeRow {
  target: string;
  found: boolean;
  ok: boolean;
  score: number | null;
  threshold: number | null;
  rect: Rect | null;
  point: [number, number] | null;
  strategy: string | null;
  elapsedMs: number;
}

export type NodeState = 'running' | 'ok' | 'failed';
export type InputState = 'idle' | 'waitingLock' | 'injecting';

export interface RunResult {
  state: 'done' | 'failed' | 'stopped';
  stepCount: number;
  errorCode: string | null;
  errorMsg: string | null;
  errorNode: string | null;
  startedAt: number;
  endedAt: number;
}

export type RunMessage =
  | { kind: 'log'; level: string; event: string; payload: unknown }
  | { kind: 'node'; nodeId: string; state: NodeState; score?: number; point?: [number, number]; message?: string }
  | { kind: 'input_state'; state: InputState }
  | { kind: 'stopping'; source: string }
  | { kind: 'done'; runId: string; result: RunResult };

export interface RunStartOptions {
  surfaceLabel?: string;
  hideOnRun?: boolean;
  sendWebhook?: boolean;
}

export interface RunSummary extends Partial<RunResult> {
  id: string;
  script?: string;
  surface?: string;
}

export interface RunDetail {
  id: string;
  record: RunSummary & { summary?: unknown };
  logs: string;
}

export type NotifyChannel = 'dingtalk' | 'wecom' | 'feishu' | 'generic';

/** Failure alert settings; they live in the app's settings file, not in any script. */
export interface NotifyConfig {
  channel: NotifyChannel;
  /** Alerts are on exactly when this is set; clear it to turn them off. */
  url: string;
  /** Signing secret (钉钉加签 / 飞书签名校验); empty when the robot has none. */
  secret: string;
  /** The robot's keyword rule; prepended to the message when missing. */
  keyword: string;
}

/** App-wide background, tray and OS notification settings. */
export interface AppConfig {
  /** Hide the main window to the system tray when a script starts running. */
  hideOnRun: boolean;
  /** Hide to the system tray instead of quitting when clicking the window close button. */
  closeToTray: boolean;
  /** Send an OS-level desktop notification when a run finishes or fails (never restores the window). */
  systemNotify: boolean;
  /** Prevent OS idle sleep / display sleep (and macOS App Nap) while a script is running. */
  preventSleep: boolean;
}

/** A newer release found by the in-app updater. */
export interface UpdateInfo {
  version: string;
  currentVersion: string;
  /** Release notes of the new version, when the release carries any. */
  notes: string | null;
}

/** Progress reported while downloading and installing an in-app update. */
export type UpdateProgress =
  | { stage: 'connecting' }
  | { stage: 'downloading'; downloaded: number; total: number | null }
  | { stage: 'installing'; downloaded: number; total: number | null };

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  email: string;
}

export interface LoginSession {
  sessionId: string;
  loginUrl: string;
  expiresInSeconds: number;
}

export interface LoginPollResult {
  status: 'PENDING' | 'SUCCESS' | 'EXPIRED';
  token: string | null;
  user: AuthUser | null;
}

export interface CreateShareInput {
  scriptId: string;
  title: string;
  description: string;
  tags: string[];
  osHint?: string;
  resolutionHint?: string;
  expireDays: number | null;
}

export interface ShareReceipt {
  code: string;
  shareUrl: string;
  deepLink: string;
  expiresAt: string | null;
}

export interface MyShareItem {
  code: string;
  title: string;
  description: string;
  tags: string[];
  irVersion: number;
  nodeCount: number;
  targetCount: number;
  downloadCount: number;
  shareUrl: string;
  deepLink: string;
  createdAt: string;
  expiresAt: string | null;
  expired: boolean;
}

export interface SharePreview {
  code: string;
  title: string;
  description: string;
  tags: string[];
  irVersion: number;
  compatible: boolean;
  nodeCount: number;
  targetCount: number;
  assetCount: number;
  osHint: string;
  resolutionHint: string;
  downloadCount: number;
  createdAt: string;
  expiresAt: string | null;
}

export interface HubAssetInfo {
  sha256: string;
  url: string;
  sizeBytes: number;
  width: number;
  height: number;
}

export interface HubScriptSummary {
  id: string;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  title: string;
  description: string;
  tags: string[];
  version: number;
  changelog: string;
  irVersion: number;
  nodeCount: number;
  targetCount: number;
  resolutionHint: string;
  downloadCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface HubScriptList {
  items: HubScriptSummary[];
  total: number;
  page: number;
  pageSize: number;
  tags: string[];
}

export interface HubScriptDetail extends HubScriptSummary {
  compatible: boolean;
  ir: IrDoc;
  assets: HubAssetInfo[];
}

export interface PublishHubInput {
  scriptId: string;
  hubId?: string | null;
  title: string;
  description: string;
  tags: string[];
  resolutionHint: string;
  changelog: string;
}

export interface HubAutoUpdatedItem {
  localScriptId: string;
  localScriptName: string;
  hubId: string;
  fromVersion: number;
  toVersion: number;
}

export interface HubUpdateCandidate {
  localScriptId: string;
  localScriptName: string;
  hubId: string;
  currentVersion: number;
  latestVersion: number;
  title: string;
  changelog: string;
  compatible: boolean;
  locallyModified: boolean;
  autoUpdate: boolean;
  ignored: boolean;
}

export interface HubSyncReport {
  autoUpdated: HubAutoUpdatedItem[];
  pending: HubUpdateCandidate[];
}

export interface Backend {
  /** `true` when talking to the real Rust core, `false` for the in-browser stand-in. */
  readonly native: boolean;

  listScripts(): Promise<ScriptSummary[]>;
  getScript(id: string): Promise<ScriptRecord>;
  createScript(name: string): Promise<ScriptRecord>;
  saveScript(id: string, ir: IrDoc): Promise<void>;
  renameScript(id: string, name: string): Promise<void>;
  /** Copy the saved version of a script under a new name. */
  duplicateScript(id: string, name: string): Promise<ScriptRecord>;
  /** Save a script and its template images to a file; resolves where it went, or null if cancelled. */
  exportScript(id: string): Promise<string | null>;
  /** Pick an exported file and add it as a new script; null if cancelled. */
  importScript(): Promise<ScriptRecord | null>;
  deleteScript(id: string): Promise<void>;

  getNotifyConfig(): Promise<NotifyConfig>;
  saveNotifyConfig(config: NotifyConfig): Promise<void>;
  /** Send a test message with this (possibly unsaved) config; rejects with the reason. */
  sendTestNotification(config: NotifyConfig): Promise<void>;
  getAppConfig(): Promise<AppConfig>;
  saveAppConfig(config: AppConfig): Promise<void>;
  authGetUser(): Promise<AuthUser | null>;
  authRefreshMe(): Promise<AuthUser | null>;
  authStartLogin(): Promise<LoginSession>;
  authPollLogin(sessionId: string): Promise<LoginPollResult>;
  authLogout(): Promise<void>;
  shareCreate(input: CreateShareInput): Promise<ShareReceipt>;
  sharePreview(input: string): Promise<SharePreview>;
  shareImport(input: string): Promise<ScriptRecord>;
  shareListMine(): Promise<MyShareItem[]>;
  shareDelete(code: string): Promise<void>;
  hubList(params?: { q?: string; tag?: string; sort?: 'updated' | 'popular'; page?: number; pageSize?: number }): Promise<HubScriptList>;
  hubDetail(id: string): Promise<HubScriptDetail>;
  hubListMine(): Promise<HubScriptSummary[]>;
  hubPublish(input: PublishHubInput): Promise<HubScriptSummary>;
  hubDelete(id: string): Promise<void>;
  hubImport(id: string, autoUpdate?: boolean): Promise<ScriptRecord>;
  hubSyncCheck(allowAutoApply?: boolean): Promise<HubSyncReport>;
  hubApplyUpdate(localScriptId: string): Promise<ScriptRecord>;
  scriptSetOrigin(id: string, patch: { autoUpdate?: boolean; ignoredVersion?: number | null }): Promise<ScriptSummary>;
  /** Consume the latest pending `liverguard://` deep-link URL, if any. */
  takePendingDeepLink(): Promise<string | null>;
  /** Open a path on the online web portal (e.g. `/hub`, `/me`) in the system browser. */
  openWebPage(path: string): Promise<void>;
  /** Send a test OS-level desktop notification (prompts for permission when needed). */
  sendTestSystemNotification(): Promise<void>;
  /** Cleanly stop any active run and exit the desktop process. */
  quitApp(): Promise<void>;
  validate(ir: IrDoc): Promise<Problem[]>;

  listWindows(): Promise<WindowInfo[]>;
  permissions(): Promise<PermissionInfo>;
  requestPermissions(): Promise<PermissionInfo>;
  openPermissionSettings(kind: 'accessibility' | 'screen_recording'): Promise<void>;

  /** Streams frames until the returned function is called. */
  liveStart(surface: Surface, onFrame: (frame: FramePacket) => void, onError: (message: string) => void): Promise<() => Promise<void>>;
  snapshot(): Promise<FramePacket>;
  /** Pins a user-supplied screenshot in place of a capture, so it can be boxed like a snapshot. */
  loadImage(image: Blob): Promise<FramePacket>;
  detectCandidates(seq: number, x: number, y: number): Promise<Rect[]>;
  createTemplate(seq: number, rect: Rect): Promise<Target>;
  /** Cut a smaller template out of an existing template target; `rect` is in pixels of its image. */
  refineTemplate(target: Target, rect: Rect): Promise<Target>;
  assetPng(sha: string): Promise<Blob>;

  /** `repeat` is how many times the whole graph is walked in this one run (at least 1). */
  runStart(ir: IrDoc, surface: Surface, repeat: number, onMessage: (message: RunMessage) => void, options?: RunStartOptions): Promise<string>;
  /** Stop one run when `runId` is given, or every active run when omitted. */
  runStop(runId?: string): Promise<void>;
  probe(ir: IrDoc, surface: Surface): Promise<ProbeRow[]>;
  listRuns(): Promise<RunSummary[]>;
  getRun(id: string): Promise<RunDetail>;

  /** Ask the release feed for a newer version; null when this one is the latest. Rejects when the feed cannot be reached. */
  checkUpdate(): Promise<UpdateInfo | null>;
  /** Download and install the version `checkUpdate` found, then restart the app. */
  installUpdate(onProgress?: (progress: UpdateProgress) => void): Promise<void>;
}
