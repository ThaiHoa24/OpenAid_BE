import 'dotenv/config';
import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { Prisma, PrismaClient } from '@prisma/client';
import { buildDemo, idFor, models, version } from './defense/build.mjs';
import { validate } from './defense/validate.mjs';

const mode = process.argv[2] ?? '--preview';
const markerId = idFor('transparencyLog', 0);
const emails = ['admin', 'organizer', 'user', 'volunteer.b'].map((name) => name + '@openaid.demo');
const itemCodes = ['RICE', 'WATER', 'NOODLES'];
const unitCodes = ['KG', 'BOTTLE', 'BOX'];

class DemoError extends Error {}
const check = (test, message) => {
  if (!test) throw new DemoError(message);
};
const indexed = (rows) => Object.fromEntries(rows.map((row) => [row.code, row]));
const counts = (rows) => Object.fromEntries(models.map((m) => [m, rows[m].length]));
const fingerprint = (rows) => createHash('sha256').update(JSON.stringify(rows)).digest('hex');

async function references(tx) {
  const accounts = await tx.user.findMany({
    where: { email: { in: emails }, isActive: true },
    select: { id: true, email: true, systemRole: true },
  });
  const [admin, organizer, donor, volunteer] = emails.map((e) => accounts.find((a) => a.email === e));
  check(
    admin?.systemRole === 'ADMIN' && organizer && donor && volunteer,
    'Thiếu tài khoản demo đang hoạt động.',
  );
  const organization = await tx.organization.findFirst({
    where: {
      code: 'OPENAID-DEMO',
      status: 'APPROVED',
      members: { some: { userId: organizer.id, role: 'ORGANIZER' } },
    },
    select: { id: true, name: true },
  });
  check(organization, 'Tài khoản demo chưa có quyền quản lý OPENAID-DEMO.');
  async function catalog(model, codes) {
    const values = await tx[model].findMany({ where: { code: { in: codes }, isActive: true } });
    check(values.length === codes.length, `Thiếu danh mục ${model} của seed cơ sở.`);
    return indexed(values);
  }
  return {
    admin: admin.id,
    donor: donor.id,
    volunteer: volunteer.id,
    organization: { ...organization, createdById: organizer.id },
    items: await catalog('itemType', itemCodes),
    units: await catalog('unit', unitCodes),
  };
}

// For the offline preview, neither a client connection nor working credentials are needed.
function preview() {
  const catalog = (codes) => indexed(codes.map((code) => ({ id: code, code, name: code })));
  const rows = buildDemo(
    {
      admin: 'admin',
      donor: 'user',
      volunteer: 'volunteer',
      organization: { id: 'org', name: 'OpenAid', createdById: 'organizer' },
      items: catalog(itemCodes),
      units: catalog(unitCodes),
    },
    new Date('2026-12-13T00:00:00Z'),
    '!',
  );
  validate(rows);
  report(rows);
}

function report(rows) {
  console.log('Demo (chưa tính 1 nhật ký nhập dữ liệu):', counts(rows));
  console.table(
    rows.donation
      .filter((d) => d.trackingId.includes('-DEMO'))
      .map((d) => ({
        trackingId: d.trackingId,
        status: d.status,
        quantity: Number(d.quantity),
        batch: rows.batch.find((b) => b.id === d.batchId)?.batchCode ?? '-',
      }))
      .sort((a, b) => a.trackingId.localeCompare(b.trackingId)),
  );
}

async function totals(tx) {
  const result = {};
  for (const m of models) result[m] = await tx[m].count();
  return result;
}

// Reconstruct exact IDs from the versioned manifest. Never delete by email, prefix, date or parent.
async function readRows(tx, manifest) {
  const rows = {};
  for (const m of models) {
    const length = manifest[m];
    check(Number.isInteger(length) && length > 0 && length <= 2000, 'Danh sách ID không hợp lệ.');
    const ids = Array.from({ length }, (_, i) => idFor(m, i + 1));
    rows[m] = await tx[m].findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } });
    check(rows[m].length === length, `Thiếu bản ghi ${m}. Dừng để bảo toàn dữ liệu.`);
  }
  return rows;
}

async function verify(tx, marker) {
  check(
    marker?.action === 'DEFENSE_DATA_IMPORTED' && marker.details?.demo === version,
    'Không tìm thấy đợt demo phù hợp.',
  );
  const rows = await readRows(tx, marker.details.counts);
  check(
    fingerprint(rows) === marker.details.digest,
    'Dữ liệu demo đã được chỉnh sửa. Không ghi đè hoặc xóa.',
  );
  validate(rows);
  return rows;
}

