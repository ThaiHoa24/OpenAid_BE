import assert from 'node:assert/strict';

function sum(rows, key) {
  return rows.reduce((value, row) => value + Number(row[key]), 0);
}

// Run the same business checks on the generated rows and on the PostgreSQL readback.
export function validate(rows) {
  const counts = {
    user: 50,
    organization: 4,
    event: 12,
    donation: 120,
    volunteerApplication: 80,
    inventory: 24,
    batch: 20,
    trip: 10,
    distributionPoint: 25,
    evidence: 30,
  };
  for (const [key, n] of Object.entries(counts)) assert.equal(rows[key].length, n, key);
  for (const group of Object.values(rows))
    assert.equal(new Set(group.map((r) => r.id)).size, group.length);
  assert.equal(new Set(rows.donation.map((d) => d.trackingId)).size, 120);
  assert.equal(rows.event.filter((e) => e.status === 'PUBLISHED').length, 8);
  assert.equal(
    new Set(rows.event.filter((e) => e.status === 'PUBLISHED').map((e) => e.category)).size,
    6,
  );
  for (const e of rows.event) {
    assert(e.title.includes('(Demo)') && e.startDate < e.endDate);
    if (e.status === 'CLOSED') {
      assert(rows.donation.filter((d) => d.eventId === e.id).every((d) => d.status === 'DISTRIBUTED'));
      assert(rows.trip.filter((t) => t.eventId === e.id).every((t) => t.status === 'COMPLETED'));
    }
  }
  for (const d of rows.donation) {
    const need = rows.donationNeed.find((n) => n.id === d.donationNeedId);
    assert(
      need && need.eventId === d.eventId && need.itemTypeId === d.itemTypeId && need.unitId === d.unitId,
    );
    assert.equal(Boolean(d.batchId), ['IN_BATCH', 'DISTRIBUTED'].includes(d.status));
    assert.equal(
      Number(d.receivedQuantity),
      ['PENDING', 'CANCELLED', 'REJECTED'].includes(d.status) ? 0 : Number(d.quantity),
    );
    assert(!d.receivedAt || d.createdAt <= d.receivedAt);
  }
  for (const inv of rows.inventory) {
    const related = (d) =>
      inv.eventId === d.eventId && inv.itemTypeId === d.itemTypeId && inv.unitId === d.unitId;
    const donations = rows.donation.filter(related);
    const batches = rows.batch.filter((b) => b.inventoryId === inv.id);
    const reserved = sum(
      batches.filter((b) => b.status !== 'DISTRIBUTED'),
      'quantity',
    );
    const distributed = sum(
      batches.filter((b) => b.status === 'DISTRIBUTED'),
      'quantity',
    );
    const received = sum(donations, 'receivedQuantity');
    assert.equal(Number(inv.receivedQuantity), received);
    assert.equal(Number(inv.distributedQuantity), distributed);
    assert.equal(Number(inv.reservedQuantity), reserved);
    assert.equal(Number(inv.availableQuantity), received - reserved - distributed);
    assert(Number(inv.availableQuantity) >= 0 && !Number(inv.lostQuantity));
  }
  for (const b of rows.batch) {
    const links = rows.tripBatch.filter((l) => l.batchId === b.id);
    const donations = rows.donation.filter((d) => d.batchId === b.id);
    assert(donations.every((d) => d.receivedAt <= b.createdAt));
    assert.equal(sum(donations, 'receivedQuantity'), Number(b.quantity));
    assert.equal(links.length, Number(['ASSIGNED', 'DISTRIBUTED'].includes(b.status)));
    const delivered = rows.distributionRecord.filter((r) => links.some((l) => l.id === r.tripBatchId));
    assert.equal(
      sum(delivered, 'distributedQuantity'),
      b.status === 'DISTRIBUTED' ? Number(b.quantity) : 0,
    );
  }
  for (const role of rows.volunteerRole) {
    assert(
      rows.volunteerApplication.filter((a) => a.volunteerRoleId === role.id && a.status === 'APPROVED')
        .length <= role.quantity,
    );
  }
  for (const t of rows.trip) {
    const crew = rows.tripVolunteer.filter((v) => v.tripId === t.id);
    assert.equal(crew.filter((v) => v.role === 'LEADER').length, 1);
    assert(t.createdAt <= t.departureDate);
    for (const v of crew) {
      const app = rows.volunteerApplication.find((a) => a.id === v.applicationId);
      assert(app.eventId === t.eventId && app.status === 'APPROVED' && app.reviewedAt <= v.assignedAt);
      const attendance = rows.volunteerAttendance.find((a) => a.applicationId === app.id);
      assert.equal(Boolean(attendance), ['COMPLETED', 'IN_TRANSIT'].includes(t.status));
      assert.equal(Boolean(attendance?.checkedOutAt), t.status === 'COMPLETED');
    }
    for (const p of rows.distributionPoint.filter((p) => p.tripId === t.id)) {
      const records = rows.distributionRecord.filter((r) => r.distributionPointId === p.id);
      assert.equal(records.length, t.status === 'COMPLETED' ? 1 : 0);
      if (records.length) {
        assert(p.status === 'DISTRIBUTED' && p.distributedAt <= t.completedAt);
        assert(
          rows.evidence.some(
            (e) =>
              e.distributionRecordId === records[0].id &&
              e.privacyConfirmed &&
              e.reviewStatus === 'APPROVED',
          ),
        );
      }
    }
  }
  for (const e of rows.evidence) {
    assert(
      e.caption.includes('minh họa') && e.imageUrl.startsWith('https://images.unsplash.com/photo-'),
    );
    assert(e.reviewStatus === 'PENDING' ? !e.reviewedAt : e.reviewedAt >= e.uploadedAt);
  }
  const examples = ['PENDING', 'RECEIVED', 'IN_BATCH', 'IN_BATCH', 'DISTRIBUTED', 'DISTRIBUTED'];
  examples.forEach((status, i) => {
    const donation = rows.donation.find((d) => d.trackingId === `DON-2026-DEMO0${i + 1}`);
    assert.equal(donation?.status, status);
    const link = rows.tripBatch.find((l) => l.batchId === donation.batchId);
    const trip = rows.trip.find((t) => t.id === link?.tripId);
    assert.equal(trip?.status, i < 3 ? undefined : i === 3 ? 'IN_TRANSIT' : 'COMPLETED');
  });
}
