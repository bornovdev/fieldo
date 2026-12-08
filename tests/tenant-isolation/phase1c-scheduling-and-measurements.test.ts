import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/server/app/app.js';
import { prisma } from '../../src/server/foundation/database/prisma.js';

describe('Phase 1C Scheduling, Concurrent Conflict Prevention, Measurements & Offline Sync', () => {
  let app: FastifyInstance;
  let ownerToken: string;
  let supToken: string;
  let tenantId: string;
  let customerId: string;
  let siteId: string;
  let rameshStaffId: string;
  const createdAppointmentIds: string[] = [];

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();

    const ownerLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'arjun@sparklecare.local', password: 'Fieldo@2026', clientType: 'WEB' },
    });
    ownerToken = ownerLogin.json().data.accessToken as string;
    tenantId = ownerLogin.json().data.activeTenant.id as string;

    const supLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'ramesh@sparklecare.local', password: 'Fieldo@2026', clientType: 'MOBILE' },
    });
    supToken = supLogin.json().data.accessToken as string;

    const cust = await prisma.customer.findFirstOrThrow({ where: { tenantId } });
    customerId = cust.id;
    const site = await prisma.customerSite.findFirstOrThrow({ where: { tenantId, customerId } });
    siteId = site.id;

    const supUser = await prisma.user.findUniqueOrThrow({ where: { email: 'ramesh@sparklecare.local' } });
    const tu = await prisma.tenantUser.findUniqueOrThrow({
      where: { tenantId_userId: { tenantId, userId: supUser.id } },
    });
    rameshStaffId = tu.id;
  });

  afterAll(async () => {
    for (const id of createdAppointmentIds) {
      await prisma.inspection.deleteMany({ where: { appointmentId: id } }).catch(() => undefined);
      await prisma.appointment.delete({ where: { id } }).catch(() => undefined);
    }
    await app.close();
    await prisma.$disconnect();
  });

  it('prevents overlapping supervisor bookings and blocks concurrent double-booking', async () => {
    const start = new Date(Date.now() + 72 * 3600_000).toISOString();
    const end = new Date(Date.now() + 73 * 3600_000).toISOString();

    const [res1, res2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: '/api/v1/appointments',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          customerId,
          siteId,
          scheduledStart: start,
          scheduledEnd: end,
          assignedSupervisorId: rameshStaffId,
          confirmImmediately: true,
        },
      }),
      app.inject({
        method: 'POST',
        url: '/api/v1/appointments',
        headers: { authorization: `Bearer ${ownerToken}` },
        payload: {
          customerId,
          siteId,
          scheduledStart: start,
          scheduledEnd: end,
          assignedSupervisorId: rameshStaffId,
          confirmImmediately: true,
        },
      }),
    ]);

    for (const res of [res1, res2]) {
      if (res.statusCode === 201) {
        createdAppointmentIds.push(res.json().data.id);
      }
    }

    const statuses = [res1.statusCode, res2.statusCode].sort();
    expect(statuses).toEqual([201, 409]);

    // Partially overlapping window (+30m..+90m) must also conflict (409)
    const partialStart = new Date(new Date(start).getTime() + 30 * 60_000).toISOString();
    const partialEnd = new Date(new Date(end).getTime() + 30 * 60_000).toISOString();
    const partialRes = await app.inject({
      method: 'POST',
      url: '/api/v1/appointments',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        customerId,
        siteId,
        scheduledStart: partialStart,
        scheduledEnd: partialEnd,
        assignedSupervisorId: rameshStaffId,
        confirmImmediately: true,
      },
    });
    if (partialRes.statusCode === 201) {
      createdAppointmentIds.push(partialRes.json().data.id);
    }
    expect(partialRes.statusCode).toBe(409);
  });

  it('calculates 12 ft x 10 ft = 120 sq_ft on backend and handles idempotent offline sync', async () => {
    const start = new Date(Date.now() + 96 * 3600_000).toISOString();
    const end = new Date(Date.now() + 97 * 3600_000).toISOString();

    const aptRes = await app.inject({
      method: 'POST',
      url: '/api/v1/appointments',
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {
        customerId,
        siteId,
        scheduledStart: start,
        scheduledEnd: end,
        assignedSupervisorId: rameshStaffId,
        confirmImmediately: true,
      },
    });
    expect(aptRes.statusCode).toBe(201);
    const aptId = aptRes.json().data.id as string;
    createdAppointmentIds.push(aptId);

    // Supervisor starts visit via /arrive
    const arriveRes = await app.inject({
      method: 'POST',
      url: `/api/v1/appointments/${aptId}/arrive`,
      headers: { authorization: `Bearer ${supToken}` },
    });
    expect(arriveRes.statusCode).toBe(200);
    const inspectionId = arriveRes.json().data.inspection.id as string;

    // Offline batch sync with clientRefIds
    const syncRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${inspectionId}/sync`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: {
        rooms: [{ clientRefId: 'offline-room-1', name: 'Master Bedroom' }],
        measurements: [
          {
            clientRefId: 'offline-meas-1',
            roomClientRefId: 'offline-room-1',
            measurementType: 'AREA',
            inputUnit: 'ft',
            length: 12,
            breadth: 10,
            capturedOffline: true,
          },
        ],
      },
    });
    expect(syncRes.statusCode).toBe(200);
    const syncedData = syncRes.json().data;
    const syncedVersion = syncedData.version as number;
    expect(syncedData.rooms).toHaveLength(1);
    expect(syncedData.measurements[0].calculatedQuantity).toBe('120');
    expect(syncedData.measurements[0].calculatedUnit).toBe('sq_ft');

    // Re-syncing identical clientRefId must not duplicate or bump version
    const resyncRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${inspectionId}/sync`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: {
        rooms: [{ clientRefId: 'offline-room-1', name: 'Master Bedroom' }],
        measurements: [
          {
            clientRefId: 'offline-meas-1',
            roomClientRefId: 'offline-room-1',
            measurementType: 'AREA',
            inputUnit: 'ft',
            length: 12,
            breadth: 10,
            capturedOffline: true,
          },
        ],
      },
    });
    expect(resyncRes.statusCode).toBe(200);
    expect(resyncRes.json().data.version).toBe(syncedVersion);
    expect(resyncRes.json().data.rooms).toHaveLength(1);
    expect(resyncRes.json().data.measurements).toHaveLength(1);

    // Apply a newer edit (length: 14 -> 140 sq_ft), then retry the old payload and confirm newer value remains
    const newerEditRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${inspectionId}/sync`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: {
        expectedVersion: syncedVersion,
        rooms: [{ clientRefId: 'offline-room-1', name: 'Master Bedroom' }],
        measurements: [
          {
            clientRefId: 'offline-meas-1',
            roomClientRefId: 'offline-room-1',
            measurementType: 'AREA',
            inputUnit: 'ft',
            length: 14,
            breadth: 10,
            capturedOffline: true,
          },
        ],
      },
    });
    expect(newerEditRes.statusCode).toBe(200);
    const newerVersion = newerEditRes.json().data.version as number;
    expect(newerEditRes.json().data.measurements[0].calculatedQuantity).toBe('140');

    // Identical measurement-only replay with length 14 leaves version unchanged
    const replayUpdatedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${inspectionId}/sync`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: {
        rooms: [{ clientRefId: 'offline-room-1', name: 'Master Bedroom' }],
        measurements: [
          {
            clientRefId: 'offline-meas-1',
            roomClientRefId: 'offline-room-1',
            measurementType: 'AREA',
            inputUnit: 'ft',
            length: 14,
            breadth: 10,
            capturedOffline: true,
          },
        ],
      },
    });
    expect(replayUpdatedRes.statusCode).toBe(200);
    expect(replayUpdatedRes.json().data.version).toBe(newerVersion);
    expect(replayUpdatedRes.json().data.measurements[0].calculatedQuantity).toBe('140');

    const staleRetryRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${inspectionId}/sync`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: {
        expectedVersion: syncedVersion,
        rooms: [{ clientRefId: 'offline-room-1', name: 'Master Bedroom' }],
        measurements: [
          {
            clientRefId: 'offline-meas-1',
            roomClientRefId: 'offline-room-1',
            measurementType: 'AREA',
            inputUnit: 'ft',
            length: 12,
            breadth: 10,
            capturedOffline: true,
          },
        ],
      },
    });
    expect(staleRetryRes.statusCode).toBe(409);

    const persistedRes = await app.inject({
      method: 'GET',
      url: `/api/v1/inspections/${inspectionId}`,
      headers: { authorization: `Bearer ${supToken}` },
    });
    expect(persistedRes.statusCode).toBe(200);
    expect(persistedRes.json().data.rooms).toHaveLength(1);
    expect(persistedRes.json().data.measurements).toHaveLength(1);
    expect(persistedRes.json().data.measurements[0].calculatedQuantity).toBe('140');

    // Stale edit reusing existing clientRefId with modified dimensions must return 409 OFFLINE_SYNC_CONFLICT
    const staleEditRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${inspectionId}/sync`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: {
        expectedVersion: 1,
        rooms: [{ clientRefId: 'offline-room-1', name: 'Master Bedroom' }],
        measurements: [
          {
            clientRefId: 'offline-meas-1',
            roomClientRefId: 'offline-room-1',
            measurementType: 'AREA',
            inputUnit: 'ft',
            length: 99,
            breadth: 10,
            capturedOffline: true,
          },
        ],
      },
    });
    expect(staleEditRes.statusCode).toBe(409);
    expect(staleEditRes.json().error.code).toBe('OFFLINE_SYNC_CONFLICT');

    // Measurement-only stale retry (rooms: []) with matching roomClientRefId must succeed as idempotent replay
    const measOnlyStaleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/inspections/${inspectionId}/sync`,
      headers: { authorization: `Bearer ${supToken}` },
      payload: {
        expectedVersion: 1,
        rooms: [],
        measurements: [
          {
            clientRefId: 'offline-meas-1',
            roomClientRefId: 'offline-room-1',
            measurementType: 'AREA',
            inputUnit: 'ft',
            length: 12,
            breadth: 10,
            capturedOffline: true,
          },
        ],
      },
    });
    expect(measOnlyStaleRes.statusCode).toBe(200);
    expect(measOnlyStaleRes.json().data.measurements).toHaveLength(1);
  });
});
