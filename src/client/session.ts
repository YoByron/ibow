/**
 * What the browser keeps. The `clientKey` and each order's secret key are credentials (docs/architecture.md): the
 * client key is random, and an order key never goes in a URL the page shows. Today's order keys live in localStorage
 * on the guest's own phone so a closed in-app browser does not lose them (D-107); a kiosk keeps memory only.
 */

/** 16 random bytes (128 bits) as base64url: the idempotency key for one order create. */
export function newClientKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export interface KeyValue {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** Memory only: a kiosk keeps nothing between customers. */
export function memoryStore(): KeyValue {
  const m = new Map<string, string>();
  return {
    get: (k) => m.get(k),
    set: (k, v) => void m.set(k, v),
    remove: (k) => void m.delete(k),
  };
}

/** sessionStorage, which ends with the tab; memory if the browser refuses it (private modes, storage off). */
export function tabStore(storage: Storage | undefined): KeyValue {
  const fallback = memoryStore();
  if (storage === undefined) return fallback;
  const attempt = <T>(fn: () => T, otherwise: () => T): T => {
    try {
      return fn();
    } catch {
      return otherwise();
    }
  };
  return {
    get: (k) =>
      attempt(
        () => storage.getItem(k) ?? undefined,
        () => fallback.get(k),
      ),
    set: (k, v) =>
      attempt(
        () => storage.setItem(k, v),
        () => fallback.set(k, v),
      ),
    remove: (k) =>
      attempt(
        () => storage.removeItem(k),
        () => fallback.remove(k),
      ),
  };
}

export interface OrderRef {
  id: string;
  key: string;
}

/** An order placed from this phone: its ref, its token for the list, and the business day it belongs to. */
export interface TodayRef extends OrderRef {
  token: string;
  day: string;
}

/** The most orders the phone keeps; the same cap `POST /api/orders/mine` takes. */
export const MAX_REFS = 20;
const ORDERS = "ibow.orders";

const isRef = (v: unknown): v is TodayRef => {
  const o = v as Partial<TodayRef> | null;
  return (
    typeof o === "object" &&
    o !== null &&
    typeof o.id === "string" &&
    typeof o.key === "string" &&
    typeof o.token === "string" &&
    typeof o.day === "string"
  );
};

function readAll(kv: KeyValue): TodayRef[] {
  const raw = kv.get(ORDERS);
  if (raw === undefined) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter(isRef).map(({ id, key, token, day }) => ({ id, key, token, day })) : [];
  } catch {
    return [];
  }
}

/** The per-order flags the storefront keeps beside a ref ("pay at the counter", "reviewed"); they go with it. */
const flagKeys = (id: string) => [`ibow.counter.${id}`, `ibow.reviewed.${id}`];

function forget(kv: KeyValue, refs: readonly TodayRef[]): void {
  for (const r of refs) for (const k of flagKeys(r.id)) kv.remove(k);
}

/**
 * Today's orders, newest first. Refs of an earlier business day are dropped for good: the trimmed list is written
 * back and their flags removed, so a key doesn't stay on the phone past its day. A malformed store is empty.
 */
export function loadRefs(kv: KeyValue, today: string): TodayRef[] {
  const all = readAll(kv);
  const kept = all.filter((r) => r.day === today);
  if (kept.length !== all.length) {
    forget(
      kv,
      all.filter((r) => r.day !== today),
    );
    kv.set(ORDERS, JSON.stringify(kept));
  }
  return kept;
}

function store(kv: KeyValue, refs: TodayRef[]): TodayRef[] {
  kv.set(ORDERS, JSON.stringify(refs));
  return refs;
}

/** Adds an order as the newest of today and drops what is older than today or beyond the cap. */
export function addRef(kv: KeyValue, ref: OrderRef & { token: string }, today: string): TodayRef[] {
  const rest = loadRefs(kv, today).filter((r) => r.id !== ref.id);
  return store(kv, [{ id: ref.id, key: ref.key, token: ref.token, day: today }, ...rest].slice(0, MAX_REFS));
}

/** Forgets one order (the server no longer knows it) and its flags. */
export function dropRef(kv: KeyValue, id: string, today: string): TodayRef[] {
  for (const k of flagKeys(id)) kv.remove(k);
  return store(
    kv,
    loadRefs(kv, today).filter((r) => r.id !== id),
  );
}
