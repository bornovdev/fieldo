import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import { getEnv } from '../foundation/config/env.js';
import { logger } from '../foundation/observability/logger.js';
import { globalErrorHandler } from './middleware/error-handler.js';
import { registerAllRoutes } from './routes.js';

export async function buildApp(): Promise<FastifyInstance> {
  const env = getEnv();

  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
    requestIdHeader: 'x-request-id',
    trustProxy: true,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler(globalErrorHandler);

  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  const allowedOrigins = env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  await app.register(cors, {
    origin: allowedOrigins.length > 0 ? allowedOrigins : false,
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Client-Type', 'X-Request-Id'],
  });

  await app.register(cookie);

  await app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
  });

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Fieldo API',
        description: 'Multi-Tenant Service Management SaaS API serving Web & Mobile clients',
        version: '0.1.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
          },
          refreshCookieAuth: {
            type: 'apiKey',
            in: 'cookie',
            name: 'fieldo_refresh_token',
          },
        },
      },
    },
    transform: (args) => {
      const transformed = jsonSchemaTransform(args);
      const normalizeSchema = (node: unknown): unknown => {
        if (!node || typeof node !== 'object') return node;
        if (Array.isArray(node)) return node.map(normalizeSchema);
        const obj = { ...(node as Record<string, unknown>) };
        if (obj.exclusiveMinimum === true && typeof obj.minimum === 'number') {
          obj.exclusiveMinimum = obj.minimum;
          delete obj.minimum;
        }
        if (obj.exclusiveMaximum === true && typeof obj.maximum === 'number') {
          obj.exclusiveMaximum = obj.maximum;
          delete obj.maximum;
        }
        if (
          (obj.nullable === true || (Array.isArray(obj.type) && obj.type.includes('null'))) &&
          Array.isArray(obj.enum) &&
          !obj.enum.includes(null)
        ) {
          obj.enum = [...obj.enum, null];
        }
        for (const key of Object.keys(obj)) {
          obj[key] = normalizeSchema(obj[key]);
        }
        return obj;
      };
      const normalized = normalizeSchema(transformed.schema) as Record<string, unknown>;
      const produces = (args.schema as { produces?: string[] } | undefined)?.produces;
      const resp = normalized?.response as Record<string, unknown> | undefined;
      if (produces && resp && resp['200'] && typeof resp['200'] === 'object') {
        const r200 = resp['200'] as Record<string, unknown>;
        if (produces.length === 1 && produces[0] === 'text/html') {
          resp['200'] = {
            description: (r200.description as string | undefined) ?? 'Printable HTML document',
            content: { 'text/html': { schema: { type: 'string' } } },
          };
        } else if (produces.includes('text/csv') && Array.isArray(r200.anyOf)) {
          const jsonSchema = r200.anyOf.find((s: Record<string, unknown>) => s.type === 'object');
          const csvSchema = r200.anyOf.find((s: Record<string, unknown>) => s.type === 'string') ?? { type: 'string' };
          resp['200'] = {
            description: 'Report payload as JSON or CSV depending on format query parameter',
            content: {
              ...(jsonSchema ? { 'application/json': { schema: jsonSchema } } : {}),
              'text/csv': { schema: csvSchema },
            },
          };
        }
      }
      return {
        ...transformed,
        schema: normalized as typeof transformed.schema,
      };
    },
    transformObject: (documentObject) => {
      if ('openapiObject' in documentObject) {
        const refreshOp = documentObject.openapiObject.paths?.['/api/v1/auth/refresh']?.post;
        if (refreshOp?.requestBody && 'required' in refreshOp.requestBody) {
          refreshOp.requestBody.required = false;
        }
        return documentObject.openapiObject;
      }
      return documentObject.swaggerObject;
    },
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
  });

  app.get('/openapi.json', async () => app.swagger());

  await registerAllRoutes(app);

  const clientDistDir = path.resolve(process.cwd(), 'dist/client');
  if (fs.existsSync(path.join(clientDistDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: clientDistDir,
      wildcard: false,
    });
    app.setNotFoundHandler((request, reply) => {
      const url = request.raw.url ?? '';
      if (
        request.method === 'GET' &&
        !url.startsWith('/api/') &&
        !url.startsWith('/health/') &&
        !url.startsWith('/docs') &&
        url !== '/openapi.json'
      ) {
        return reply.sendFile('index.html');
      }
      return reply.status(404).send({
        error: { code: 'NOT_FOUND', message: `Route ${request.method} ${url} not found` },
        meta: { requestId: request.id },
      });
    });
  }

  return app;
}
