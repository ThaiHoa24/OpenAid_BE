import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import request from 'supertest';

// No fallback to DATABASE_URL: this suite writes only to an explicit test database.
const testUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testUrl)(
  'PostgreSQL UUID schema and API compatibility',
  () => {
    const runId = randomUUID();
    const emails = [
      `api-${runId}@example.test`,
      `Legacy-${runId}@Example.test`,
      `race-${runId}@example.test`,
    ];
    const password = 'SyntheticPassword123!';
    let prisma: PrismaClient;
    let app: INestApplication;
    let verifiedDatabase = false;
    let token: string;
    let legacyId: string;

    beforeAll(async () => {
      const parsed = new URL(testUrl!);
      const name = decodeURIComponent(parsed.pathname.slice(1));
      if (!/^(openaid_test|openaid_sync_test_[a-f0-9]{12})$/.test(name)) {
        throw new Error(
          'TEST_DATABASE_URL must target openaid_test or an isolated openaid_sync_test_<12 hex> database',
        );
      }
      process.env.DATABASE_URL = testUrl;
      process.env.NODE_ENV = 'test';
      process.env.JWT_SECRET = 'postgres-compatibility-synthetic-secret';
      prisma = new PrismaClient({ datasources: { db: { url: testUrl } } });
      const [database] = await prisma.$queryRaw<
        { name: string }[]
      >`SELECT current_database() AS name`;
      expect(database.name).toBe(name);
      verifiedDatabase = true;

      const { AppModule } = await import('../dist/app.module.js');
      const { configureApplication } = await import('../dist/bootstrap.js');
      const { PrismaService } =
        await import('../dist/database/prisma.service.js');
      const fixture = await Test.createTestingModule({
        imports: [AppModule],
      }).compile();
      app = fixture.createNestApplication();
      app.useLogger(false);
      configureApplication(app, false);
      await app.init();
      const [applicationDatabase] = await app.get(PrismaService).$queryRaw<
        { name: string }[]
      >`SELECT current_database() AS name`;
      expect(applicationDatabase.name).toBe(name);

      const user = await prisma.user.create({
        data: {
          email: emails[1],
          fullName: 'Legacy Donor',
          passwordHash: await bcrypt.hash(password, 10),
        },
      });
      legacyId = user.id;
      token = app.get(JwtService).sign({ sub: user.id, systemRole: 'USER' });
    }, 30000);

    afterAll(async () => {
      try {
        if (verifiedDatabase)
          await prisma.user.deleteMany({ where: { email: { in: emails } } });
      } finally {
        await app?.close();
        await prisma?.$disconnect();
      }
    });

    it('creates one trip with composite event keys when the same load is submitted twice', async () => {
      const eventId = randomUUID();
      const organizationId = randomUUID();
      const itemTypeId = randomUUID();
      const unitId = randomUUID();
      const batchId = randomUUID();
      const volunteers = [0, 1, 2].map((i) => ({
        userId: randomUUID(),
        applicationId: randomUUID(),
        role: i === 1 ? 'LEADER' : 'MEMBER',
      }));
      await prisma.$transaction(async (tx) => {
        await tx.organization.create({
          data: {
            id: organizationId,
            createdById: legacyId,
            code: runId,
            name: 'Trip test',
            email: emails[1],
            status: 'APPROVED',
            members: { create: { userId: legacyId, role: 'ORGANIZER' } },
          },
        });
        await tx.event.create({
          data: {
            id: eventId,
            organizationId,
            createdById: legacyId,
            title: 'Trip test',
            status: 'PUBLISHED',
            startDate: new Date(),
            contactName: 'Organizer',
            location: 'Da Nang',
          },
        });
        const role = await tx.volunteerRole.create({
          data: { eventId, name: 'Distribution', quantity: 3 },
        });
        await tx.user.createMany({
          data: volunteers.map(({ userId }) => ({
            id: userId,
            fullName: 'Volunteer',
            email: `${userId}@example.test`,
            passwordHash: 'unused',
          })),
        });
        await tx.volunteerApplication.createMany({
          data: volunteers.map(({ userId, applicationId }) => ({
            id: applicationId,
            eventId,
            userId,
            volunteerRoleId: role.id,
            status: 'APPROVED',
          })),
        });
        await tx.itemType.create({
          data: { id: itemTypeId, code: runId, name: 'Rice', category: 'Food' },
        });
        await tx.unit.create({
          data: { id: unitId, code: runId.slice(0, 24), name: 'Kilogram' },
        });
        const inventory = await tx.inventory.create({
          data: {
            eventId,
            itemTypeId,
            unitId,
            receivedQuantity: 100,
            reservedQuantity: 100,
          },
        });
        await tx.batch.create({
          data: {
            id: batchId,
            batchCode: runId,
            eventId,
            itemTypeId,
            unitId,
            createdById: legacyId,
            inventoryId: inventory.id,
            quantity: 100,
            status: 'READY',
          },
        });
      });

      try {
        const submit = () =>
          request(app.getHttpServer())
            .post('/api/trips')
            .set('Authorization', `Bearer ${token}`)
            .send({
              eventId,
              batchIds: [batchId],
              vehicle: 'Truck',
              departurePoint: 'Warehouse',
              departureDate: new Date().toISOString(),
              volunteers: volunteers.map(({ applicationId, role }) => ({
                applicationId,
                role,
              })),
              points: [
                { position: 1, name: 'Thạch Bồ', location: 'Hòa Phong' },
                { position: 2, name: 'Cẩm Toại', location: 'Hòa Phong' },
              ],
            });
        const responses = await Promise.all([submit(), submit()]);
        expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
        // The second submission can see an already assigned batch or lose the race to claim it.
        expect([400, 409]).toContain(
          responses.find((r) => r.status !== 201)?.status,
        );
        const trip = responses.find((r) => r.status === 201)!.body.data;
        expect(trip).toMatchObject({
          eventId,
          status: 'SCHEDULED',
          batches: [{ eventId, batchId }],
          points: [{ position: 1 }, { position: 2 }],
        });
        expect(trip.volunteers).toHaveLength(3);
        expect(trip.volunteers).toEqual(
          expect.arrayContaining(
            volunteers.map(({ applicationId, role }) =>
              expect.objectContaining({ eventId, applicationId, role }),
            ),
          ),
        );
        expect(await prisma.trip.count({ where: { eventId } })).toBe(1);
        expect(
          await prisma.batch.findUniqueOrThrow({ where: { id: batchId } }),
        ).toMatchObject({ status: 'ASSIGNED' });
        expect(
          await prisma.transparencyLog.count({
            where: { eventId, entityId: trip.id, action: 'TRIP_CREATED' },
          }),
        ).toBe(1);
      } finally {
        await prisma.$transaction([
          prisma.transparencyLog.deleteMany({ where: { eventId } }),
          prisma.distributionPoint.deleteMany({ where: { trip: { eventId } } }),
          prisma.tripVolunteer.deleteMany({ where: { eventId } }),
          prisma.tripBatch.deleteMany({ where: { eventId } }),
          prisma.trip.deleteMany({ where: { eventId } }),
          prisma.batch.delete({ where: { id: batchId } }),
          prisma.inventory.deleteMany({ where: { eventId } }),
          prisma.itemType.delete({ where: { id: itemTypeId } }),
          prisma.unit.delete({ where: { id: unitId } }),
          prisma.volunteerApplication.deleteMany({ where: { eventId } }),
          prisma.volunteerRole.deleteMany({ where: { eventId } }),
          prisma.event.delete({ where: { id: eventId } }),
          prisma.organizationMember.deleteMany({ where: { organizationId } }),
          prisma.organization.delete({ where: { id: organizationId } }),
          prisma.user.deleteMany({
            where: { id: { in: volunteers.map((v) => v.userId) } },
          }),
        ]);
      }
    }, 30000);

    it('registers, logs in, reads and updates a profile with database-generated UUIDs and timestamps', async () => {
      const registration = await request(app.getHttpServer())
        .post('/api/auth/register')
        .send({
          email: emails[0].toUpperCase(),
          fullName: 'API Donor',
          password,
        });
      expect(registration.status).toBe(201);
      expect(registration.body.data.user.id).toMatch(/^[a-f0-9-]{36}$/i);
      expect(registration.body.data.user.email).toBe(emails[0]);
      const login = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: emails[0].toUpperCase(), password });
      expect(login.status).toBe(200);
      const auth = `Bearer ${login.body.data.accessToken}`;
      const profile = await request(app.getHttpServer())
        .get('/api/users/profile')
        .set('Authorization', auth);
      expect(profile.status).toBe(200);
      expect(profile.body.data).not.toHaveProperty('passwordHash');
      const before = await prisma.user.findUniqueOrThrow({
        where: { id: profile.body.data.id },
      });
      const update = await request(app.getHttpServer())
        .patch('/api/users/profile')
        .set('Authorization', auth)
        .send({ fullName: 'Updated Donor', phoneNumber: '0901234567' });
      expect(update.status).toBe(200);
      const after = await prisma.user.findUniqueOrThrow({
        where: { id: before.id },
      });
      expect(after.fullName).toBe('Updated Donor');
      expect(after.updatedAt.getTime()).toBeGreaterThan(
        before.updatedAt.getTime(),
      );
    });

    it('logs in existing mixed-case accounts and blocks case-variant duplicate registration', async () => {
      const login = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: emails[1].toLowerCase(), password });
      expect(login.status).toBe(200);
      expect(login.body.data.user.id).toBe(legacyId);
      const duplicate = await request(app.getHttpServer())
        .post('/api/auth/register')
        .send({
          email: emails[1].toUpperCase(),
          fullName: 'Duplicate',
          password,
        });
      expect(duplicate.status).toBe(400);
    });

    it('creates only one account when case-variant signups race', async () => {
      const responses = await Promise.all(
        [emails[2], emails[2].toUpperCase()].map((email) =>
          request(app.getHttpServer())
            .post('/api/auth/register')
            .send({ email, fullName: 'Race Donor', password }),
        ),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([
        201, 400,
      ]);
      expect(await prisma.user.count({ where: { email: emails[2] } })).toBe(1);
    });

    it('rejects malformed UUID subjects before querying a native UUID column', async () => {
      const invalid = app.get(JwtService).sign({ sub: 'not-a-uuid' });
      const response = await request(app.getHttpServer())
        .get('/api/users/profile')
        .set('Authorization', `Bearer ${invalid}`);
      expect(response.status).toBe(401);
    });

    it.each([
      { fullName: null },
      { fullName: '   ' },
      { fullName: 'a'.repeat(151) },
      { phoneNumber: '1'.repeat(26) },
    ])(
      'rejects profile values incompatible with PostgreSQL constraints: %j',
      async (data) => {
        const response = await request(app.getHttpServer())
          .patch('/api/users/profile')
          .set('Authorization', `Bearer ${token}`)
          .send(data);
        expect(response.status).toBe(400);
      },
    );
  },
);
