import type { EventsTools } from './tools/events-tools.js';
import type { CampaignRecommendationPayload } from './ai.service.js';

type EventResult = Awaited<ReturnType<EventsTools['searchEvents']>>['events'][number];

export interface DonationEvidenceRequest {
  trackingId?: string;
}

export function normalizeQuestion(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/đ/g, 'd').replace(/[^a-z0-9-]+/g, ' ').trim();
}

export function requestedTrackingId(message: string) {
  return message.match(/\b(?:TRK|DON|AID|OA)(?:-[a-z0-9]+)+\b/i)?.[0].toUpperCase();
}

export function asksForEvidence(text: string) {
  const question = normalizeQuestion(text);
  if (/\b(cach|huong dan|tai len|up|upload|chup|duyet|xoa|la gi|tai sao|vi sao)\b/.test(question)) return false;
  const proof = /\b(minh chung|bang chung|minh bach|ban giao|phat qua|trao tang)\b/.test(question);
  const photo = /\b(anh|hinh|photos?|images?)\b/.test(question);
  const ownDonation = /\b(quyen gop|hien vat|dong gop|ung ho|don hang|donation|cua toi|cua minh)\b/.test(question);
  return (photo && (proof || ownDonation || !!requestedTrackingId(text))) ||
    (proof && /\b(xem|hien thi|gui|tim)\b/.test(question) && (ownDonation || !!requestedTrackingId(text)));
}

// Only plain list requests bypass Gemini. Retain its filters and reasoning for
// questions about locations, specific items, comparisons or recommendations.
export function plainCampaignSearch(text: string) {
  const question = normalizeQuestion(text);
  if (!/^(?:(?:hien thi|liet ke|tim|cho toi xem|cho minh xem|xem|co|danh sach|tat ca|cac|nhung) )*chien dich(?: cuu tro)?(?: nao)? (?:dang )?(?:dien ra|phat dong|mo|hoat dong)(?: hien nay| hien tai| nao)?$/.test(question)) return null;
  return { ongoing: question.includes('dien ra') || question.includes('hoat dong') };
}

export function appendCampaignCards(events: EventResult[], cards: CampaignRecommendationPayload[]) {
  for (const event of events) {
    if (cards.some((card) => card.id === event.id)) continue;
    const needs = event.needs.filter((need) => need.remaining > 0).map((need) => ({
      item: need.item,
      unit: need.unit,
      remaining: need.remaining,
    }));
    const open = event.status === 'PUBLISHED' && event.statusLabel !== 'Đã kết thúc';
    cards.push({
      id: event.id,
      title: event.title,
      organization: event.organization.name,
      location: event.location,
      dateRange: event.dateRange,
      status: event.statusLabel,
      category: event.category,
      summary: event.description?.trim() || event.needsSummary,
      needs,
      href: event.href,
      imageUrl: event.imageUrl?.trim() || undefined,
      volunteerHref: open ? `/volunteer/apply/${event.id}` : undefined,
      donateHref: open && needs.length ? `/donate/${event.id}` : undefined,
      volunteerRoles: open ? event.volunteerRoles.map(({ name, remainingSlots }) => ({ name, remainingSlots })) : [],
      accentVariant: (['forest', 'amber', 'mint'] as const)[cards.length % 3],
      isSampleData: false,
    });
  }
}
