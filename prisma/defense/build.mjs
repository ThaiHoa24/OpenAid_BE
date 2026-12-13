import { createHash } from 'node:crypto';
import { campaigns, organizations, supplies, units } from './scenarios.mjs';
import { photo } from './photos.mjs';

export const version = 'openaid-defense-2026-v1';
export const models = [
  'user',
  'organization',
  'organizationMember',
  'unit',
  'itemType',
  'event',
  'volunteerRole',
  'volunteerApplication',
  'volunteerAttendance',
  'donationNeed',
  'inventory',
  'batch',
  'donation',
  'trip',
  'tripVolunteer',
  'tripBatch',
  'distributionPoint',
  'distributionRecord',
  'evidence',
  'transparencyLog',
];

const two = (n) => String(n).padStart(2, '0');
const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);
const shift = (date, minutes) => new Date(date.getTime() + minutes * 60_000);
const stamps = (createdAt, updatedAt = createdAt) => ({ createdAt, updatedAt });
const surnames = ['Nguyễn', 'Trần', 'Lê', 'Đặng', 'Phạm', 'Võ', 'Cao', 'Bùi', 'Hoàng', 'Phan'];
const names = [
  'Minh Châu',
  'Hữu Đạt',
  'Ngọc Linh',
  'Quốc Bảo',
  'Khánh Vy',
  'Tuấn Kiệt',
  'Thảo My',
  'Anh Khoa',
  'Diệu Hương',
  'Đức Minh',
  'Thanh Trúc',
  'Gia Huy',
  'Hà Anh',
  'Quang Vinh',
  'Thùy Dương',
  'Hải Nam',
  'Bích Ngọc',
];
const packing = ['packing', 'loading', 'cartons', 'van', 'stock', 'warehouse', 'team'];