async function removeDemo(tx, marker) {
  const rows = await verify(tx, marker);
  const userIds = rows.user.map((u) => u.id);
  // ChatConversation has ON DELETE CASCADE. Lock the parents and refuse to remove any chats.
  await tx.$queryRaw`SELECT id FROM users WHERE id::text IN (${Prisma.join(userIds)}) FOR UPDATE`;
  check(
    !(await tx.chatConversation.count({ where: { userId: { in: userIds } } })),
    'Đã phát sinh hội thoại mới, giữ nguyên đợt demo.',
  );
  await tx.transparencyLog.delete({ where: { id: markerId } });
  for (const m of [...models].reverse()) {
    const removed = await tx[m].deleteMany({ where: { id: { in: rows[m].map((r) => r.id) } } });
    check(removed.count === rows[m].length, `Số lượng ${m} không khớp, hủy thao tác.`);
  }
}

async function run(tx, passwordHash) {
  if (mode === '--verify') await tx.$executeRaw`SET TRANSACTION READ ONLY`;
  const marker = await tx.transparencyLog.findUnique({ where: { id: markerId } });
  if (mode === '--rollback') {
    await removeDemo(tx, marker);
    return 'Đã gỡ đúng đợt demo.';
  }
  if (marker || mode === '--verify') {
    report(await verify(tx, marker));
    console.log('Tổng hiện tại:', await totals(tx));
    return 'Đợt demo đã tồn tại và được xác minh. Không ghi thêm.';
  }

  const base = await references(tx);
  const [{ now }] = await tx.$queryRaw`SELECT now() AS now`;
  // Most recent 07:00 in Vietnam allowing three hours for today's in-transit route.
  const anchor = new Date(now.getTime() - 3 * 3600_000);
  anchor.setUTCHours(0, 0, 0, 0);
  const rows = buildDemo(base, anchor, passwordHash);
  validate(rows);
  const before = await totals(tx);
  const manifest = counts(rows);
  for (const m of models) {
    const result = await tx[m].createMany({ data: rows[m] });
    check(result.count === manifest[m], `Không thêm đủ ${m}.`);
  }
  const stored = await readRows(tx, manifest);
  validate(stored);
  const imported = await tx.transparencyLog.create({
    data: {
      id: markerId,
      action: 'DEFENSE_DATA_IMPORTED',
      entityType: 'EVENT',
      entityId: rows.event[0].id,
      actorId: base.organization.createdById,
      eventId: rows.event[0].id,
      isPublic: false,
      details: {
        demo: version,
        counts: manifest,
        digest: fingerprint(stored),
        description: 'Nạp bộ dữ liệu mô phỏng phục vụ bảo vệ OpenAid.',
      },
    },
  });
  report(stored);
  const after = await totals(tx);
  for (const m of models)
    check(after[m] === before[m] + manifest[m] + Number(m === 'transparencyLog'), `Sai số lượng ${m}.`);
  console.log('Trước:', before, 'Sau:', after);
  if (mode === '--rehearse') {
    await removeDemo(tx, imported);
    check(fingerprint(await totals(tx)) === fingerprint(before), 'Không khôi phục đủ số lượng ban đầu.');
    throw rehearsalComplete; // force PostgreSQL to roll back even the cleanup
  }
  return 'Đã nạp và kiểm tra dữ liệu demo.';
}

const rehearsalComplete = new Error('ROLLBACK_REHEARSAL');
async function main() {
  check(
    process.argv.length <= 3 &&
      ['--preview', '--verify', '--rehearse', '--apply', '--rollback'].includes(mode),
    'Tham số không hợp lệ.',
  );
  if (mode === '--preview') return preview();
  const url = new URL(process.env.DATABASE_URL);
  check(
    url.hostname.endsWith('.aivencloud.com') &&
      ['require', 'verify-full'].includes(url.searchParams.get('sslmode')),
    'Cần kết nối Aiven với SSL.',
  );
  // No known password for generated profiles. Sign in with the existing demo accounts.
  const passwordHash = ['--apply', '--rehearse'].includes(mode)
    ? await bcrypt.hash(randomBytes(32).toString('hex'), 10)
    : null;
  const client = new PrismaClient();
  try {
    const message = await client.$transaction((tx) => run(tx, passwordHash), {
      isolationLevel: 'Serializable',
      maxWait: 10000,
      timeout: 120000,
    });
    console.log(message);
  } catch (error) {
    if (error !== rehearsalComplete) throw error;
    console.log('Đã thử nạp, kiểm tra, gỡ và ROLLBACK toàn bộ giao dịch.');
  } finally {
    await client.$disconnect();
  }
}

main().catch((error) => {
  // Prisma exceptions can contain connection strings or row values.
  console.error(
    'Dừng seed:',
    error instanceof DemoError ? error.message : (error.code ?? error.errorCode ?? error.name),
    error.meta?.modelName ?? '',
  );
  process.exitCode = 1;
});
