import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, apiRequest, bumpAuthGeneration, getAuthGeneration, setAccessToken } from '@/api/client';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  platformRole: 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT' | null;
}

export interface ActiveTenant {
  id: string;
  name: string;
  slug: string;
  currency: string;
  timezone: string;
  roleCode: string;
  roleName: string;
}

export interface AuthState {
  user: AuthUser | null;
  activeTenant: ActiveTenant | null;
  permissions: string[];
  loading: boolean;
  sessionError: string | null;
}

interface LoginResponse {
  accessToken: string;
  user: AuthUser;
  activeTenant: ActiveTenant | null;
  permissions: string[];
}

interface AuthContextValue extends AuthState {
  login: (email: string, password: string, tenantSlug?: string) => Promise<void>;
  logout: () => Promise<void>;
  retrySessionCheck: () => Promise<void>;
  hasPermission: (code: string) => boolean;
  isPlatformAdmin: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const logoutPromiseRef = useRef<Promise<void> | null>(null);
  const [state, setState] = useState<AuthState>({
    user: null,
    activeTenant: null,
    permissions: [],
    loading: true,
    sessionError: null,
  });

  const restoreSession = useCallback(async () => {
    if (logoutPromiseRef.current) return;
    const gen = bumpAuthGeneration();
    setState((prev) => ({ ...prev, loading: true, sessionError: null }));
    try {
      const refreshed = await apiRequest<{ accessToken: string }>('/auth/refresh', {
        method: 'POST',
        body: {},
        skipAuthRetry: true,
      });
      if (getAuthGeneration() !== gen) return;
      setAccessToken(refreshed.accessToken);
      const me = await apiRequest<{
        user: AuthUser;
        activeTenant: ActiveTenant | null;
        permissions: string[];
      }>('/me');
      if (getAuthGeneration() !== gen) return;
      setState({
        user: me.user,
        activeTenant: me.activeTenant,
        permissions: me.permissions,
        loading: false,
        sessionError: null,
      });
    } catch (err) {
      if (getAuthGeneration() !== gen) return;
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setAccessToken(null);
        setState({ user: null, activeTenant: null, permissions: [], loading: false, sessionError: null });
      } else {
        setState((prev) => ({
          ...prev,
          loading: false,
          sessionError: err instanceof Error ? err.message : 'Unable to verify session',
        }));
      }
    }
  }, []);

  useEffect(() => {
    void restoreSession();
  }, [restoreSession]);

  const login = useCallback(
    async (email: string, password: string, tenantSlug?: string) => {
      const gen = bumpAuthGeneration();
      await queryClient.cancelQueries();
      queryClient.clear();
      const res = await apiRequest<LoginResponse>('/auth/login', {
        method: 'POST',
        body: { email, password, tenantSlug, clientType: 'WEB' },
        skipAuthRetry: true,
      });
      if (getAuthGeneration() !== gen) return;
      setAccessToken(res.accessToken);
      setState({
        user: res.user,
        activeTenant: res.activeTenant,
        permissions: res.permissions,
        loading: false,
        sessionError: null,
      });
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    if (logoutPromiseRef.current) {
      return logoutPromiseRef.current;
    }
    const promise = (async () => {
      let logoutFailedMessage: string | null = null;
      try {
        await Promise.race([
          apiRequest('/auth/logout', { method: 'POST', skipAuthRetry: true }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Server sign-out timed out')), 5000),
          ),
        ]);
      } catch (err) {
        logoutFailedMessage =
          err instanceof Error
            ? `Signed out locally, but server sign-out failed: ${err.message}`
            : 'Signed out locally, but server sign-out did not complete.';
      } finally {
        bumpAuthGeneration();
        await queryClient.cancelQueries();
        queryClient.clear();
        setAccessToken(null);
        setState({
          user: null,
          activeTenant: null,
          permissions: [],
          loading: false,
          sessionError: logoutFailedMessage,
        });
        logoutPromiseRef.current = null;
      }
    })();
    logoutPromiseRef.current = promise;
    return promise;
  }, [queryClient]);

  const hasPermission = useCallback(
    (code: string) => state.permissions.includes(code),
    [state.permissions],
  );

  const isPlatformAdmin =
    state.user?.platformRole === 'PLATFORM_ADMIN' || state.user?.platformRole === 'PLATFORM_SUPPORT';

  return (
    <AuthContext.Provider
      value={{ ...state, login, logout, retrySessionCheck: restoreSession, hasPermission, isPlatformAdmin }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
