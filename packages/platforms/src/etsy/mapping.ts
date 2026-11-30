// Pure mapping from Etsy Open API v3 responses to the adapter contract (ADR-0011, ADR-0018).
// Shapes from the public-data PoC (docs/specs/pebble.md, 2026-11-08) and the v3 reference.
import type {
  AccountData,
  LedgerCategory,
  LedgerEntryData,
  Money,
  OrderData,
  ProductData,
} from '../types.js';

/** Etsy money: `amount / divisor` in `currency_code`. */
export interface EtsyMoney {
  amount?: number;
  divisor?: number;
  currency_code?: string;
}

export interface EtsyShop {
  shop_id: number;
  shop_name?: string;
  title?: string | null;
  url?: string;
  icon_url_fullxfull?: string | null;
  currency_code?: string;
  transaction_sold_count?: number;
  num_favorers?: number;
  review_count?: number | null;
  listing_active_count?: number;
}

export interface EtsyListing {
  listing_id: number;
  title?: string;
  url?: string;
  state?: string;
  price?: EtsyMoney;
  quantity?: number;
  views?: number;
  num_favorers?: number;
  tags?: string[];
  original_creation_timestamp?: number;
  created_timestamp?: number;
  images?: { url_570xN?: string; url_fullxfull?: string }[];
}

export interface EtsyTransaction {
  transaction_id: number;
  listing_id?: number | null;
  title?: string | null;
  quantity?: number;
  price?: EtsyMoney;
}

/** A receipt. Buyer name, email and address exist in the response but are deliberately not mapped. */
export interface EtsyReceipt {
  receipt_id: number;
  status?: string;
  is_paid?: boolean;
  is_shipped?: boolean;
  create_timestamp?: number;
  created_timestamp?: number;
  grandtotal?: EtsyMoney;
  subtotal?: EtsyMoney;
  total_shipping_cost?: EtsyMoney;
  total_tax_cost?: EtsyMoney;
  discount_amt?: EtsyMoney;
  country_iso?: string | null;
  transactions?: EtsyTransaction[];
}

