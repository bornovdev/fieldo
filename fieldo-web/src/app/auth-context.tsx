import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiRequest, setAccessToken } from '@/api/client';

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
}

interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
  activeTenant: ActiveTenant | null;
  permissions: string[];
}

interface AuthContextValue extends AuthState {
  login: (email: string, password: string, tenantSlug?: string) => Promise<void>;
  logout: () => Promise<void>;
  hasPermission: (code: string) => boolean;
  isPlatformAdmin: boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    activeTenant: null,
    permissions: [],
    loading: true,
  });

  const restoreSession = useCallback(async () => {
    try {
      const refreshed = await apiRequest<{ accessToken: string }>('/auth/refresh', {
        method: 'POST',
        body: {},
        skipAuthRetry: true,
      });
      setAccessToken(refreshed.accessToken);
      const me = await apiRequest<{
        user: AuthUser;
        activeTenant: ActiveTenant | null;
        permissions: string[];
      }>('/me');
      setState({
        user: me.user,
        activeTenant: me.activeTenant,
        permissions: me.permissions,
        loading: false,
      });
    } catch {
      setAccessToken(null);
      setState({ user: null, activeTenant: null, permissions: [], loading: false });
    }
  }, []);

  useEffect(() => {
    void restoreSession();
  }, [restoreSession]);

  const login = useCallback(async (email: string, password: string, tenantSlug?: string) => {
    const res = await apiRequest<LoginResponse>('/auth/login', {
      method: 'POST',
      body: { email, password, tenantSlug, clientType: 'WEB' },
      skipAuthRetry: true,
    });
    setAccessToken(res.accessToken);
    setState({
      user: res.user,
      activeTenant: res.activeTenant,
      permissions: res.permissions,
      loading: false,
    });
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } finally {
      setAccessToken(null);
      setState({ user: null, activeTenant: null, permissions: [], loading: false });
    }
  }, []);

  const hasPermission = useCallback(
    (code: string) => state.permissions.includes(code),
    [state.permissions],
  );

  const isPlatformAdmin =
    state.user?.platformRole === 'PLATFORM_ADMIN' || state.user?.platformRole === 'PLATFORM_SUPPORT';

  return (
    <AuthContext.Provider value={{ ...state, login, logout, hasPermission, isPlatformAdmin }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
