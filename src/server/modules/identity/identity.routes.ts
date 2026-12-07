import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authenticateRequest, requirePrincipal } from '../../app/middleware/authentication.js';
import { getEnv } from '../../foundation/config/env.js';
import { UnauthorizedError } from '../../foundation/errors/app-error.js';
import {
  completePasswordReset,
  getMeProfile,
  loginUser,
  logoutByRefreshToken,
  logoutSession,
  refreshSession,
  registerDevicePushToken,
  requestPasswordReset,
} from './identity.service.js';

export async function registerIdentityRoutes(app: FastifyInstance): Promise<void> {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const env = getEnv();

  r.post(
    '/auth/login',
    {
      schema: {
        tags: ['Auth'],
        summary: 'Authenticate user (Web or Mobile)',
        body: z.object({
          email: z.string().email(),
          password: z.string().min(1),
          tenantSlug: z.string().optional(),
          clientType: z.enum(['WEB', 'MOBILE']).default('WEB'),
          deviceId: z.string().max(128).optional(),
          deviceName: z.string().max(128).optional(),
        }),
        response: {
          200: z.object({
            data: z.object({
              accessToken: z.string(),
              refreshToken: z.string().optional().describe('Returned for MOBILE clients; WEB clients receive HttpOnly cookie fieldo_refresh_token'),
              expiresInSeconds: z.number().int(),
              user: z.object({
                id: z.string().uuid(),
                email: z.string().email(),
                fullName: z.string(),
                platformRole: z.enum(['PLATFORM_ADMIN', 'PLATFORM_SUPPORT']).nullable(),
              }),
              activeTenant: z
                .object({
                  id: z.string().uuid(),
                  name: z.string(),
                  slug: z.string(),
                  currency: z.string(),
                  timezone: z.string(),
                  roleCode: z.string(),
                  roleName: z.string(),
                })
                .nullable(),
              permissions: z.array(z.string()),
            }),
            meta: z.object({ requestId: z.string() }),
          }),
        },
      },
    },
    async (request, reply) => {
      const result = await loginUser({
        ...request.body,
        ipAddress: request.ip,
        userAgent: request.headers['user-agent'],
      });

      if (request.body.clientType === 'WEB') {
        reply.setCookie('fieldo_refresh_token', result.refreshToken, {
          httpOnly: true,
          secure: env.COOKIE_SECURE,
          sameSite: 'lax',
          path: '/api/v1/auth',
          maxAge: env.JWT_REFRESH_TTL_SECONDS,
        });
        const { refreshToken: _omitted, ...webResult } = result;
        return reply.status(200).send({
          data: webResult,
          meta: { requestId: request.id },
        });
      }

      return reply.status(200).send({
        data: result,
        meta: { requestId: request.id },
      });
    },
  );

  r.post(
    '/auth/refresh',
    {
      schema: {
        tags: ['Auth'],
        summary: 'Rotate refresh token and issue new access token',
        description:
          'Browser clients authenticate via the HttpOnly `fieldo_refresh_token` cookie (`refreshCookieAuth`) with an empty body or `{}`. Mobile clients pass `refreshToken` in the JSON body.',
        security: [{ refreshCookieAuth: [] }, {}],
        body: z
          .object({
            refreshToken: z.string().min(10).optional(),
          })
          .optional(),
        response: {
          200: z.object({
            data: z.object({
              accessToken: z.string(),
              refreshToken: z.string().optional().describe('Returned for MOBILE clients; WEB clients receive rotated HttpOnly cookie fieldo_refresh_token'),
              expiresInSeconds: z.number().int(),
            }),
            meta: z.object({ requestId: z.string() }),
          }),
        },
      },
    },
    async (request, reply) => {
      const tokenFromBody = request.body?.refreshToken;
      const tokenFromCookie = request.cookies?.fieldo_refresh_token;
      const token = tokenFromBody ?? tokenFromCookie;

      if (!token) {
        throw new UnauthorizedError('Refresh token is required', 'MISSING_REFRESH_TOKEN');
      }

      const rotated = await refreshSession(token, request.ip);
      if (!tokenFromBody && tokenFromCookie) {
        reply.setCookie('fieldo_refresh_token', rotated.refreshToken, {
          httpOnly: true,
          secure: env.COOKIE_SECURE,
          sameSite: 'lax',
          path: '/api/v1/auth',
          maxAge: env.JWT_REFRESH_TTL_SECONDS,
        });
        const { refreshToken: _omitted, ...webRotated } = rotated;
        return reply.status(200).send({
          data: webRotated,
          meta: { requestId: request.id },
        });
      }

      return reply.status(200).send({
        data: rotated,
        meta: { requestId: request.id },
      });
    },
  );

  r.post(
    '/auth/logout',
    {
      schema: {
        tags: ['Auth'],
        summary: 'Revoke current session (Bearer token or web refresh cookie)',
        security: [{ bearerAuth: [] }, { refreshCookieAuth: [] }],
      },
    },
    async (request, reply) => {
      const authHeader = request.headers.authorization;
      const cookieToken = request.cookies?.fieldo_refresh_token;

      if (authHeader && /^Bearer\s+/i.test(authHeader)) {
        let authed = false;
        try {
          await authenticateRequest(request, reply);
          authed = true;
        } catch (err) {
          if (err instanceof UnauthorizedError && cookieToken) {
            await logoutByRefreshToken(cookieToken);
          } else {
            throw err;
          }
        }
        if (authed) {
          const principal = requirePrincipal(request);
          await logoutSession(principal);
        }
      } else if (cookieToken) {
        await logoutByRefreshToken(cookieToken);
      } else {
        return reply.status(401).send({
          error: {
            code: 'MISSING_SESSION_CREDENTIAL',
            message: 'Bearer token or refresh cookie is required to log out',
            details: null,
            retryable: false,
            requestId: request.id,
          },
        });
      }

      reply.clearCookie('fieldo_refresh_token', { path: '/api/v1/auth' });
      return reply.status(200).send({ data: { loggedOut: true }, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/auth/forgot-password',
    {
      schema: {
        tags: ['Auth'],
        summary: 'Request password reset',
        body: z.object({ email: z.string().email() }),
      },
    },
    async (request, reply) => {
      await requestPasswordReset(request.body.email);
      return reply.status(200).send({
        data: { message: 'If an account matches that email, a password reset request has been recorded.' },
        meta: { requestId: request.id },
      });
    },
  );

  r.post(
    '/auth/reset-password',
    {
      schema: {
        tags: ['Auth'],
        summary: 'Complete password reset and revoke active sessions',
        body: z.object({
          token: z.string().min(10),
          newPassword: z.string().min(8),
        }),
      },
    },
    async (request, reply) => {
      await completePasswordReset(request.body.token, request.body.newPassword);
      return reply.status(200).send({
        data: { passwordReset: true },
        meta: { requestId: request.id },
      });
    },
  );

  r.get(
    '/me',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Auth'],
        summary: 'Current authenticated user, active tenant, and resolved permissions',
        security: [{ bearerAuth: [] }],
        response: {
          200: z.object({
            data: z.object({
              user: z.object({
                id: z.string().uuid(),
                email: z.string().email(),
                fullName: z.string(),
                phone: z.string().nullable(),
                platformRole: z.enum(['PLATFORM_ADMIN', 'PLATFORM_SUPPORT']).nullable(),
              }),
              activeTenant: z
                .object({
                  id: z.string().uuid(),
                  name: z.string(),
                  slug: z.string(),
                  currency: z.string(),
                  timezone: z.string(),
                  roleCode: z.string(),
                  roleName: z.string(),
                })
                .nullable(),
              memberships: z.array(
                z.object({
                  tenantId: z.string().uuid(),
                  tenantName: z.string(),
                  tenantSlug: z.string(),
                  roleCode: z.string(),
                }),
              ),
              permissions: z.array(z.string()),
            }),
            meta: z.object({ requestId: z.string() }),
          }),
        },
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      const profile = await getMeProfile(principal);
      return reply.status(200).send({ data: profile, meta: { requestId: request.id } });
    },
  );

  r.post(
    '/devices/register',
    {
      preHandler: authenticateRequest,
      schema: {
        tags: ['Mobile'],
        summary: 'Register push notification token for mobile/web client',
        security: [{ bearerAuth: [] }],
        body: z.object({
          platform: z.enum(['ANDROID', 'IOS', 'WEB']),
          token: z.string().min(10),
        }),
      },
    },
    async (request, reply) => {
      const principal = requirePrincipal(request);
      await registerDevicePushToken(principal, request.body.platform, request.body.token);
      return reply.status(200).send({ data: { registered: true }, meta: { requestId: request.id } });
    },
  );
}
