export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: unknown;
  retryable?: boolean;
  requestId?: string;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly requestId?: string;

  constructor(status: number, payload: ApiErrorPayload) {
    super(payload.message);
    this.status = status;
    this.code = payload.code;
    this.details = payload.details;
    this.requestId = payload.requestId;
  }
}

export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? '/api/v1' : 'http://localhost:4000/api/v1');

let accessTokenMemory: string | null = null;
let authGeneration = 0;
let refreshPromise: Promise<string | null> | null = null;
let refreshPromiseGen = -1;

interface TokenIdentity {
  sub: string | null;
  tid: string | null;
}

function parseTokenIdentity(token: string | null): TokenIdentity {
  if (!token) return { sub: null, tid: null };
  try {
    const parts = token.split('.');
    if (parts.length < 2) return { sub: null, tid: null };
    const payload = JSON.parse(atob(parts[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as {
      sub?: string;
      tid?: string | null;
    };
    return { sub: payload.sub ?? null, tid: payload.tid ?? null };
  } catch {
    return { sub: null, tid: null };
  }
}

export function bumpAuthGeneration(): number {
  authGeneration += 1;
  refreshPromise = null;
  refreshPromiseGen = -1;
  return authGeneration;
}

export function getAuthGeneration(): number {
  return authGeneration;
}

export function setAccessToken(token: string | null): void {
  accessTokenMemory = token;
}

export function getAccessToken(): string | null {
  return accessTokenMemory;
}

async function refreshAccessToken(): Promise<string | null> {
  const startGen = authGeneration;
  if (!refreshPromise || refreshPromiseGen !== startGen) {
    refreshPromiseGen = startGen;
    refreshPromise = (async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) {
            if (authGeneration === startGen) {
              accessTokenMemory = null;
            }
            return null;
          }
          const errPayload = await res.json().catch(() => null);
          throw new ApiError(
            res.status,
            errPayload?.error ?? {
              code: 'REFRESH_UNAVAILABLE',
              message: `Session refresh failed with status ${res.status}`,
            },
          );
        }
        const json = (await res.json()) as { data: { accessToken: string } };
        if (authGeneration === startGen) {
          accessTokenMemory = json.data.accessToken;
        }
        return json.data.accessToken;
      } catch (err) {
        if (err instanceof ApiError) throw err;
        throw new ApiError(0, {
          code: 'NETWORK_ERROR',
          message: 'Unable to reach Fieldo API during session refresh',
        });
      } finally {
        if (refreshPromiseGen === startGen) {
          refreshPromise = null;
          refreshPromiseGen = -1;
        }
      }
    })();
  }
  return refreshPromise;
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  idempotencyKey?: string;
  skipAuthRetry?: boolean;
  responseType?: 'json' | 'text';
}

export async function apiRequestWithMeta<
  T,
  M = { requestId?: string; nextCursor?: string | null; hasMore?: boolean },
>(path: string, options: ApiRequestOptions = {}): Promise<{ data: T; meta: M }> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const requestGen = authGeneration;
  const sentToken = accessTokenMemory;
  const sentIdentity = parseTokenIdentity(sentToken);
  if (sentToken) {
    headers['Authorization'] = `Bearer ${sentToken}`;
  }
  if (options.idempotencyKey) {
    headers['Idempotency-Key'] = options.idempotencyKey;
  }

  const exec = async () =>
    fetch(`${API_BASE_URL}${path}`, {
      method,
      credentials: 'include',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

  let res = await exec();

  if (res.status === 401 && !options.skipAuthRetry && !path.startsWith('/auth/') && authGeneration === requestGen) {
    const currentToken = accessTokenMemory;
    const currentIdentity = parseTokenIdentity(currentToken);
    if (
      currentToken &&
      currentToken !== sentToken &&
      currentIdentity.sub === sentIdentity.sub &&
      currentIdentity.tid === sentIdentity.tid
    ) {
      headers['Authorization'] = `Bearer ${currentToken}`;
      res = await exec();
    } else {
      const newToken = await refreshAccessToken();
      if (newToken && authGeneration === requestGen) {
        const newIdentity = parseTokenIdentity(newToken);
        if (
          sentIdentity.sub === null ||
          (newIdentity.sub === sentIdentity.sub && newIdentity.tid === sentIdentity.tid)
        ) {
          headers['Authorization'] = `Bearer ${newToken}`;
          res = await exec();
        }
      }
    }
  }

  if (options.responseType === 'text') {
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      const errPayload: ApiErrorPayload = errJson?.error ?? {
        code: 'HTTP_ERROR',
        message: `Request failed with status ${res.status}`,
      };
      throw new ApiError(res.status, errPayload);
    }
    const text = await res.text();
    return { data: text as unknown as T, meta: {} as M };
  }

  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    const errPayload: ApiErrorPayload = payload?.error ?? {
      code: 'HTTP_ERROR',
      message: `Request failed with status ${res.status}`,
    };
    throw new ApiError(res.status, errPayload);
  }

  return { data: payload.data as T, meta: (payload.meta ?? {}) as M };
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const res = await apiRequestWithMeta<T>(path, options);
  return res.data;
}