// The namespace and row order are fixed for v1. Never adopt an existing row by email or name.
export function idFor(model, number) {
  const hex = createHash('sha256').update(`${version}/${model}/${number}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function buildDemo(base, anchor, passwordHash) {
  const rows = Object.fromEntries(models.map((model) => [model, []]));
  const add = (model, data) => {
    const row = { id: idFor(model, rows[model].length + 1), ...data };
    rows[model].push(row);
    return row;
  };
  const day = (offset, minutes = 0) => shift(anchor, offset * 1440 + minutes);
  const users = Array.from({ length: 50 }, (_, i) =>
    add('user', {
      fullName: `${surnames[i % surnames.length]} ${names[i % names.length]}`,
      email: `defense.${two(i + 1)}@openaid.example.invalid`,
      passwordHash,
      ...stamps(day(-150 + i)),
    }),
  );

  const orgs = [base.organization];
  for (const [i, [name, address, description]] of organizations.entries()) {
    const approved = i < 3;
    const createdAt = day(approved ? -96 + i : -2);
    const reviewedAt = approved ? shift(createdAt, 1440) : null;
    const org = add('organization', {
      name: `${name} (Demo)`,
      address,
      description,
      code: `OA-DEMO-${two(i + 1)}`,
      createdById: users[i].id,
      email: `group.${i + 1}@openaid.example.invalid`,
      status: approved ? 'APPROVED' : 'PENDING',
      reviewedAt,
      reviewedById: approved ? base.admin : null,
      ...stamps(createdAt, reviewedAt ?? createdAt),
    });
    orgs.push(org);
    add('organizationMember', {
      organizationId: org.id,
      userId: org.createdById,
      role: 'ORGANIZER',
      createdAt,
    });
    if (approved)
      add('transparencyLog', {
        actorId: base.admin,
        action: 'ORGANIZATION_REVIEWED',
        entityType: 'ORGANIZATION',
        entityId: org.id,
        oldStatus: 'PENDING',
        newStatus: 'APPROVED',
        createdAt: reviewedAt,
        isPublic: true,
        details: {
          demo: version,
          organizationName: org.name,
          organizationCode: org.code,
          description: `Đã duyệt ${org.name}.`,
        },
      });
  }

  const unitMap = { ...base.units };
  const itemMap = { ...base.items };
  for (const [code, name] of Object.entries(units)) unitMap[code] = add('unit', { code, name });
  for (const [code, [, , , name, category]] of Object.entries(supplies)) {
    if (name) itemMap[code] = add('itemType', { code, name, category });
  }

  for (const [index, c] of campaigns.entries()) {
    const org = orgs[c.org ?? 0];
    const organizer = org.createdById;
    const status = c.status ?? (c.closed ? 'CLOSED' : 'PUBLISHED');
    const createdAt = day(c.start < 0 ? c.start - 4 : c.status ? index - 16 : -14 - index, index * 23);
    const reviewedAt = c.status ? null : shift(createdAt, 1450);
    const startDate = day(c.start);
    const endDate = day(c.end, 660);
    const event = add('event', {
      organizationId: org.id,
      createdById: organizer,
      title: `${c.title} (Demo)`,
      description:
        c.description + ' Đây là chiến dịch mô phỏng của OpenAid, không tiếp nhận hiện vật thực tế.',
      location: c.location,
      contactName: `Ban điều phối ${org.name}`,
      category: c.category,
      status,
      imageUrl: photo(c.cover).imageUrl,
      startDate,
      endDate,
      reviewedAt,
      reviewedById: reviewedAt ? base.admin : null,
      ...stamps(createdAt, c.closed ? endDate : (reviewedAt ?? createdAt)),
    });
    const eventId = event.id;

    function log(
      entityType,
      entityId,
      action,
      actorId,
      at,
      description,
      oldStatus,
      newStatus,
      details = {},
      isPublic = false,
    ) {
      // Public tracking also includes every public log with the same eventId.
      // Scope individual pledges, batches and trips to their own timeline.
      const individual = isPublic && ['DONATION', 'BATCH', 'TRIP'].includes(entityType);
      add('transparencyLog', {
        eventId: individual ? null : eventId,
        entityType,
        entityId,
        actorId,
        action,
        createdAt: at,
        oldStatus,
        newStatus,
        isPublic,
        evidenceId: entityType === 'EVIDENCE' ? entityId : null,
        details: { demo: version, eventId, description, ...details },
      });
    }

    if (status !== 'DRAFT')
      log(
        'EVENT',
        eventId,
        'EVENT_SUBMITTED_FOR_APPROVAL',
        organizer,
        shift(createdAt, 30),
        'Đã gửi chiến dịch để xét duyệt.',
        'DRAFT',
        'PENDING_APPROVAL',
      );
    if (reviewedAt)
      log(
        'EVENT',
        eventId,
        'EVENT_STATUS_CHANGED',
        base.admin,
        reviewedAt,
        `Công bố chiến dịch ${event.title}.`,
        'PENDING_APPROVAL',
        'PUBLISHED',
        {},
        true,
      );
    if (c.closed)
      log(
        'EVENT',
        eventId,
        'EVENT_STATUS_CHANGED',
        organizer,
        endDate,
        'Đã đóng tiếp nhận và đối soát các lô hàng.',
        'PUBLISHED',
        'CLOSED',
        {},
        true,
      );

    const ctx = {
      add,
      rows,
      base,
      c,
      index,
      eventId,
      organizer,
      users,
      log,
      day,
      itemMap,
      unitMap,
      createdAt,
    };
    const volunteers = recruit(ctx);
    for (const [itemIndex, code] of c.items.entries()) {
      const batch = stock(ctx, itemIndex, code);
      if (c.routes?.[itemIndex]) deliver(ctx, itemIndex, code, batch, volunteers);
    }
  }
  return rows;
}

function recruit({ add, base, c, index, eventId, organizer, users, log, day, createdAt }) {
  const roles = [
    ['Trưởng đoàn', 2, 'Điều phối lộ trình và xác nhận số lượng tại điểm phát.'],
    ['Hậu cần và kiểm kho', 4 + (index % 3), 'Kiểm đếm và dán nhãn theo lô.'],
    ['Hỗ trợ phân phối', 5 + ((index * 3) % 7), 'Chia phần và hỗ trợ bàn giao tại từng điểm.'],
  ].map(([name, quantity, description]) =>
    add('volunteerRole', {
      eventId,
      name,
      quantity,
      description,
      ...stamps(shift(createdAt, 2)),
    }),
  );
  return Array.from({ length: c.applications ?? 0 }, (_, j) => {
    const role = roles[j === 0 || (c.closed && j === 3) ? 0 : 1 + (j % 2)];
    const status =
      j === c.applications - 1
        ? 'REJECTED'
        : !c.closed && j >= c.applications - 3
          ? 'PENDING'
          : 'APPROVED';
    let userId = users[4 + ((index * 9 + j) % 46)].id;
    if ([0, 1, 6].includes(index) && j < 2) userId = j ? base.volunteer : base.donor;
    if (index === 2 && j === c.applications - 2) userId = base.donor;
    const at = day(c.start < 0 ? c.start + 1 : -4, j * 40 + index);
    const reviewedAt = status === 'PENDING' ? null : shift(at, 480);
    const app = add('volunteerApplication', {
      eventId,
      userId,
      volunteerRoleId: role.id,
      status,
      reviewedById: reviewedAt ? organizer : null,
      reviewedAt,
      notes: [
        'Có thể phụ trách điểm danh và bàn giao.',
        'Có thể tham gia theo xe cả ngày.',
        'Có kinh nghiệm phân loại và kiểm đếm.',
      ][roles.indexOf(role)],
      rejectionReason: status === 'REJECTED' ? 'Thời gian đăng ký trùng với ca trực khác.' : null,
      ...stamps(at, reviewedAt ?? at),
    });
    const details = { roleName: role.name };
    log(
      'VOLUNTEER_APPLICATION',
      app.id,
      'VOLUNTEER_APPLIED',
      userId,
      at,
      `Đăng ký vị trí ${role.name}.`,
      null,
      'PENDING',
      details,
    );
    if (reviewedAt)
      log(
        'VOLUNTEER_APPLICATION',
        app.id,
        `VOLUNTEER_${status}`,
        organizer,
        reviewedAt,
        app.rejectionReason ?? 'Đã duyệt đăng ký.',
        'PENDING',
        status,
        details,
      );
    return app;
  });
}

// Keep the five walkthrough codes stable even if other donation counts change.
function example(index, item, part, status) {
  if (index === 3 && item === 0 && status === 'PENDING') return 1;
  if (index === 2 && item === 0 && status === 'RECEIVED') return 2;
  if (index === 1 && item === 1 && part === 0) return 3;
  if (index === 1 && item === 0 && part === 0) return 4;
  if (index === 0 && item === 0 && part === 0) return 5;
  if (index === 6 && item === 0 && part === 0) return 6;
}

function stock(ctx, k, code) {
  const { add, rows, base, c, index, eventId, organizer, users, log, day, itemMap, unitMap, createdAt } =
    ctx;
  const [unit, step, images] = supplies[code];
  const item = itemMap[code];
  const labels = { eventId, itemTypeId: item.id, unitId: unitMap[unit].id };
  const need = add('donationNeed', {
    ...labels,
    targetQuantity: step * (20 + index + k),
    notes: `Tiếp nhận ${item.name.toLowerCase()} còn nguyên vẹn, phân loại trước khi giao.`,
    ...stamps(shift(createdAt, 5 + k)),
  });
  if (!c.donations) return;

  const route = c.routes[k];
  const done = route?.[0] === 'COMPLETED';
  const count = Math.floor(c.donations / c.items.length) + Number(k < c.donations % c.items.length);
  const packCount = k >= c.batches ? 0 : c.closed ? count : count - 2;
  const packedAt = day(c.start + 7, k * 28);
  const entries = [];
  for (let j = 0; j < count; j++) {
    let status = 'RECEIVED';
    if (j < packCount) status = done ? 'DISTRIBUTED' : 'IN_BATCH';
    else if (j === count - 1) status = k === 2 ? (index % 2 ? 'CANCELLED' : 'REJECTED') : 'PENDING';
    const sample = example(index, k, j, status);
    const trackingId = sample
      ? `DON-2026-DEMO${two(sample)}`
      : `DON-2026-D${two(index + 1)}${k + 1}${two(j + 1)}`;
    const donorId = sample ? base.donor : users[4 + ((index * 13 + k * 7 + j) % 46)].id;
    const quantity = step * (1 + ((index + k + j * 3) % 5));
    const at =
      status === 'PENDING'
        ? day(-1, 150 + index * 48 + k * 9)
        : day(c.start + 2 + Math.floor(j / 2), 33 * k + (j % 2) * 240 + index);
    const received = ['DISTRIBUTED', 'IN_BATCH', 'RECEIVED'].includes(status);
    const reviewedAt = shift(at, 185);
    const updatedAt =
      status === 'PENDING' ? at : j < packCount ? (done ? day(route[1], 600) : packedAt) : reviewedAt;
    const entry = add('donation', {
      ...labels,
      donationNeedId: need.id,
      donorId,
      trackingId,
      quantity,
      status,
      receivedQuantity: received ? quantity : 0,
      receivedById: received ? organizer : null,
      receivedAt: received ? reviewedAt : null,
      rejectionReason: status === 'REJECTED' ? 'Bao bì bị rách khi tiếp nhận.' : null,
      photoUrl: j < images.length ? photo(images[j]).imageUrl : null,
      ...stamps(at, updatedAt),
    });
    entries.push(entry);
    const details = { trackingId, quantity, itemType: item.name, unit: unitMap[unit].name };
    log(
      'DONATION',
      entry.id,
      'DONATION_PLEDGED',
      donorId,
      at,
      `Đã đăng ký ${quantity} ${unitMap[unit].name.toLowerCase()} ${item.name.toLowerCase()}.`,
      null,
      'PENDING',
      details,
      true,
    );
    if (received)
      log(
        'DONATION',
        entry.id,
        'DONATION_RECEIVED',
        organizer,
        reviewedAt,
        'Kho đã kiểm đếm và nhận đủ số lượng.',
        'PENDING',
        'RECEIVED',
        details,
        true,
      );
    else if (status !== 'PENDING')
      log(
        'DONATION',
        entry.id,
        `DONATION_${status}`,
        status === 'CANCELLED' ? donorId : organizer,
        reviewedAt,
        entry.rejectionReason ?? 'Đã hủy cam kết.',
        'PENDING',
        status,
        details,
      );
  }
  const pledged = sum(
    entries.filter((d) => !['REJECTED', 'CANCELLED'].includes(d.status)),
    'quantity',
  );
  need.targetQuantity = Math.ceil((pledged * 100) / (c.progress - (c.closed ? 0 : k * 4)) / step) * step;
  const receivedQuantity = sum(entries, 'receivedQuantity');
  const packed = entries.slice(0, packCount);
  const quantity = sum(packed, 'receivedQuantity');
  const inventory = add('inventory', {
    ...labels,
    receivedQuantity,
    availableQuantity: receivedQuantity - quantity,
    reservedQuantity: done ? 0 : quantity,
    distributedQuantity: done ? quantity : 0,
    updatedAt: new Date(
      Math.max(...entries.filter((d) => d.receivedAt).map((d) => d.updatedAt.getTime())),
    ),
  });
  if (!packCount) return;
  const status = done ? 'DISTRIBUTED' : route ? 'ASSIGNED' : k === 1 ? 'READY' : 'DRAFT';
  const batchCode = `LO-DEMO-${two(rows.batch.length + 1)}`;
  const updatedAt = done
    ? day(route[1], 600)
    : route
      ? day(Math.min(-1, route[1] - 2), 120)
      : shift(packedAt, status === 'DRAFT' ? 0 : 45);
  const batch = add('batch', {
    ...labels,
    inventoryId: inventory.id,
    createdById: organizer,
    batchCode,
    quantity,
    status,
    reconciliationNote: done ? 'Đã trao đủ theo biên bản tại các điểm, không còn hàng trên xe.' : null,
    ...stamps(packedAt, updatedAt),
  });
  for (const entry of packed) entry.batchId = batch.id;
  log(
    'BATCH',
    batch.id,
    'BATCH_CREATED',
    organizer,
    packedAt,
    `Đóng ${packed.length} đơn vào lô ${batchCode}.`,
    null,
    'DRAFT',
    { batchCode, quantity },
    true,
  );
  if (status !== 'DRAFT')
    log(
      'BATCH',
      batch.id,
      'BATCH_READY',
      organizer,
      shift(packedAt, 45),
      'Đã kiểm tra và niêm phong lô hàng.',
      'DRAFT',
      'READY',
      { batchCode },
      true,
    );
  if (done)
    log(
      'BATCH',
      batch.id,
      'BATCH_RECONCILED',
      organizer,
      updatedAt,
      `Đối soát đủ ${quantity} ${unitMap[unit].name.toLowerCase()}, không thất thoát.`,
      'ASSIGNED',
      'DISTRIBUTED',
      { batchCode, returnedQuantity: 0, lostQuantity: 0 },
      true,
    );
  return batch;
}

function deliver(ctx, k, code, batch, volunteers) {
  const { add, rows, c, index, eventId, organizer, log, day, unitMap, itemMap } = ctx;
  const [status, departure, ...points] = c.routes[k];
  const tripCode = `XE-DEMO-${two(rows.trip.length + 1)}`;
  const departureDate = day(departure);
  const scheduled = day(Math.min(-1, departure - 2), 120);
  const completed = status === 'COMPLETED';
  const departed = completed || status === 'IN_TRANSIT';
  const completedAt = completed ? day(departure, 520) : null;
  const trip = add('trip', {
    eventId,
    tripCode,
    status,
    createdById: organizer,
    completedAt,
    departureDate,
    departurePoint: `Kho trung chuyển ${c.location}`,
    vehicle: ['Xe tải thùng kín 1,5 tấn', 'Xe bán tải hai cầu', 'Xe tải nhẹ 950 kg'][index % 3],
    ...stamps(
      scheduled,
      completedAt ?? (departed ? departureDate : status === 'PREPARING' ? day(-1, 360) : scheduled),
    ),
  });
  const tripId = trip.id;
  const link = add('tripBatch', { eventId, tripId, batchId: batch.id, assignedAt: scheduled });
  const crew = volunteers.slice(k * 3, k * 3 + 3);
  const leader = crew[0].userId;
  for (const [i, app] of crew.entries()) {
    add('tripVolunteer', {
      eventId,
      tripId,
      applicationId: app.id,
      role: i ? 'MEMBER' : 'LEADER',
      assignedAt: scheduled,
    });
    if (!departed) continue;
    const checkedInAt = shift(departureDate, -40 + i * 3);
    const checkedOutAt = completed ? shift(completedAt, 15 + i * 2) : null;
    add('volunteerAttendance', {
      applicationId: app.id,
      checkedInAt,
      checkedInById: organizer,
      checkedOutAt,
      checkedOutById: completed ? organizer : null,
    });
    log(
      'VOLUNTEER_APPLICATION',
      app.id,
      'VOLUNTEER_CHECKED_IN',
      organizer,
      checkedInAt,
      `Có mặt trước chuyến ${tripCode}.`,
    );
    if (completed)
      log(
        'VOLUNTEER_APPLICATION',
        app.id,
        'VOLUNTEER_CHECKED_OUT',
        organizer,
        checkedOutAt,
        'Hoàn thành ca hỗ trợ.',
      );
  }

  log(
    'TRIP',
    tripId,
    'TRIP_CREATED',
    organizer,
    scheduled,
    `Phân công ${tripCode} đến ${points.length} điểm trao quà.`,
    null,
    'SCHEDULED',
    { tripCode },
    true,
  );
  if (status !== 'SCHEDULED')
    log(
      'TRIP',
      tripId,
      'TRIP_PREPARING',
      organizer,
      shift(scheduled, 240),
      'Đã tập kết hàng và chuẩn bị xe.',
      'SCHEDULED',
      'PREPARING',
      { tripCode },
      true,
    );
  if (departed)
    log(
      'TRIP',
      tripId,
      'TRIP_IN_TRANSIT',
      leader,
      departureDate,
      `Xe xuất phát từ ${trip.departurePoint}.`,
      'PREPARING',
      'IN_TRANSIT',
      { tripCode },
      true,
    );
  if (completed)
    log(
      'TRIP',
      tripId,
      'TRIP_COMPLETED',
      leader,
      completedAt,
      'Hoàn tất bàn giao tại các điểm trong lộ trình.',
      'IN_TRANSIT',
      'COMPLETED',
      { tripCode },
      true,
    );

  const [unit, , images] = supplies[code];
  const portion = { RICE: 5, NOTEBOOK: 10, STORY: 2 }[code] ?? 1;
  const portions = batch.quantity / portion;
  for (const [p, name] of points.entries()) {
    const arrived = completed || (status === 'IN_TRANSIT' && p === 0 && index === 1);
    const arrivedAt = arrived ? shift(departureDate, 70 + p * 135) : null;
    const distributedAt = completed ? shift(arrivedAt, 55) : null;
    const point = add('distributionPoint', {
      tripId,
      name,
      position: p + 1,
      location: `${name}, ${c.location}`,
      status: completed ? 'DISTRIBUTED' : arrived ? 'ARRIVED' : 'PENDING',
      arrivedAt,
      distributedAt,
    });
    if (arrived)
      log(
        'DISTRIBUTION_POINT',
        point.id,
        'POINT_ARRIVED',
        leader,
        arrivedAt,
        `Đã đến ${name}.`,
        'PENDING',
        'ARRIVED',
        { tripCode, pointName: name },
      );
    if (!completed) continue;
    const beneficiaryCount = Math.floor(portions / points.length) + Number(p < portions % points.length);
    const distributedQuantity = beneficiaryCount * portion;
    const record = add('distributionRecord', {
      tripId,
      tripBatchId: link.id,
      distributionPointId: point.id,
      distributedQuantity,
      beneficiaryCount,
      confirmedById: leader,
      confirmedAt: distributedAt,
      notes: `Đã bàn giao tại ${name} (mô phỏng).`,
    });
    log(
      'DISTRIBUTION_RECORD',
      record.id,
      'DISTRIBUTION_RECORDED',
      leader,
      distributedAt,
      `${name} nhận ${distributedQuantity} ${unitMap[unit].name.toLowerCase()} ${itemMap[code].name.toLowerCase()}.`,
      'ARRIVED',
      'DISTRIBUTED',
      { tripCode, pointName: name, distributedQuantity, beneficiaryCount },
      true,
    );

    // One illustration of the goods per stop, plus logistics at selected stops.
    const shots = [images[p % images.length]];
    if (p < 2 || index === 0) shots.push(packing[(index + 2 * k + p) % packing.length]);
    for (const [j, image] of shots.entries()) {
      const reviewStatus =
        j && index === 0 && p === 2 ? 'PENDING' : j && index === 4 && p === 1 ? 'REJECTED' : 'APPROVED';
      const uploadedAt = shift(distributedAt, 5 + j * 4);
      const reviewedAt = reviewStatus === 'PENDING' ? null : shift(uploadedAt, 80);
      const caption = `Ảnh minh họa · ${j ? 'Khâu vận chuyển' : itemMap[code].name} · ${name} (Demo)`;
      const evidence = add('evidence', {
        tripId,
        distributionPointId: point.id,
        distributionRecordId: record.id,
        ...photo(image),
        caption,
        privacyConfirmed: true,
        uploadedById: leader,
        uploadedAt,
        reviewStatus,
        reviewedAt,
        reviewedById: reviewedAt ? organizer : null,
        reviewNote: reviewStatus === 'REJECTED' ? 'Cần bổ sung ảnh minh họa rõ hơn.' : null,
      });
      log('EVIDENCE', evidence.id, 'EVIDENCE_SUBMITTED', leader, uploadedAt, caption, null, 'PENDING', {
        tripCode,
        caption,
      });
      if (reviewedAt)
        log(
          'EVIDENCE',
          evidence.id,
          `EVIDENCE_${reviewStatus}`,
          organizer,
          reviewedAt,
          `${reviewStatus === 'APPROVED' ? 'Đã duyệt' : 'Từ chối'} ảnh minh họa tại ${name}.`,
          'PENDING',
          reviewStatus,
          { caption },
          reviewStatus === 'APPROVED',
        );
    }
  }
}
