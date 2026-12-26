import { create } from 'zustand';
import { backend } from '@/api';
import type { AuthUser } from '@/api/types';
import { useUi } from './ui';

interface AuthState {
  user: AuthUser | null;
  ready: boolean;
  loggingIn: boolean;
  error: string | null;
  init: () => Promise<void>;
  refresh: () => Promise<AuthUser | null>;
  startLogin: () => Promise<AuthUser | null>;
  cancelLogin: () => void;
  logout: () => Promise<void>;
  clearLocal: () => void;
}

let activeLoginToken = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const useAuth = create<AuthState>((set, get) => ({
  user: null,
  ready: false,
  loggingIn: false,
  error: null,

  async init() {
    if (get().ready) return;
    try {
      const cached = await backend.authGetUser();
      set({ user: cached, ready: true });
      if (cached) {
        // Silently verify token and slide the 3-day TTL when backend is reachable.
        void backend
          .authRefreshMe()
          .then((fresh) => set({ user: fresh }))
          .catch(() => {
            // Keep cached profile when offline so Local-First experience stays smooth.
          });
      }
    } catch {
      set({ user: null, ready: true });
    }
  },

  async refresh() {
    try {
      const fresh = await backend.authRefreshMe();
      set({ user: fresh, error: null });
      return fresh;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      set({ error: msg });
      return get().user;
    }
  },

  async startLogin() {
    const myToken = ++activeLoginToken;
    set({ loggingIn: true, error: null });
    try {
      const session = await backend.authStartLogin();
      useUi.getState().notify('已打开浏览器，请在 Casdoor 页面完成登录…');
      const deadline = Date.now() + Math.max(session.expiresInSeconds, 60) * 1000;

      while (Date.now() < deadline) {
        if (activeLoginToken !== myToken) {
          return null;
        }
        await sleep(1500);
        if (activeLoginToken !== myToken) {
          return null;
        }
        const poll = await backend.authPollLogin(session.sessionId);
        if (poll.status === 'SUCCESS' && poll.user) {
          set({ user: poll.user, loggingIn: false, error: null });
          const label = poll.user.displayName || poll.user.username;
          useUi.getState().notify(`欢迎回来，${label}`);
          return poll.user;
        }
        if (poll.status === 'EXPIRED') {
          throw new Error('登录会话已过期，请重试');
        }
      }
      throw new Error('等待登录超时，请重试');
    } catch (e) {
      if (activeLoginToken !== myToken) return null;
      const msg = e instanceof Error ? e.message : String(e);
      set({ loggingIn: false, error: msg });
      useUi.getState().notify(`登录失败：${msg}`);
      return null;
    }
  },

  cancelLogin() {
    activeLoginToken += 1;
    set({ loggingIn: false });
  },

  async logout() {
    activeLoginToken += 1;
    try {
      await backend.authLogout();
    } finally {
      set({ user: null, loggingIn: false, error: null });
      useUi.getState().notify('已退出登录');
    }
  },

  clearLocal() {
    set({ user: null });
  },
}));
