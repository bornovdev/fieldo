import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { getEnv } from '../config/env.js';

export interface AccessTokenClaims {
  sub: string;
  sid: string;
  tid: string | null;
  role: string | null;
  platformRole: 'PLATFORM_ADMIN' | 'PLATFORM_SUPPORT' | null;
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function hashOpaqueToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function signAccessToken(claims: AccessTokenClaims): Promise<string> {
  const env = getEnv();
  const secret = new TextEncoder().encode(env.JWT_ACCESS_SECRET);
  return new SignJWT({
    sid: claims.sid,
    tid: claims.tid,
    role: claims.role,
    platformRole: claims.platformRole,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuedAt()
    .setExpirationTime(`${env.JWT_ACCESS_TTL_SECONDS}s`)
    .sign(secret);
}

export async function verifyAccessToken(token: string): Promise<AccessTokenClaims> {
  const env = getEnv();
  const secret = new TextEncoder().encode(env.JWT_ACCESS_SECRET);
  const { payload } = await jwtVerify(token, secret, { algorithms: ['HS256'] });
  if (!payload.sub || typeof payload.sid !== 'string') {
    throw new Error('Invalid access token claims');
  }
  return {
    sub: payload.sub,
    sid: payload.sid,
    tid: typeof payload.tid === 'string' ? payload.tid : null,
    role: typeof payload.role === 'string' ? payload.role : null,
    platformRole:
      payload.platformRole === 'PLATFORM_ADMIN' || payload.platformRole === 'PLATFORM_SUPPORT'
        ? payload.platformRole
        : null,
  };
}
