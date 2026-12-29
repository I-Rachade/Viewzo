// Copy of backend/src/market/market-rules.ts.
import { randomInt } from 'node:crypto';
import type { Env } from './env';

/** Address of a shop's picture. */
export const imageUrl = (env: Env, id: string | null | undefined) =>
  id ? `${env.API_PUBLIC_URL ?? 'http://localhost:3001'}/files/shop/${id}` : null;

/** The pictures of a product, the first one being its cover. */
export const imageIds = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

// Links that would clash with pages or read as official.
const RESERVED = new Set([
  'admin',
  'api',
  'aide',
  'boutique',
  'marche',
  'staff',
  'support',
  'viewzo',
]);

/** "Mode & Beauté Lomé" → "mode-beaute-lome". */
export function slugify(name: string) {
  const slug = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug.length >= 3
    ? slug
    : `${slug || 'boutique'}-${randomInt(100, 999)}`;
}

export const isReservedSlug = (slug: string) =>
  RESERVED.has(slug) || slug.startsWith('viewzo');

// No 0/O or 1/I, like the live codes.
const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Order code from the Marché: VZ + 5 characters (lives use 4). */
export function newOrderCode() {
  let code = 'VZ';
  for (let i = 0; i < 5; i++) code += CODE_CHARS[randomInt(CODE_CHARS.length)];
  return code;
}

/** The message the buyer sends to the shop, ready in WhatsApp. */
export function orderMessage(o: {
  code: string;
  name: string;
  variant?: string | null;
  quantity: number;
  unitPrice: number;
  deliveryAddress?: string | null;
}) {
  const lines = [
    `Bonjour, je commande sur Viewzo Marché (code ${o.code}) :`,
    `${o.quantity} × ${o.name}${o.variant ? ` (${o.variant})` : ''}`,
    `Total : ${formatFcfa(o.unitPrice * o.quantity)}`,
  ];
  if (o.deliveryAddress) {
    lines.push(`Livraison Zedeka à : ${o.deliveryAddress}`);
  }
  return lines.join('\n');
}

export function formatFcfa(amount: number) {
  return `${amount.toLocaleString('fr-FR').replace(/\s/g, ' ')} FCFA`;
}

export function whatsappOrderLink(whatsapp: string, message: string) {
  return `https://wa.me/${whatsapp.replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;
}

export interface Variant {
  name: string;
  values: string[];
}

/** Trims names and values, drops empty and repeated ones. */
export function cleanVariants(raw: Variant[] = []): Variant[] {
  return raw
    .map((v) => ({
      name: v.name.trim(),
      values: [...new Set(v.values.map((x) => x.trim()).filter(Boolean))],
    }))
    .filter((v) => v.name && v.values.length);
}

/** "@ma.boutique" → "ma.boutique"; empty → null. */
export function normalizeTiktok(raw?: string | null) {
  const v = raw?.trim().replace(/^@/, '');
  return v ? v : null;
}

// Zedeka delivers in Greater Lomé (Togo): pickup and drop-off must be inside.
export const ZEDEKA_AREA = {
  minLat: 6.08,
  maxLat: 6.35,
  minLng: 1.05,
  maxLng: 1.45,
};

export const inZedekaArea = (lat?: number | null, lng?: number | null) =>
  lat != null &&
  lng != null &&
  lat >= ZEDEKA_AREA.minLat &&
  lat <= ZEDEKA_AREA.maxLat &&
  lng >= ZEDEKA_AREA.minLng &&
  lng <= ZEDEKA_AREA.maxLng;

// Held a few days before withdrawal, until Zedeka pays Viewzo the cash.
export const DELIVERY_CREDIT_HOLD_MS = 3 * 24 * 3600 * 1000;