/** Etsy returns titles HTML-escaped (`20&quot; x 20&quot;`). */
export function unescapeHtml(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

const count = (v: number | null | undefined): number | null =>
  typeof v === 'number' && v >= 0 ? v : null;

/** Digits after the decimal point of a currency (USD 2, JPY 0); 2 when unknown. */
export function minorDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** Etsy money → integer minor units of its currency. */
export function money(raw: EtsyMoney | null | undefined): Money | null {
  if (!raw || typeof raw.amount !== 'number' || !raw.divisor || !raw.currency_code) return null;
  const amount = Math.round((raw.amount / raw.divisor) * 10 ** minorDigits(raw.currency_code));
  return { amount, currency: raw.currency_code };
}

const seconds = (ts: number | undefined) => (ts ? new Date(ts * 1000) : undefined);

export function mapShop(raw: EtsyShop, today: string): AccountData {
  const snapshot = (providerKey: string, value: number | null) => ({
    providerKey,
    scope: 'ACCOUNT' as const,
    date: today,
    value,
    dataStatus: value === null ? ('UNAVAILABLE' as const) : ('READY' as const),
  });
  return {
    externalId: String(raw.shop_id),
    username: raw.shop_name,
    displayName: raw.shop_name,
    avatarUrl: raw.icon_url_fullxfull ?? undefined,
    accountType: 'SHOP',
    followersCount: count(raw.num_favorers),
    followingCount: null,
    postsCount: count(raw.listing_active_count),
    metrics: [
      snapshot('transaction_sold_count', count(raw.transaction_sold_count)),
      snapshot('num_favorers', count(raw.num_favorers)),
      snapshot('review_count', count(raw.review_count)),
      snapshot('listing_active_count', count(raw.listing_active_count)),
    ],
  };
}

export function mapListing(raw: EtsyListing): ProductData {
  return {
    externalId: String(raw.listing_id),
    title: unescapeHtml(raw.title?.trim() || String(raw.listing_id)),
    url: raw.url,
    imageUrl: raw.images?.[0]?.url_570xN ?? raw.images?.[0]?.url_fullxfull,
    imageUrls: (raw.images ?? [])
      .map((i) => i.url_fullxfull ?? i.url_570xN)
      .filter((u): u is string => !!u),
    state: raw.state ?? 'active',
    price: money(raw.price),
    quantity: count(raw.quantity),
    views: count(raw.views),
    favorers: count(raw.num_favorers),
    tags: raw.tags ?? [],
    listedAt: seconds(raw.original_creation_timestamp ?? raw.created_timestamp),
  };
}

export function mapReceipt(raw: EtsyReceipt): OrderData {
  const total = money(raw.grandtotal);
  const amount = (m: EtsyMoney | undefined) => money(m)?.amount ?? null;
  return {
    externalId: String(raw.receipt_id),
    orderedAt: seconds(raw.create_timestamp ?? raw.created_timestamp) ?? new Date(0),
    status: raw.status,
    isPaid: raw.is_paid,
    isShipped: raw.is_shipped,
    currency: total?.currency ?? raw.subtotal?.currency_code ?? 'USD',
    total: total?.amount ?? null,
    subtotal: amount(raw.subtotal),
    shipping: amount(raw.total_shipping_cost),
    tax: amount(raw.total_tax_cost),
    discount: amount(raw.discount_amt),
    country: raw.country_iso ?? undefined,
    items: (raw.transactions ?? []).map((t) => ({
      externalId: String(t.transaction_id),
      productExternalId: t.listing_id ? String(t.listing_id) : undefined,
      title: t.title ? unescapeHtml(t.title) : undefined,
      quantity: t.quantity ?? 1,
      price: money(t.price),
    })),
  };
}

export interface EtsyLedgerEntry {
  entry_id: number;
  amount: number;
  currency?: string;
  created_timestamp?: number;
  create_date?: number;
  ledger_type?: string;
  reference_type?: string | null;
  reference_id?: string | number | null;
}

/**
 * Etsy ledger types → our categories (seen on Gushka's shop, 2026-11-08). Payouts and settlement
 * movements (DISBURSE, billing payments, recoupments) are money moving, not income or costs.
 */
const LEDGER_CATEGORIES: Record<string, LedgerCategory> = {
  PAYMENT_GROSS: 'sales',
  sales_tax: 'tax',
  REFUND_GROSS: 'refund',
  sales_tax_refund: 'refund',
  transaction: 'transaction_fee',
  transaction_refund: 'transaction_fee',
  transaction_quantity: 'transaction_fee',
  shipping_transaction: 'transaction_fee',
  shipping_transaction_refund: 'transaction_fee',
  PAYMENT_PROCESSING_FEE: 'processing_fee',
  REFUND_PROCESSING_FEE: 'processing_fee',
  prolist: 'ads',
  offsite_ads_fee: 'ads',
  offsite_ads_fee_refund: 'ads',
  vat_seller_services: 'vat',
  vat_seller_services_refund: 'vat',
  vat_on_processing_fees: 'vat',
  DISBURSE: 'payout',
  DISBURSE2: 'payout',
  billing_payment: 'payout',
  RECOUP: 'payout',
};

export function ledgerCategory(type: string): LedgerCategory {
  const known = LEDGER_CATEGORIES[type];
  if (known) return known;
  // Listing fees: listing, renew_*, auto_renew_* (and their refunds).
  if (/^(auto_)?renew|^listing/.test(type)) return 'listing_fee';
  if (/^vat/.test(type)) return 'vat';
  if (/offsite|prolist/.test(type)) return 'ads';
  if (/^DISBURSE/.test(type)) return 'payout';
  return 'other';
}

/** A ledger entry. `payment_adjustments` (they name buyers' user ids) are deliberately not mapped. */
export function mapLedgerEntry(raw: EtsyLedgerEntry): LedgerEntryData {
  const type = raw.ledger_type ?? 'unknown';
  return {
    externalId: String(raw.entry_id),
    occurredAt: seconds(raw.created_timestamp ?? raw.create_date) ?? new Date(0),
    type,
    category: ledgerCategory(type),
    referenceType: raw.reference_type ?? undefined,
    referenceId:
      raw.reference_id === null || raw.reference_id === undefined
        ? undefined
        : String(raw.reference_id),
    amount: raw.amount,
    currency: raw.currency ?? 'USD',
  };
}

/** Etsy's limits for listing fields (developer docs; tags: letters, digits, spaces, - ' ™ © ®). */
export const ETSY_LIMITS = { title: 140, tags: 13, tag: 20, quantity: 999, sku: 32 } as const;
const TAG = /^[\p{L}\p{N}\s\-'™©®]+$/u;

export type ProductChangeError =
  | 'titleEmpty'
  | 'titleTooLong'
  | 'tooManyTags'
  | 'tagTooLong'
  | 'tagInvalid'
  | 'tagDuplicate'
  | 'priceInvalid'
  | 'quantityInvalid'
  | 'skuTooLong'
  | 'noVariationOnSale';

/** Problems Etsy would reject a change for — checked before anything is sent. */
export function productChangeErrors(changes: {
  title?: string;
  tags?: string[];
  price?: number;
  quantity?: number;
  sku?: string;
  variations?: { price?: number; quantity?: number; enabled?: boolean; sku?: string }[];
}): ProductChangeError[] {
  const errors: ProductChangeError[] = [];
  if (changes.title !== undefined) {
    if (!changes.title.trim()) errors.push('titleEmpty');
    if (changes.title.length > ETSY_LIMITS.title) errors.push('titleTooLong');
  }
  if (changes.tags) {
    if (changes.tags.length > ETSY_LIMITS.tags) errors.push('tooManyTags');
    if (changes.tags.some((t) => t.length > ETSY_LIMITS.tag)) errors.push('tagTooLong');
    if (changes.tags.some((t) => !TAG.test(t))) errors.push('tagInvalid');
    const lower = changes.tags.map((t) => t.toLowerCase());
    if (new Set(lower).size !== lower.length) errors.push('tagDuplicate');
  }
  // Etsy's minimum listing price is 0.20 of the currency (here in minor units: 20).
  if (changes.price !== undefined && (!Number.isInteger(changes.price) || changes.price < 20)) {
    errors.push('priceInvalid');
  }
  if (
    changes.quantity !== undefined &&
    (!Number.isInteger(changes.quantity) ||
      changes.quantity < 0 ||
      changes.quantity > ETSY_LIMITS.quantity)
  ) {
    errors.push('quantityInvalid');
  }
  if (
    (changes.sku !== undefined && changes.sku.trim().length > ETSY_LIMITS.sku) ||
    changes.variations?.some((x) => x.sku !== undefined && x.sku.trim().length > ETSY_LIMITS.sku)
  ) {
    errors.push('skuTooLong');
  }
  if (changes.variations) {
    const v = changes.variations;
    if (v.some((x) => x.price !== undefined && (!Number.isInteger(x.price) || x.price < 20))) {
      if (!errors.includes('priceInvalid')) errors.push('priceInvalid');
    }
    if (
      v.some(
        (x) =>
          x.quantity !== undefined &&
          (!Number.isInteger(x.quantity) || x.quantity < 0 || x.quantity > ETSY_LIMITS.quantity),
      )
    ) {
      if (!errors.includes('quantityInvalid')) errors.push('quantityInvalid');
    }
    // Etsy needs at least one variation on sale.
    if (v.length && v.every((x) => x.enabled === false)) errors.push('noVariationOnSale');
  }
  return errors;
}

/**
 * How the SKUs of a listing are organised: which options they go by and how many SKUs that makes
 * (one per combination of those options' values — two colours × four sizes with SKU by colour is
 * two groups). Without variations, or with SKU by nothing, it is one group.
 */
export function skuStructure(
  variations: { options: { propertyId: string; name: string; value: string }[] }[],
  skuOnProperty: string[],
): { by: string[]; groups: number } {
  const names = new Map<string, string>();
  for (const v of variations) for (const o of v.options) names.set(o.propertyId, o.name);
  const by = skuOnProperty.filter((id) => names.has(id));
  const groups = new Set(
    variations.map((v) =>
      by.map((id) => v.options.find((o) => o.propertyId === id)?.value ?? '').join('\u0000'),
    ),
  );
  return { by: by.map((id) => names.get(id)!), groups: Math.max(groups.size, 1) };
}
