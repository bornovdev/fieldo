# Fieldo API

Fieldo Multi-Tenant Service Management SaaS backend modular monolith serving both `fieldo-web` and future mobile clients.

## Stack
- Node.js + TypeScript + Fastify + Zod + OpenAPI 3.1 (`/docs`, `/openapi.json`)
- PostgreSQL + Prisma ORM + Row-Level Security (`fieldo_tenant_user`)
- Argon2id password hashing + JWT access tokens + rotating refresh tokens

## Scripts
- `npm run dev` — Start development server on `PORT` (default `4000`)
- `npm run typecheck` — TypeScript check
- `npm run build` — Compile to `dist/`
- `npm test` — Run unit + tenant-isolation tests
- `npm run prisma:migrate` — Run database migrations
- `npm run prisma:seed` — Seed baseline roles, permissions, Platform Admin, and demo tenant
- `npm run openapi:export` — Export `openapi.json`
