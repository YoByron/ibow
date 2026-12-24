/**
 * The staff screens, one page at `/staff`: sign in, then the counter (`#/counter`) or one station (`#/station/<id>`).
 * Built for one hand on a cheap phone: big targets, one column, and anything staff must act on can also be spoken.
 */

import {
  BATCH_TEMPLATES,
  type BatchTemplate,
  displayBatch,
  groupBatch,
  openBatch,
  renderBatch,
} from "../core/batches.ts";
import type { CalendarEvent } from "../core/calendar.ts";
import type { CatalogItem, StationView, Zone } from "../core/config.ts";
import { floorState, mineFirst, type Runners } from "../core/floor.ts";
import { type StaffChip, unanswered } from "../core/messages.ts";
import { formatMoney, formatPrice } from "../core/money.ts";
import { isReady, onOpenRoomBill, UNDO_WINDOW_MS } from "../core/orders.ts";
import type { PaymentMethod } from "../core/payments.ts";
import { type RunnerOrder, runnerOrders } from "../core/runner.ts";
import { searchFirst } from "../core/search.ts";
import { orderNumber, orderNumbers } from "../core/tokens.ts";
import type { StaffOrderView, StationLine, StationOrderView } from "../core/views.ts";
import { announce, primeSound } from "./alerts.ts";
import { ApiFailure, api, serverNow } from "./api.ts";
import { addOne, type Cart, cartTotal, itemCount, qtyOf, setQty } from "./cart.ts";
import { cashOptions, changeDue } from "./cash.ts";
import { extraGroupsOf, extraOptions, findItem, priceOfLine, type StoreCatalog, visibleCategories } from "./catalog.ts";
import { demoNote, demoRoles } from "./demo-note.ts";
import { type Child, h, mount } from "./dom.ts";
import { eventCardSlot, reloadEvents, showSplashEvent } from "./events.ts";
import { eventsBody } from "./events-editor.ts";
import { te } from "./events-strings.ts";
import { followStream, type OrderEvent } from "./live.ts";
import { openOptions } from "./options-sheet.ts";
import { printTickets, type Ticket } from "./print.ts";
import { qrSvg } from "./qr.ts";
import { newClientKey, tabStore } from "./session.ts";
import { floorBlocks } from "./staff-floor.ts";
import { managerBody } from "./staff-manager.ts";
import { refundBlock } from "./staff-refund.ts";
import { roomsBody } from "./staff-rooms.ts";
import { sectionsBody } from "./staff-sections.ts";
import { t } from "./staff-strings.ts";
import { messageText, threadBlock } from "./staff-thread.ts";
import { lang } from "./strings.ts";
import { startTimers, timer } from "./timers.ts";
import { roundButton, button as uiButton } from "./ui/button.ts";
import { pill } from "./ui/chip.ts";
import { appHeader } from "./ui/header.ts";
import { icon, iconRef } from "./ui/icon.ts";
import { keypad } from "./ui/keypad.ts";
import { type SearchBox, searchBox } from "./ui/search.ts";
import { transition, watchBoot } from "./ui/shell.ts";
import { stat } from "./ui/stat.ts";
import { FALLBACK, initMode, loadThemeInfo, type ThemeInfo, toggleMode, watchTheme } from "./ui/theme-client.ts";
import { browserVoice } from "./voice.ts";

watchBoot();
showSplashEvent();

interface StaffCatalog extends StoreCatalog {
  business: StoreCatalog["business"] & { timeZone: string; lateMinutes: number; cashShortcutsMinor?: number[] };
}

interface StationInfo {
  id: string;
  name: string;
  view: StationView;
  speak: boolean;
  print: "ticket-80mm" | null;
  /** The categories it makes, in order: the first one's icon stands for the station on its tile. */
  categories?: string[];
}

const root = document.getElementById("app") as HTMLElement;
const locale = navigator.language;
const template = BATCH_TEMPLATES[lang] as BatchTemplate;
const voice = browserVoice(tabStore(localStorageOrUndefined()), lang);
const cleanup: (() => void)[] = [];
let generation = 0;
let catalog: StaffCatalog;
let theme: ThemeInfo = FALLBACK;
let stations: StationInfo[] = [];
/** What this staff member may open: station staff see only stations. */
let access: "counter" | "station" | "all" = "all";
/** Whether this person may refund, and up to what on one order (from `/api/me`). */
let refunds: { can: boolean; limitMinor?: number | undefined } = { can: false };
/** The powers of the signed-in level (`/api/me`), so a screen shows only what this person may open. */
let powers: readonly string[] = [];
/** Who is signed in (`/api/me`): the runner screen puts their own sections first (D-103). */
let signedIn = "";

function localStorageOrUndefined(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

const money = (minor: number) => formatPrice(minor, catalog.business.currency, locale);
/** The change to hand back keeps every digit. */
const exactMoney = (minor: number) => formatMoney(minor, catalog.business.currency, locale);
const price = (itemId: string, size?: string, extras?: readonly string[]) => priceOfLine(catalog, itemId, size, extras);
const max = () => catalog.business.maxQtyPerLine;
/** The business's late time in ms: a timer turns amber past half of it and red past it (D-105). */
const lateMs = () => catalog.business.lateMinutes * 60_000;
const clock = (at: number) =>
  new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: catalog.business.timeZone }).format(
    at,
  );

/**
 * Sounds and speaks a guest's new message on this screen when it is meant for it (D-104): `forMe` reads the message's
 * `to` (the runner it went to; absent, everyone). Only messages newer than the screen's copy of the order count.
 */
function speakMessage(
  before: { messages?: StaffOrderView["messages"] } | undefined,
  after: StaffOrderView,
  forMe: (to: string | undefined) => boolean,
): void {
  const seen = before?.messages?.at(-1)?.at ?? Number.NEGATIVE_INFINITY;
  const fresh = (after.messages ?? []).filter((m) => m.at > seen && m.from === "guest" && forMe(m.to)).at(-1);
  if (fresh === undefined) return;
  const text = t("messageAlert", { token: after.token, spot: after.spot ?? "", text: messageText(fresh) });
  announce(text, "");
  if (!voice.muted()) voice.say(text);
}

/** The reply route for a card's thread. */
const replyTo = (id: string, body: { chip: StaffChip } | { text: string }) =>
  api<{ order: StaffOrderView }>("POST", `/api/orders/${encodeURIComponent(id)}/reply`, { body });

/** A card's badge while its guest waits for an answer. */
function messageBadge(o: { token: string; messages?: StaffOrderView["messages"] }): Child {
  return (
    unanswered(o) &&
    h("span", { class: "chip warn msg-badge", "data-testid": `msg-badge-${o.token}` }, icon("bell"), t("messageBadge"))
  );
}
const stationName = (id: string) => stations.find((s) => s.id === id)?.name ?? id;
/** One line as text for screens and speech: the item and size, its extras, then the note. */
const lineText = (l: {
  qty: number;
  name: string;
  size?: string;
  extras?: readonly { name: string }[];
  note?: string;
}) =>
  t("lineQty", {
    qty: String(l.qty),
    name: [
      l.size === undefined ? l.name : `${l.name} (${l.size})`,
      l.extras === undefined || l.extras.length === 0 ? "" : l.extras.map((e) => e.name).join(" + "),
      l.note === undefined ? "" : `"${l.note}"`,
    ]
      .filter((p) => p !== "")
      .join(" · "),
  });

function failureText(e: unknown): string {
  if (!(e instanceof ApiFailure)) return t("failed");
  if (e.code === "network") return t("offline");
  if (e.code === "bad_pin") return t("badPin");
  if (e.code === "rate_limited") return t("tooManyTries");
  return `${t("failed")} (${e.code})`;
}

function stop(): void {
  for (const fn of cleanup.splice(0)) fn();
}

/** Re-render keeps focus on the control that had it, found again by its `data-key`. */
function keepFocus(render: () => void): void {
  const key = (document.activeElement as HTMLElement | null)?.dataset?.key;
  render();
  if (key !== undefined) (root.querySelector(`[data-key="${CSS.escape(key)}"]`) as HTMLElement | null)?.focus();
}

/** A button that reports a failure in `error` and stays disabled while its call runs. */
function action(label: string, key: string, run: () => Promise<unknown>, error: HTMLElement, cls = ""): HTMLElement {
  const b = h("button", { type: "button", class: cls, "data-key": key }, label);
  b.addEventListener("click", async () => {
    b.disabled = true;
    error.textContent = "";
    try {
      await run();
    } catch (e) {
      error.textContent = failureText(e);
    } finally {
      b.disabled = false;
    }
  });
  return b;
}

/** A screen's one search control (D-106), made once; every change redraws the list with the matches on top. */
function screenSearch(rerender: () => void): SearchBox {
  return searchBox({
    labels: {
      search: t("searchOrders"),
      placeholder: t("searchPlaceholder"),
      keypad: t("searchKeypad"),
      clear: t("searchClear"),
      delete: t("pinDelete"),
    },
    onChange: () => keepFocus(rerender),
  });
}

/** Says so when a search finds nothing, so an empty query and a missed one never look alike. */
function noMatch(query: string, found: number): Child {
  const q = query.trim();
  return q !== "" && found === 0 && h("p", { class: "hint", role: "status" }, t("noOrderMatch", { q }));
}

/** Marks a card a search found. */
function ringed(el: HTMLElement, matched: boolean): HTMLElement {
  if (matched) el.classList.add("match");
  return el;
}

/** Sets the accessible name of a button whose visible text is a symbol. */
function labelled(name: string, button: HTMLElement): HTMLElement {
  button.setAttribute("aria-label", name);
  return button;
}

function header(title: string, subtitle?: string): HTMLElement {
  const mute = h(
    "button",
    {
      type: "button",
      class: "rbtn",
      "aria-label": t("muteVoice"),
      "aria-pressed": String(voice.muted()),
      on: {
        click: () => {
          voice.setMuted(!voice.muted());
          mute.setAttribute("aria-pressed", String(voice.muted()));
        },
      },
    },
    icon("speaker_high_volume"),
  );
  const rate = h(
    "select",
    { "aria-label": t("speechRate"), on: { change: () => voice.setRate(Number(rate.value)) } },
    ...[0.75, 1, 1.25, 1.5].map((r) => h("option", { value: String(r), selected: voice.rate() === r }, `${r}×`)),
  );
  const day = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: catalog.business.timeZone,
  }).format(Date.now());
  return appHeader({
    title,
    titleHref: "#/",
    subtitle: subtitle ?? `${title === catalog.business.name ? t("staffTitle") : catalog.business.name} · ${day}`,
    style: theme.header.style,
    logo: theme.logo,
    actions: [
      h("span", { class: "voice" }, mute, rate),
      theme.features.darkToggle && roundButton(t("darkMode"), icon("crescent_moon"), () => void toggleMode()),
      roundButton(t("signOut"), icon("locked"), async () => {
        await api("POST", "/api/logout").catch(() => undefined);
        location.hash = "#/";
        void start();
      }),
    ],
  });
}

/**
 * Browsers let a page play sound and speech only after a tap on it, so a screen opened straight from a link or a
 * reload mid-shift asks for one tap first. Tracked here rather than with `navigator.userActivation`, which some
 * browsers lack and headless ones report as already active.
 */
let tapped = false;
for (const type of ["pointerdown", "keydown"]) {
  window.addEventListener(
    type,
    () => {
      tapped = true;
    },
    { capture: true },
  );
}

function startGate(then: () => void): void {
  if (tapped) {
    then();
    return;
  }
  mount(
    root,
    h(
      "main",
      { class: "gate" },
      h("span", { class: "gate-ic", "aria-hidden": "true" }, icon("bell")),
      h("h1", {}, t("startTitle")),
      h("p", { class: "muted" }, t("startSub")),
      uiButton(
        {
          kind: "primary",
          onClick: () => {
            primeSound();
            then();
          },
        },
        t("startShift"),
      ),
    ),
  );
}

// ── Sign in and choose a screen ────────────────────────────────────────────────────────────────────────────────────

function loginView(): void {
  const error = h("p", { class: "error", role: "alert" });
  const user = h("input", { name: "user", autocomplete: "username", autocapitalize: "none", required: true });
  const pin = h("input", {
    name: "pin",
    type: "password",
    inputmode: "numeric",
    autocomplete: "current-password",
    required: true,
  });
  const pad = keypad({
    max: 12,
    input: pin,
    labels: { clear: t("pinClear"), delete: t("pinDelete"), digit: (n) => n },
    onChange: () => {
      error.textContent = "";
    },
    onEnter: () => form.requestSubmit(),
  });
  const form = h(
    "form",
    { class: "login" },
    h("label", {}, t("staffUser"), user),
    h("label", { class: "sr-only" }, t("pin"), pin),
    pad.el,
    uiButton({ kind: "accent", type: "submit" }, t("signIn")),
    error,
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    primeSound();
    error.textContent = "";
    try {
      await api("POST", "/api/login", { body: { user: user.value.trim(), pin: pin.value } });
      void start();
    } catch (err) {
      error.textContent = failureText(err);
      pad.clear();
    }
  });
  mount(
    root,
    h(
      "div",
      { class: "pin-screen" },
      theme.header.style === "awning" &&
        h("div", { class: "awning-wrap", "aria-hidden": "true" }, h("div", { class: "awning" })),
      h("span", { class: "logo" }, icon("teacup_without_handle")),
      h("h1", {}, catalog.business.name),
      h("p", { class: "sub" }, t("pinSubtitle")),
      form,
      // A demo fills in the role its link was for (a station's link signs in a station), and offers the others (D-098).
      demoNote("staff", (info) => {
        const want = location.hash.startsWith("#/station") ? "station" : "counter";
        const s = info.staff.find((x) => x.role === want) ?? info.staff[0];
        if (s !== undefined && user.value === "" && pad.value() === "") {
          user.value = s.id;
          pad.fill(s.pin);
        }
        return demoRoles(info, (x) => {
          user.value = x.id;
          pad.fill(x.pin);
          form.requestSubmit();
        });
      }),
    ),
  );
}

/** One screen of the staff app as a tile: icon, name and what it is for. Its accessible name is the screen's name. */
/** A station's tile icon: its first category's (a theme's category icon included), so six kitchens don't look alike. */
function stationIcon(s: StationInfo): Node {
  const cat = catalog.categories.find((c) => c.id === s.categories?.[0]);
  const ref = cat === undefined ? undefined : theme.categoryIcons[cat.id];
  return iconRef(ref ?? { icon: cat?.icon ?? "cooking" });
}

function screenTile(href: string, title: string, hint: string, glyph: string | Node, main = false): HTMLElement {
  return h(
    "a",
    { class: `tile${main ? " main" : ""}`, href, "aria-label": title },
    h("span", { class: "tile-ic", "aria-hidden": "true" }, typeof glyph === "string" ? icon(glyph) : glyph),
    h("span", { class: "tile-tx" }, h("b", {}, title), h("small", {}, hint)),
    h("span", { class: "tile-go", "aria-hidden": "true" }, "›"),
  );
}

function chooserView(): void {
  mount(
    root,
    header(catalog.business.name),
    h(
      "main",
      { class: "chooser" },
      eventCardSlot(),
      h("h2", {}, t("chooseScreen")),
      h(
        "div",
        { class: "tiles" },
        access !== "station" && screenTile("#/counter", t("counterTitle"), t("counterHint"), "receipt", true),
        access !== "station" && screenTile("#/runner", t("runnerTitle"), t("runnerHint"), "map_pin"),
        access !== "station" && hasRooms() && screenTile("#/rooms", t("roomsTitle"), t("roomsHint"), "bell"),
        access !== "station" && hasSpots() && screenTile("#/floor", t("floorTitle"), t("floorHint"), "map_pin"),
        powers.includes("sections.edit") &&
          screenTile("#/sections", t("sectionsTitle"), t("sectionsHint"), "clipboard"),
        powers.includes("menu.switch") && screenTile("#/manager", t("managerTitle"), t("managerHint"), "clipboard"),
        ...stations.map((s) =>
          screenTile(`#/station/${encodeURIComponent(s.id)}`, s.name, t("stationHint"), stationIcon(s)),
        ),
      ),
    ),
  );
}

// ── Counter ────────────────────────────────────────────────────────────────────────────────────────────────────────

type Tab = "pending" | "preparing" | "ready";

function tabOf(o: StaffOrderView): Tab {
  if (isReady(o)) return "ready";
  return o.status === "pending" ? "pending" : "preparing";
}

function receipt(o: StaffOrderView): Ticket {
  const paid = o.payment.state === "confirmed" ? o.payment.amountMinor : 0;
  return {
    kind: "receipt",
    business: catalog.business.name,
    token: o.token,
    at: o.createdAt,
    timeZone: catalog.business.timeZone,
    ...(o.customerName === undefined ? {} : { customerName: o.customerName }),
    ...(o.spot === undefined ? {} : { spot: o.spot }),
    lines: o.lines.map((l) => ({
      name: l.name,
      qty: l.qty,
      unitMinor: l.unitMinor,
      ...(l.size === undefined ? {} : { size: l.size }),
      ...(l.extras === undefined ? {} : { extras: l.extras.map((e) => e.name) }),
      ...(l.note === undefined ? {} : { note: l.note }),
    })),
    money: {
      currency: o.currency,
      totalMinor: o.totalMinor,
      paidMinor: paid,
      dueMinor: Math.max(0, o.outstandingMinor),
    },
  };
}

/** The quick-order panel: a walk-in's new order, or staff adding lines to an open one. */
interface Quick {
  addTo?: StaffOrderView;
  cart: Cart;
  categoryId?: string;
  step: "pick" | "cash" | "upi";
  received?: number;
  /** Where the customer will sit, as a spot id; optional. */
  spot?: string;
  /** The walk-in order once created, so a retried payment can't create it twice. */
  created?: { order: StaffOrderView; key: string };
  clientKey: string;
}

async function counterView(): Promise<void> {
  const gen = ++generation;
  const snap = await api<{ orders: StaffOrderView[]; lastEventId: number }>("GET", "/api/orders");
  if (gen !== generation) return;
  // The counter works open orders; a completed one in the snapshot (its guest waits for an answer, D-104) is the runner's.
  const orders = new Map(snap.orders.filter((o) => o.status !== "completed").map((o) => [o.id, o]));
  /** Completed in the last 5 minutes, so a wrong "collected" can be undone. */
  const recent = new Map<string, StaffOrderView>();
  let tab: Tab = "pending";
  const search = screenSearch(() => render());
  let cashFor: { id: string; received?: number } | undefined;
  let quick: Quick | undefined;
  const error = h("p", { class: "error", role: "alert" });
  const drafts = new Map<string, string>();

  const apply = (o: StaffOrderView) => {
    if (o.status === "completed") {
      orders.delete(o.id);
      recent.set(o.id, o);
    } else {
      recent.delete(o.id);
      orders.set(o.id, o);
    }
  };
  const post = async (path: string, body?: unknown) => {
    const r = await api<{ order: StaffOrderView }>("POST", path, body === undefined ? {} : { body });
    apply(r.order);
    render();
    return r.order;
  };
  const path = (o: StaffOrderView, rest: string) => `/api/orders/${encodeURIComponent(o.id)}/${rest}`;

  function paymentBlock(o: StaffOrderView): Child {
    const p = o.payment;
    const due = o.outstandingMinor;
    if (due <= 0) return h("p", { class: "paid" }, t("paidLabel", { amount: money(o.totalMinor) }));
    // A room's bill is taken at checkout, in Rooms, never here (D-082).
    if (onOpenRoomBill(o)) {
      return h("p", { class: "hint room-bill" }, t("onRoomBill", { spot: o.spot ?? o.roomBill?.room ?? "" }));
    }
    const topUp = p.state === "confirmed";
    const confirm = (method: PaymentMethod) =>
      post(path(o, topUp ? "topup" : "confirm"), { method, amountMinor: due }).then(() => {
        cashFor = undefined;
      });
    const parts: Child[] = [
      h("p", { class: "due" }, topUp ? t("topUpDue", { amount: money(due) }) : t("due", { amount: money(due) })),
      p.state === "claimed" && h("p", { class: "hint" }, t("claimedUpi", { amount: money(p.amountMinor) })),
    ];
    if (cashFor?.id === o.id) {
      const closeSheet = () => {
        cashFor = undefined;
        keepFocus(render);
      };
      parts.push(
        h("div", { class: "scrim", on: { click: closeSheet } }),
        h(
          "div",
          { class: "sheet cash-sheet", role: "dialog", "aria-label": t("cashReceived") },
          h("div", { class: "grab" }),
          h(
            "div",
            { class: "sheet-head" },
            h("span", { class: "token" }, orderNumber(o.token)),
            h(
              "div",
              { class: "tt" },
              h("h2", {}, t("collectCash")),
              h("p", {}, o.lines.map((l) => lineText(l)).join(", ")),
            ),
            h("button", { type: "button", class: "xbtn", "aria-label": t("cancel"), on: { click: closeSheet } }, "×"),
          ),
          h(
            "div",
            { class: "due-tiles" },
            h("div", {}, h("small", {}, t("totalDue")), h("b", {}, money(due))),
            changeTile(due, cashFor.received),
          ),
          cashPanel(
            due,
            cashFor.received,
            (m) => {
              cashFor = { id: o.id, received: m };
              keepFocus(render);
            },
            false,
          ),
          action(t("confirmCash", { amount: money(due) }), `cash-ok-${o.id}`, () => confirm("cash"), error, "primary"),
        ),
      );
    } else {
      parts.push(
        h(
          "div",
          { class: "row" },
          h(
            "button",
            {
              type: "button",
              "data-key": `cash-${o.id}`,
              on: {
                click: () => {
                  cashFor = { id: o.id };
                  keepFocus(render);
                },
              },
            },
            t("cashReceived"),
          ),
          action(t("upiReceived"), `upi-${o.id}`, () => confirm("upi"), error),
          catalog.payments.card === true && action(t("cardReceived"), `card-${o.id}`, () => confirm("card"), error),
        ),
      );
    }
    return h("div", { class: "pay-block" }, ...parts);
  }

  function card(o: StaffOrderView): HTMLElement {
    const last = o.history.at(-1);
    const canUndo = last !== undefined && serverNow() - last.at <= UNDO_WINDOW_MS;
    const next =
      o.status === "pending"
        ? action(t("startPreparing"), `adv-${o.id}`, () => post(path(o, `advance?from=${o.status}`)), error, "primary")
        : action(t("markDone"), `adv-${o.id}`, () => post(path(o, `advance?from=${o.status}`)), error, "primary");
    return h(
      "article",
      { class: `order-card${isReady(o) ? " is-ready" : ""}`, "data-testid": `order-${o.token}` },
      h(
        "div",
        { class: "card-head" },
        h("span", { class: "token" }, orderNumber(o.token)),
        o.customerName !== undefined && h("span", {}, o.customerName),
        o.spot !== undefined && h("span", { class: "spot-badge" }, o.spot),
        isReady(o) && h("span", { class: "badge ready" }, t("readyBadge")),
        messageBadge(o),
        timer(o.createdAt, serverNow(), lateMs()),
      ),
      threadBlock(o, {
        reply: async (body) => {
          apply((await replyTo(o.id, body)).order);
          keepFocus(render);
        },
        action: (label, key, run, cls = "") => action(label, key, run, error, cls),
        drafts,
        clock,
      }),
      h(
        "ul",
        { class: "lines" },
        ...o.lines.map((l, i) =>
          h(
            "li",
            { class: l.served ? "served" : "" },
            h("span", { class: "line-name" }, lineText(l)),
            h(
              "span",
              { class: "hint" },
              stationName(l.stationId),
              " · ",
              l.served ? t("servedBadge") : l.ready ? t("readyBadge") : t("waitingBadge"),
            ),
            !l.served && action(t("serve"), `serve-${o.id}-${i}`, () => post(path(o, `lines/${i}/served`)), error),
          ),
        ),
      ),
      paymentBlock(o),
      refundBlock(o, {
        currency: catalog.business.currency,
        money,
        methods: catalog.payments.card === true ? ["cash", "upi", "card"] : ["cash", "upi"],
        canRefund: refunds.can,
        limitMinor: refunds.limitMinor,
        give: (order, b) => post(path(order, "refund"), b),
        action: (label, key, run, cls = "") => action(label, key, run, error, cls),
        rerender: () => keepFocus(render),
      }),
      next,
      h(
        "div",
        { class: "row" },
        h(
          "button",
          {
            type: "button",
            "data-key": `call-${o.id}`,
            on: { click: () => voice.say(t("callText", { token: o.token })) },
          },
          t("callToken"),
        ),
        h(
          "button",
          {
            type: "button",
            "data-key": `add-${o.id}`,
            on: {
              click: () => {
                quick = { addTo: o, cart: [], step: "pick", clientKey: newClientKey() };
                render();
              },
            },
          },
          t("addItems"),
        ),
        h(
          "button",
          { type: "button", "data-key": `print-${o.id}`, on: { click: () => printTickets([receipt(o)], locale) } },
          t("printReceipt"),
        ),
        canUndo && action(t("undo"), `undo-${o.id}`, () => post(path(o, "undo")), error),
      ),
    );
  }

  function render(): void {
    if (gen !== generation) return;
    if (quick) {
      quickView();
      return;
    }
    const all = [...orders.values()];
    const count = (x: Tab) => all.filter((o) => tabOf(o) === x).length;
    const tabButton = (x: Tab, label: string) =>
      h(
        "button",
        {
          type: "button",
          class: `sg ${x}`,
          "data-key": `tab-${x}`,
          "aria-pressed": String(tab === x),
          "aria-label": label,
          on: {
            click: () => {
              tab = x;
              keepFocus(render);
            },
          },
        },
        h("b", {}, String(count(x))),
        h("small", {}, label.replace(/\s*\d+\s*$/, "")),
      );
    // A search looks in every tab: what it finds goes on top, then this tab's queue as it was (D-106).
    const inTab = all.filter((o) => tabOf(o) === tab);
    const found = searchFirst(all, search.value()).matched;
    const shown = [...all.filter((o) => found.has(o)), ...inTab.filter((o) => !found.has(o))];
    const now = serverNow();
    for (const [id, o] of recent) {
      const at = o.history.at(-1)?.at ?? 0;
      if (now - at > UNDO_WINDOW_MS) recent.delete(id);
    }
    mount(
      root,
      header(t("counterTitle")),
      h(
        "main",
        { class: "counter" },
        h(
          "button",
          {
            type: "button",
            class: "primary",
            "data-key": "new-order",
            on: {
              click: () => {
                quick = { cart: [], step: "pick", clientKey: newClientKey() };
                render();
              },
            },
          },
          t("walkIn"),
        ),
        h(
          "div",
          { class: "seg", role: "group" },
          tabButton("pending", t("tabPending", { n: String(count("pending")) })),
          tabButton("preparing", t("tabPreparing", { n: String(count("preparing")) })),
          tabButton("ready", t("tabReady", { n: String(count("ready")) })),
        ),
        search.el,
        noMatch(search.value(), found.size),
        error,
        ...(shown.length === 0
          ? [h("p", { class: "empty" }, t("noOrders"))]
          : shown.map((o) => ringed(card(o), found.has(o)))),
        recent.size > 0 && h("h2", {}, t("recentlyDone")),
        ...[...recent.values()].map((o) =>
          h(
            "div",
            { class: "row recent", "data-testid": `done-${o.token}` },
            h("span", { class: "token" }, orderNumber(o.token)),
            action(t("undo"), `undo-${o.id}`, () => post(path(o, "undo")), error),
          ),
        ),
      ),
    );
  }

  function quickView(): void {
    const q = quick as Quick;
    const total = cartTotal(q.cart, price);
    const close = () => {
      quick = undefined;
      render();
    };
    const lines = () =>
      q.cart.map((l) => ({
        itemId: l.itemId,
        qty: l.qty,
        ...(l.size === undefined ? {} : { size: l.size }),
        ...(l.extras === undefined ? {} : { extras: l.extras }),
        ...(l.note === undefined ? {} : { note: l.note }),
      }));
    const createOnce = async () => {
      if (q.created) return q.created;
      const r = await api<{ order: { id: string }; key: string }>("POST", "/api/orders", {
        body: { clientKey: q.clientKey, lines: lines(), ...(q.spot === undefined ? {} : { spot: q.spot }) },
      });
      const full = await api<{ order: StaffOrderView }>("GET", `/api/orders/${encodeURIComponent(r.order.id)}`);
      apply(full.order);
      q.created = { order: full.order, key: r.key };
      return q.created;
    };
    const pay = async (method: PaymentMethod) => {
      const c = await createOnce();
      await api("POST", `/api/orders/${encodeURIComponent(c.order.id)}/confirm`, {
        body: { method, amountMinor: c.order.totalMinor },
      }).then((r) => apply((r as { order: StaffOrderView }).order));
      quick = undefined;
      tab = "pending";
      render();
    };

    const body: Child[] = [];
    if (q.step === "pick") {
      const chips = visibleCategories(catalog.categories);
      if (catalog.zones !== undefined && catalog.zones.length > 0 && !q.addTo) {
        body.push(
          h(
            "label",
            { class: "field" },
            t("spotLabel"),
            h(
              "select",
              {
                "data-key": "walk-in-spot",
                on: {
                  change: (e) => {
                    const v = (e.target as HTMLSelectElement).value;
                    if (v === "") delete q.spot;
                    else q.spot = v;
                  },
                },
              },
              h("option", { value: "" }, t("spotNone")),
              ...catalog.zones.map((z) =>
                h(
                  "optgroup",
                  { label: z.name },
                  ...z.spots.map((sp) => h("option", { value: sp.id, selected: sp.id === q.spot }, sp.label)),
                ),
              ),
            ),
          ),
        );
      }
      body.push(
        h(
          "div",
          { class: "chips", role: "group", "aria-label": t("categories") },
          h(
            "button",
            {
              type: "button",
              class: "chip",
              "data-key": "cat-all",
              "aria-pressed": String(q.categoryId === undefined),
              on: {
                click: () => {
                  delete q.categoryId;
                  keepFocus(render);
                },
              },
            },
            t("allCategories"),
          ),
          ...chips.map((c) =>
            h(
              "button",
              {
                type: "button",
                class: "chip",
                "data-key": `cat-${c.id}`,
                "aria-pressed": String(q.categoryId === c.id),
                on: {
                  click: () => {
                    q.categoryId = c.id;
                    keepFocus(render);
                  },
                },
              },
              c.name,
            ),
          ),
        ),
      );
      const add = (itemId: string, size?: string) => {
        q.cart = addOne(q.cart, itemId, size, max());
        keepFocus(render);
      };
      const choose = (item: CatalogItem) =>
        openOptions({
          catalog,
          item,
          money,
          room: (c) => max() - qtyOf(q.cart, item.id, c.size, c),
          t: t as (key: string, vars?: Record<string, string>) => string,
          onAdd: (c) => {
            q.cart = setQty(q.cart, item.id, c.size, qtyOf(q.cart, item.id, c.size, c) + c.qty, max(), c);
            keepFocus(render);
          },
        });
      const itemButtons = (item: CatalogItem): Child[] =>
        extraGroupsOf(catalog, item.id).length > 0
          ? [
              h(
                "button",
                {
                  type: "button",
                  class: "add",
                  "data-key": `add-${item.id}`,
                  "aria-label": t("addItem", { item: item.name }),
                  on: { click: () => choose(item) },
                },
                h("span", { class: "price" }, t("add")),
                q.cart.some((l) => l.itemId === item.id) &&
                  h(
                    "span",
                    { class: "badge" },
                    `×${q.cart.filter((l) => l.itemId === item.id).reduce((n, l) => n + l.qty, 0)}`,
                  ),
              ),
            ]
          : item.variants
            ? item.variants.map((v) =>
                h(
                  "button",
                  {
                    type: "button",
                    class: "size",
                    "data-key": `add-${item.id}-${v.size}`,
                    "aria-label": t("addSize", { item: item.name, size: v.size }),
                    on: { click: () => add(item.id, v.size) },
                  },
                  h("span", { class: "size-name" }, v.size),
                  h("span", { class: "price" }, money(v.price)),
                  qtyOf(q.cart, item.id, v.size) > 0 &&
                    h("span", { class: "badge" }, `×${qtyOf(q.cart, item.id, v.size)}`),
                ),
              )
            : [
                h(
                  "button",
                  {
                    type: "button",
                    class: "add",
                    "data-key": `add-${item.id}`,
                    "aria-label": t("addItem", { item: item.name }),
                    on: { click: () => add(item.id) },
                  },
                  h("span", { class: "price" }, money(item.price ?? 0)),
                  qtyOf(q.cart, item.id) > 0 && h("span", { class: "badge" }, `×${qtyOf(q.cart, item.id)}`),
                ),
              ];
      for (const cat of visibleCategories(catalog.categories, "", q.categoryId)) {
        body.push(
          h(
            "section",
            {},
            h("h2", {}, cat.name),
            ...cat.items.map((item) =>
              h(
                "article",
                { class: "item" },
                h("h3", {}, item.name),
                h("div", { class: "sizes" }, ...itemButtons(item)),
              ),
            ),
          ),
        );
      }
    }

    const cartList = h(
      "ul",
      { class: "lines" },
      ...q.cart.map((l) => {
        const name = findItem(catalog.categories, l.itemId)?.name ?? l.itemId;
        const label = lineText({
          qty: 1,
          name,
          ...(l.size === undefined ? {} : { size: l.size }),
          extras: extraOptions(catalog, l.extras),
          ...(l.note === undefined ? {} : { note: l.note }),
        }).replace(/^1 × /, "");
        const step = (d: number) => {
          q.cart = setQty(q.cart, l.itemId, l.size, l.qty + d, max(), l);
          keepFocus(render);
        };
        // Once the walk-in's order exists (a UPI QR is showing its total), its lines can't change here.
        if (q.created) return h("li", {}, h("span", { class: "line-name" }, label), h("span", { class: "qty" }, l.qty));
        return h(
          "li",
          {},
          h("span", { class: "line-name" }, label),
          h(
            "span",
            { class: "stepper" },
            h(
              "button",
              {
                type: "button",
                "data-key": `less-${l.itemId}-${l.size ?? ""}`,
                "aria-label": t("less", { item: label }),
                on: { click: () => step(-1) },
              },
              "−",
            ),
            h("span", { class: "qty" }, l.qty),
            h(
              "button",
              {
                type: "button",
                "data-key": `more-${l.itemId}-${l.size ?? ""}`,
                "aria-label": t("more", { item: label }),
                on: { click: () => step(1) },
              },
              "+",
            ),
          ),
        );
      }),
    );

    const footer: Child[] = [];
    const error = h("p", { class: "error", role: "alert" });
    if (itemCount(q.cart) > 0) {
      footer.push(h("p", { class: "total" }, h("span", {}, t("total")), h("strong", {}, money(total))));
      if (q.addTo) {
        const target = q.addTo;
        footer.push(
          action(
            t("addToOrder", { token: target.token }),
            "add-ok",
            async () => {
              const r = await api<{ order: StaffOrderView }>(
                "POST",
                `/api/orders/${encodeURIComponent(target.id)}/lines`,
                { body: { lines: lines() } },
              );
              apply(r.order);
              quick = undefined;
              render();
            },
            error,
            "primary",
          ),
        );
      } else if (q.step === "pick") {
        footer.push(
          h(
            "div",
            { class: "row" },
            h(
              "button",
              {
                type: "button",
                class: "primary",
                "data-key": "pay-cash",
                on: {
                  click: () => {
                    q.step = "cash";
                    render();
                  },
                },
              },
              t("payCash"),
            ),
            catalog.payments.card === true && action(t("payCard"), "pay-card", () => pay("card"), error),
            catalog.payments.upi &&
              action(
                t("payUpi"),
                "pay-upi",
                async () => {
                  await createOnce();
                  q.step = "upi";
                  render();
                },
                error,
                "primary",
              ),
          ),
        );
      } else if (q.step === "cash") {
        footer.push(
          cashPanel(total, q.received, (m) => {
            q.received = m;
            keepFocus(render);
          }),
          action(t("confirmCash", { amount: money(total) }), "cash-ok", () => pay("cash"), error, "primary"),
        );
      } else if (q.step === "upi" && q.created) {
        const c = q.created;
        const slot = h("div", { class: "qr-slot" });
        footer.push(
          h("p", {}, t("showQr", { amount: money(c.order.totalMinor) })),
          slot,
          action(t("upiReceived"), "upi-ok", () => pay("upi"), error, "primary"),
        );
        void api<{ intent: string }>("GET", `/api/orders/${encodeURIComponent(c.order.id)}/upi`, { key: c.key })
          .then((r) => mount(slot, qrSvg(r.intent, t("qrLabel", { amount: money(c.order.totalMinor) }))))
          .catch((e) => {
            error.textContent = failureText(e);
          });
      }
    }

    mount(
      root,
      header(t("counterTitle")),
      h(
        "main",
        { class: "quick" },
        h(
          "div",
          { class: "row" },
          h("h2", {}, q.addTo ? t("addingTo", { token: q.addTo.token }) : t("walkIn")),
          h("button", { type: "button", class: "link", "data-key": "quick-cancel", on: { click: close } }, t("cancel")),
        ),
        ...body,
        q.cart.length > 0 && h("h2", {}, q.addTo ? t("addingTo", { token: q.addTo.token }) : t("yourOrder")),
        cartList,
        ...footer,
        error,
      ),
    );
  }

  cleanup.push(
    followStream<StaffOrderView>({
      stream: "/api/stream/counter",
      poll: "/api/poll/counter",
      after: snap.lastEventId,
      onEvent: (e: OrderEvent<StaffOrderView>) => {
        const before = orders.get(e.order.id) ?? recent.get(e.order.id);
        apply(e.order);
        // The counter speaks a message only when the spot's section has nobody running it (D-104).
        speakMessage(before, e.order, (to) => to === undefined);
        if (e.type === "order.created") announce(t("newOrderAlert", { token: e.order.token }), "");
        else if (e.order.status !== "completed" && isReady(e.order) && (before === undefined || !isReady(before))) {
          announce(t("readyAlert", { token: e.order.token }), "");
        }
        if (!quick) keepFocus(render);
      },
    }),
  );
  // Undo buttons expire on their own; a slow tick keeps them honest without a re-render on every second.
  const tick = setInterval(() => {
    if (!quick) keepFocus(render);
  }, 30_000);
  cleanup.push(() => clearInterval(tick), startTimers(root, serverNow, lateMs()));
  render();
}

// ── Runner ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Every open order with its spot and each line's station and state: "T12: 2 of 3 delivered, waiting on Smoothies". Late
 * orders come first and are announced once; the 30 s tick re-reads the clock so an order turns late without an event.
 */
async function runnerView(): Promise<void> {
  const gen = ++generation;
  const [snap, first] = await Promise.all([
    api<{ orders: StaffOrderView[]; lastEventId: number }>("GET", "/api/orders"),
    hasSpots() ? api<SectionsInfo>("GET", "/api/sections") : Promise.resolve(undefined),
  ]);
  if (gen !== generation) return;
  let sections = first;
  /** With sections on, a runner sees their own sections (and those with nobody) unless they switch to All (D-103). */
  let showAll = false;
  const orders = new Map(snap.orders.map((o) => [o.id, o]));
  const error = h("p", { class: "error", role: "alert" });
  const lateMs = catalog.business.lateMinutes * 60_000;
  const announced = new Set<string>();
  const search = screenSearch(() => render());
  const drafts = new Map<string, string>();

  const rows = () => runnerOrders([...orders.values()], serverNow(), lateMs);
  /** Kept while open, or while its guest waits for an answer (D-104). */
  const keep = (o: StaffOrderView) => {
    if (o.status === "completed" && !unanswered(o)) orders.delete(o.id);
    else orders.set(o.id, o);
  };
  const serve = async (o: RunnerOrder, indexes: number[]) => {
    for (const i of indexes) {
      const r = await api<{ order: StaffOrderView }>(
        "POST",
        `/api/orders/${encodeURIComponent(o.id)}/lines/${i}/served`,
        { body: {} },
      );
      keep(r.order);
    }
    keepFocus(render);
  };
  const stateText = (s: "making" | "ready" | "delivered") =>
    ({ making: t("stateMaking"), ready: t("stateReady"), delivered: t("stateDelivered") })[s];

  function card(o: RunnerOrder): HTMLElement {
    const waiting = o.waitingOn.map(stationName).join(", ");
    const readyIdx = o.lines.filter((l) => l.state === "ready").map((l) => l.index);
    return h(
      "article",
      { class: `order-card${o.late ? " late" : ""}`, "data-testid": `run-${o.token}` },
      h(
        "div",
        { class: "card-head" },
        h("span", { class: "token" }, orderNumber(o.token)),
        o.spot !== undefined && h("span", { class: "spot-badge" }, o.spot),
        o.late !== undefined && h("span", { class: "chip err" }, t("lateBadge")),
        o.awaitingPayment === true &&
          h("span", { class: "chip warn", "data-testid": `awaiting-${o.token}` }, t("awaitingPayment")),
        messageBadge(o),
        timer(o.createdAt, serverNow(), lateMs),
      ),
      threadBlock(o, {
        reply: async (body) => {
          keep((await replyTo(o.id, body)).order);
          keepFocus(render);
        },
        action: (label, key, run, cls = "") => action(label, key, run, error, cls),
        drafts,
        clock,
      }),
      h(
        "p",
        { class: "hint" },
        t("deliveredOf", { n: String(o.delivered), total: String(o.lines.length) }),
        o.waitingOn.length > 0 && ` · ${t("waitingOn", { stations: waiting })}`,
        o.toCarry > 0 && ` · ${t("toCarry", { n: String(o.toCarry) })}`,
      ),
      // One column of text and one of buttons: Delivered sits at the right edge of every line, under the right thumb.
      h(
        "ul",
        { class: "lines run-lines" },
        ...o.lines.map((l) =>
          h(
            "li",
            { class: l.state === "delivered" ? "served" : "" },
            h(
              "div",
              { class: "line-text" },
              h("span", { class: "line-name" }, runnerLineText(l)),
              h("span", { class: "hint" }, stationName(l.stationId), " · ", stateText(l.state)),
            ),
            // Offered on lines still being made too: a kitchen without a station screen never marks anything ready.
            // Not while it waits for the counter's confirmation (D-101): the kitchen has not seen it.
            l.state !== "delivered" &&
              o.awaitingPayment !== true &&
              action(t("deliver"), `deliver-${o.id}-${l.index}`, () => serve(o, [l.index]), error),
          ),
        ),
      ),
      readyIdx.length > 1 &&
        action(t("deliverReady"), `deliver-all-${o.id}`, () => serve(o, readyIdx), error, "primary"),
    );
  }

  /** What this runner sees: with sections on, their own first, the others only under All. */
  function visible(list: RunnerOrder[]): { mine: RunnerOrder[]; rest: RunnerOrder[]; split: boolean } {
    if (sections === undefined || !sections.on) return { mine: list, rest: [], split: false };
    const { mine, rest } = mineFirst(list, sections.zones, sections.runners, signedIn);
    return { mine, rest: showAll ? rest : [], split: true };
  }

  function alertLate(): void {
    const { mine, rest } = visible(rows());
    for (const o of [...mine, ...rest]) {
      const key = `${o.id}:${o.late}`;
      if (o.late === undefined || announced.has(key)) continue;
      announced.add(key);
      const vars = { token: o.token, spot: o.spot ?? "" };
      const text = o.late === "part-delivered" ? t("lateAlertPart", vars) : t("lateAlertReady", vars);
      announce(text, "");
      if (!voice.muted()) voice.say(text);
    }
  }

  function render(): void {
    if (gen !== generation) return;
    const { list, matched } = searchFirst(rows(), search.value());
    const { mine, rest, split } = visible(list);
    const cards = (part: RunnerOrder[]) => part.map((o) => ringed(card(o), matched.has(o)));
    const toggle = (all: boolean) => () => {
      showAll = all;
      keepFocus(render);
    };
    mount(
      root,
      header(t("runnerTitle"), t("runnerSub")),
      h(
        "main",
        { class: "runner" },
        search.el,
        split &&
          h(
            "div",
            { class: "run-scope", role: "group", "aria-label": t("sectionsShown") },
            pill({ label: t("mySections"), selected: !showAll, onClick: toggle(false), testid: "scope-mine" }),
            pill({ label: t("allSections"), selected: showAll, onClick: toggle(true), testid: "scope-all" }),
          ),
        noMatch(search.value(), matched.size),
        error,
        split && h("h2", { class: "run-group" }, t("mySections")),
        ...(mine.length === 0 ? [h("p", { class: "empty" }, t("noRunnerOrders"))] : cards(mine)),
        rest.length > 0 && h("h2", { class: "run-group" }, t("otherSections")),
        ...cards(rest),
      ),
    );
    alertLate();
  }

  cleanup.push(
    followStream<StaffOrderView>({
      stream: "/api/stream/counter",
      poll: "/api/poll/counter",
      after: snap.lastEventId,
      onEvent: (e: OrderEvent<StaffOrderView>) => {
        const before = orders.get(e.order.id);
        keep(e.order);
        // A message to this runner, or to everyone when its section has nobody (D-104).
        speakMessage(before, e.order, (to) => to === undefined || to === signedIn);
        keepFocus(render);
      },
    }),
  );
  cleanup.push(
    everyMinute(
      () => {
        if (sections === undefined) return;
        void api<SectionsInfo>("GET", "/api/sections")
          .then((next) => {
            sections = next;
            keepFocus(render);
          })
          .catch(() => undefined);
      },
      () => keepFocus(render),
    ),
    startTimers(root, serverNow, lateMs),
  );
  render();
}

/** The cash helper: what the customer handed over (one tap), and the change to give back. */
/** The big green "Change due" tile beside the total in the cash sheet; "Still short" when the cash doesn't cover it. */
function changeTile(dueMinor: number, received: number | undefined): HTMLElement {
  const change = received === undefined ? undefined : changeDue(received, dueMinor);
  return h(
    "div",
    { class: "chg", "data-testid": "change", role: "status" },
    h("small", {}, change !== undefined && change < 0 ? t("stillShort") : t("changeDueTile")),
    h("b", {}, change === undefined ? "–" : exactMoney(Math.abs(change))),
  );
}

function cashPanel(
  dueMinor: number,
  received: number | undefined,
  pick: (m: number) => void,
  showChange = true,
): HTMLElement {
  const options = cashOptions(dueMinor, catalog.business.currency, catalog.business.cashShortcutsMinor);
  const change = received === undefined ? undefined : changeDue(received, dueMinor);
  return h(
    "div",
    { class: "cash" },
    h("p", { class: "hint" }, t("cashGiven")),
    h(
      "div",
      { class: "chips", role: "group", "aria-label": t("cashGiven") },
      ...options.map((m) =>
        h(
          "button",
          {
            type: "button",
            class: "chip",
            "data-key": `tender-${m}`,
            "aria-pressed": String(received === m),
            on: { click: () => pick(m) },
          },
          money(m),
        ),
      ),
    ),
    showChange &&
      change !== undefined &&
      h(
        "p",
        { class: "change", "data-testid": "change", role: "status" },
        change >= 0 ? t("changeLabel", { amount: exactMoney(change) }) : t("shortBy", { amount: exactMoney(-change) }),
      ),
  );
}

// ── Station ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether a line has the extras and note of a batch row (rows differ by them). */
const sameVariant = (l: StationLine, r: { extras?: string[]; note?: string }) =>
  (l.extras ?? []).map((e) => e.name).join("+") === (r.extras ?? []).join("+") && (l.note ?? "") === (r.note ?? "");

const isOpen = (o: StationOrderView, l: StationLine) => o.status !== "completed" && !l.served && !l.ready;

function stationTicket(o: StationOrderView, info: StationInfo): Ticket {
  return {
    kind: "station",
    business: catalog.business.name,
    token: o.token,
    at: o.createdAt,
    timeZone: catalog.business.timeZone,
    station: info.name,
    ...(o.customerName === undefined ? {} : { customerName: o.customerName }),
    ...(o.spot === undefined ? {} : { spot: o.spot }),
    lines: o.lines
      .filter((l) => isOpen(o, l))
      .map((l) => ({
        name: l.name,
        qty: l.qty,
        ...(l.size === undefined ? {} : { size: l.size }),
        ...(l.extras === undefined ? {} : { extras: l.extras.map((e) => e.name) }),
        ...(l.note === undefined ? {} : { note: l.note }),
      })),
  };
}

async function stationScreen(id: string): Promise<void> {
  const info = stations.find((s) => s.id === id);
  if (info === undefined) return chooserView();
  const gen = ++generation;
  const snap = await api<{ orders: StationOrderView[]; lastEventId: number }>(
    "GET",
    `/api/stations/${encodeURIComponent(id)}/orders`,
  );
  if (gen !== generation) return;
  const orders = new Map(snap.orders.map((o) => [o.id, o]));
  const error = h("p", { class: "error", role: "alert" });
  const openKeys = () => {
    const keys = new Set<string>();
    for (const o of orders.values()) for (const l of o.lines) if (isOpen(o, l)) keys.add(`${o.id}:${l.index}`);
    return keys;
  };
  let known = openKeys();
  const search = screenSearch(() => render());
  let arrival: ReturnType<typeof setTimeout> | undefined;
  cleanup.push(() => clearTimeout(arrival));

  /** Oldest first, as the server lists them; only orders with something still to make here. */
  const open = () =>
    [...orders.values()].filter((o) => o.lines.some((l) => isOpen(o, l))).sort((a, b) => a.createdAt - b.createdAt);
  /** How long the oldest open ticket has waited: a running timer, ticked in place with every card's (D-105). */
  const oldestAge = () => {
    const first = open()[0];
    return first === undefined ? "–" : timer(first.createdAt, serverNow(), lateMs());
  };
  const tick = setInterval(() => keepFocus(render), 30_000);
  cleanup.push(() => clearInterval(tick), startTimers(root, serverNow, lateMs()));
  const batchText = () => renderBatch(openBatch(open(), id), template);

  /** The last "ready" tap, which an Undo chip can take back for UNDO_WINDOW_MS: one mis-tap must not stand. */
  let lastReady: { lines: { orderId: string; index: number }[]; at: number } | undefined;
  let undoTimer: ReturnType<typeof setTimeout> | undefined;
  cleanup.push(() => clearTimeout(undoTimer));
  const setReady = async (verb: "ready" | "unready", lines: { orderId: string; index: number }[]) => {
    if (lines.length === 0) return;
    const r = await api<{ orders: StationOrderView[] }>("POST", `/api/stations/${encodeURIComponent(id)}/${verb}`, {
      body: { lines },
    });
    for (const o of r.orders) orders.set(o.id, o);
    // Lines that come back after an undo are not new arrivals, so they are not spoken again.
    known = openKeys();
    clearTimeout(undoTimer);
    lastReady = verb === "ready" ? { lines, at: Date.now() } : undefined;
    if (lastReady) {
      undoTimer = setTimeout(() => {
        lastReady = undefined;
        keepFocus(render);
      }, UNDO_WINDOW_MS);
    }
    keepFocus(render);
  };
  const ready = (lines: { orderId: string; index: number }[]) => setReady("ready", lines);
  /** Work on these lines has started (D-108): one tap, kept once; the guest sees nothing new. */
  const start = async (lines: { orderId: string; index: number }[]) => {
    if (lines.length === 0) return;
    const r = await api<{ orders: StationOrderView[] }>("POST", `/api/stations/${encodeURIComponent(id)}/start`, {
      body: { lines },
    });
    for (const o of r.orders) orders.set(o.id, o);
    keepFocus(render);
  };
  const notStarted = (l: StationLine) => l.startedAt === undefined;
  const refsOf = (match: (l: StationLine) => boolean) =>
    open().flatMap((o) =>
      o.lines.filter((l) => isOpen(o, l) && match(l)).map((l) => ({ orderId: o.id, index: l.index })),
    );

  /** The item's own icon, else its category's (a theme's category icon included). */
  function groupIcon(itemId: string): Node {
    const cat = catalog.categories.find((c) => c.items.some((i) => i.id === itemId));
    const own = cat?.items.find((i) => i.id === itemId)?.icon;
    if (own !== undefined) return icon(own);
    const ref = cat === undefined ? undefined : theme.categoryIcons[cat.id];
    return iconRef(ref ?? { icon: cat?.icon ?? "teacup_without_handle" });
  }

  const CHIPS = 4;
  /** A chip shows the order number; its label says the same with the spot. */
  const chipText = (token: string) => orderNumber(token);

  function batchBody(): Child[] {
    const list = open();
    const batch = openBatch(list, id);
    // A search puts the dishes of the orders it finds first, and their numbers first among the chips (D-106).
    const hit = new Set([...searchFirst(list, search.value()).matched].map((o) => o.token));
    const groups = groupBatch(list, id).map((g) => ({
      ...g,
      rows: g.rows.map((r) => ({
        ...r,
        tokens: [...r.tokens.filter((tk) => hit.has(tk)), ...r.tokens.filter((tk) => !hit.has(tk))],
      })),
    }));
    const hasHit = (g: (typeof groups)[number]) => g.rows.some((r) => r.tokens.some((tk) => hit.has(tk)));
    return [
      h(
        "div",
        { class: "row" },
        batch.lines.length > 0 && action(t("allReady"), "all-ready", () => ready(refsOf(() => true)), error, "primary"),
      ),
      ...[...groups.filter(hasHit), ...groups.filter((g) => !hasHit(g))].map((g, gi) =>
        h(
          "section",
          { class: "bgroup", "data-testid": `item-${g.itemId}` },
          h(
            "header",
            {},
            h("span", { class: "gic" }, groupIcon(g.itemId)),
            h("h2", {}, g.name),
            h("span", { class: "tot" }, t("groupTotal", { n: String(g.total) })),
          ),
          h(
            "ul",
            { class: "brows" },
            ...g.rows.map((r, ri) =>
              h(
                "li",
                {},
                h(
                  "span",
                  { class: "sz" },
                  r.size ?? "",
                  r.extras !== undefined && h("span", { class: "extras" }, r.extras.join(" + ")),
                  r.note !== undefined && h("span", { class: "note" }, r.note),
                ),
                h(
                  "span",
                  { class: `count${gi === 0 && ri === 0 ? " first" : ""}` },
                  String(r.qty),
                  h("small", {}, "×"),
                ),
                h(
                  "span",
                  {
                    class: "chips",
                    "aria-label": t("tokensFor", {
                      tokens: r.tokens
                        .map((tk) => (r.spots?.[tk] === undefined ? tk : `${tk} ${r.spots?.[tk]}`))
                        .join(", "),
                    }),
                  },
                  ...r.tokens.slice(0, r.tokens.length > CHIPS + 1 ? CHIPS : r.tokens.length).map((tk) =>
                    h(
                      "i",
                      {
                        title: orderNumbers(r.spots?.[tk] === undefined ? tk : `${tk} ${r.spots?.[tk]}`),
                        ...(hit.has(tk) ? { class: "match" } : {}),
                      },
                      chipText(tk),
                      r.spots?.[tk] !== undefined && h("small", { class: "spot-badge" }, r.spots?.[tk]),
                    ),
                  ),
                  r.tokens.length > CHIPS + 1 && h("i", {}, t("moreTokens", { n: String(r.tokens.length - CHIPS) })),
                ),
                (() => {
                  const match = (l: StationLine) => l.itemId === g.itemId && l.size === r.size && sameVariant(l, r);
                  const waiting = refsOf((l) => match(l) && notStarted(l));
                  return waiting.length > 0
                    ? labelled(
                        t("startWorkOn", { item: [g.name, r.size].filter(Boolean).join(" ") }),
                        action(
                          t("startWork"),
                          `start-${g.itemId}-${r.size ?? ""}`,
                          () => start(waiting),
                          error,
                          "start",
                        ),
                      )
                    : h("span", { class: "started-tag", "data-testid": "started" }, t("startedBadge"));
                })(),
                labelled(
                  t("markReady"),
                  action(
                    "✓",
                    `ready-${g.itemId}-${r.size ?? ""}`,
                    () => ready(refsOf((l) => l.itemId === g.itemId && l.size === r.size && sameVariant(l, r))),
                    error,
                    "check",
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ];
  }

  /** The spoken text for assistive tech (its format is fixed), and the bar that shows what is being read out. */
  function readingBar(): Child[] {
    const batch = openBatch(open(), id);
    return [
      h("p", { class: "sr-only", "data-testid": "batch-text", "aria-live": "polite" }, batchText()),
      h(
        "div",
        { class: "reading" },
        h("span", { class: "wave", "aria-hidden": "true" }, ...Array.from({ length: 8 }, () => h("i"))),
        h(
          "p",
          { "aria-hidden": "true", "data-testid": "reading" },
          h("b", {}, t("reading")),
          " ",
          displayBatch(batch, template),
        ),
        h(
          "button",
          {
            type: "button",
            class: "replay",
            "data-key": "replay",
            "aria-label": t("replay"),
            on: { click: () => voice.say(batchText()) },
          },
          icon("counterclockwise_arrows_button"),
        ),
      ),
    ];
  }

  function jobsBody(): Child[] {
    const { list, matched } = searchFirst(open(), search.value());
    if (list.length === 0) return [h("p", { class: "empty" }, t("noJobs"))];
    return list.map((o) =>
      ringed(
        h(
          "article",
          { class: "order-card", "data-testid": `job-${o.token}` },
          h(
            "div",
            { class: "card-head" },
            h("span", { class: "token" }, orderNumber(o.token)),
            o.customerName !== undefined && h("span", {}, o.customerName),
            o.spot !== undefined && h("span", { class: "spot-badge" }, o.spot),
            timer(o.createdAt, serverNow(), lateMs()),
          ),
          h(
            "ul",
            { class: "lines" },
            ...o.lines
              .filter((l) => isOpen(o, l))
              .map((l) =>
                h(
                  "li",
                  {},
                  h("span", { class: "line-name" }, lineText(l)),
                  action(
                    t("markReady"),
                    `ready-${o.id}-${l.index}`,
                    () => ready([{ orderId: o.id, index: l.index }]),
                    error,
                  ),
                ),
              ),
          ),
          h(
            "div",
            { class: "row" },
            o.lines.some((l) => isOpen(o, l) && notStarted(l))
              ? action(
                  t("startWork"),
                  `job-start-${o.id}`,
                  () =>
                    start(
                      o.lines
                        .filter((l) => isOpen(o, l) && notStarted(l))
                        .map((l) => ({ orderId: o.id, index: l.index })),
                    ),
                  error,
                  "start",
                )
              : h("span", { class: "started-tag", "data-testid": "started" }, t("startedBadge")),
            action(
              t("jobReady"),
              `job-ready-${o.id}`,
              () => ready(o.lines.filter((l) => isOpen(o, l)).map((l) => ({ orderId: o.id, index: l.index }))),
              error,
              "primary",
            ),
            h(
              "button",
              {
                type: "button",
                "data-key": `print-${o.id}`,
                on: { click: () => printTickets([stationTicket(o, info as StationInfo)], locale) },
              },
              t("printTicket"),
            ),
          ),
        ),
        matched.has(o),
      ),
    );
  }

  function render(): void {
    if (gen !== generation) return;
    mount(
      root,
      header(info?.name ?? id, info?.view === "jobs" ? undefined : t("stationLive")),
      h(
        "main",
        { class: `station station-${info?.view}` },
        h(
          "div",
          { class: "row" },
          h(
            "button",
            {
              type: "button",
              "data-key": "print-all",
              on: {
                click: () =>
                  printTickets(
                    open().map((o) => stationTicket(o, info as StationInfo)),
                    locale,
                  ),
              },
            },
            t("printAll"),
          ),
        ),
        h(
          "div",
          { class: "station-tiles" },
          stat({ label: t("tickets"), value: String(open().length) }),
          stat({
            label: t("itemsTotal"),
            value: String(
              open().reduce((n, o) => n + o.lines.filter((l) => isOpen(o, l)).reduce((m, l) => m + l.qty, 0), 0),
            ),
          }),
          stat({ label: t("oldest"), value: oldestAge() }),
        ),
        search.el,
        noMatch(search.value(), searchFirst(open(), search.value()).matched.size),
        error,
        lastReady &&
          h(
            "div",
            { class: "row" },
            action(
              t("undoReady"),
              "undo-ready",
              () => setReady("unready", (lastReady as { lines: { orderId: string; index: number }[] }).lines),
              error,
              "chip",
            ),
          ),
        ...(info?.view === "jobs" ? jobsBody() : [...batchBody(), ...readingBar()]),
      ),
    );
  }

  cleanup.push(
    followStream<StationOrderView>({
      stream: `/api/stream/station/${encodeURIComponent(id)}`,
      poll: `/api/poll/station/${encodeURIComponent(id)}`,
      after: snap.lastEventId,
      onEvent: (e) => {
        if (e.order.status === "completed" || e.order.lines.length === 0) orders.delete(e.order.id);
        else orders.set(e.order.id, e.order);
        const now = openKeys();
        const fresh = [...now].filter((k) => !known.has(k));
        known = now;
        keepFocus(render);
        if (fresh.length === 0 || !info?.speak) return;
        if (info.view === "jobs") {
          const o = e.order;
          const items = o.lines
            .filter((l) => fresh.includes(`${o.id}:${l.index}`))
            .map((l) => lineText(l))
            .join(", ");
          voice.say(t("newJob", { token: o.token, items }));
        } else {
          // A burst of orders becomes one call-out of the whole batch.
          clearTimeout(arrival);
          arrival = setTimeout(() => voice.say(batchText()), 1200);
        }
      },
    }),
  );
  render();
}

// ── Start ──────────────────────────────────────────────────────────────────────────────────────────────────────────

async function route(): Promise<void> {
  generation++;
  stop();
  window.scrollTo(0, 0);
  const hash = location.hash;
  try {
    if (hash === "#/counter" && access !== "station") return startGate(() => void counterView().catch(showFailure));
    if (hash === "#/runner" && access !== "station") return startGate(() => void runnerView().catch(showFailure));
    const m = /^#\/station\/(.+)$/.exec(hash);
    if (hash === "#/manager" && powers.includes("menu.switch")) return void managerScreen().catch(showFailure);
    if (hash === "#/rooms" && access !== "station" && hasRooms()) return void roomsScreen().catch(showFailure);
    if (hash === "#/floor" && access !== "station") return startGate(() => void floorView().catch(showFailure));
    if (hash === "#/sections" && powers.includes("sections.edit")) return void sectionsScreen().catch(showFailure);
    if (m) return startGate(() => void stationScreen(decodeURIComponent(m[1] as string)).catch(showFailure));
    chooserView();
  } catch (e) {
    showFailure(e);
  }
}

function showFailure(e: unknown): void {
  if (e instanceof ApiFailure && e.status === 401) return void start();
  mount(
    root,
    h(
      "main",
      {},
      h("p", { class: "error" }, failureText(e)),
      h("button", { type: "button", class: "primary", on: { click: () => void route() } }, t("retry")),
    ),
  );
}

/** The manager's menu screen: items on or off and today's counts. */
async function managerScreen(): Promise<void> {
  const gen = ++generation;
  const error = h("p", { class: "error", role: "alert" });
  const draw = async () => {
    const body = await managerBody(
      () => void draw().catch(showFailure),
      (e) => {
        error.textContent = failureText(e);
      },
      error,
    );
    const events = powers.includes("events.manage")
      ? await eventsBody(
          catalog.business.currency,
          () => void draw().catch(showFailure),
          (e) => {
            eventsError.textContent = failureText(e);
          },
          eventsError,
          editing,
          (e) => {
            editing = e;
            void draw().catch(showFailure);
          },
        )
      : [];
    if (gen === generation)
      mount(
        root,
        header(t("managerTitle"), t("managerSub")),
        h(
          "main",
          { class: "manager" },
          eventCardSlot(),
          ...body,
          events.length > 0 &&
            h(
              "section",
              { class: "mgr-events", "data-testid": "mgr-events" },
              h("h2", {}, te("eventsTitle")),
              ...events,
            ),
        ),
      );
  };
  const eventsError = h("p", { class: "error", role: "alert" });
  let editing: CalendarEvent | undefined;
  await draw();
}

/** Whether the business has spots: a zone in the layout in force (spots.json, or the owner's edited sections). */
function hasSpots(): boolean {
  return (catalog.zones?.length ?? 0) > 0;
}

/** What the runner and the floor read of the sections (D-103): the layout, the day's runners, who may run. */
interface SectionsInfo {
  on: boolean;
  zones: Zone[];
  runners: Runners;
  staff: { id: string; name: string }[];
}

/** The sections editor (D-102); a save refreshes the catalog this page holds, so the walk-in spot list follows. */
async function sectionsScreen(): Promise<void> {
  const gen = ++generation;
  const error = h("p", { class: "error", role: "alert" });
  const body = await sectionsBody(
    () => {
      void api<StaffCatalog>("GET", "/api/catalog").then((c) => {
        catalog = c;
      });
    },
    (e) => {
      error.textContent = failureText(e);
    },
    error,
  );
  if (gen === generation) {
    mount(root, header(t("sectionsTitle"), t("sectionsSub")), h("main", { class: "sections" }, ...body));
  }
}

/** Reads the runners and the layout again every other 30 s tick, so a change made on another phone shows within a minute. */
function everyMinute(read: () => void, each: () => void): () => void {
  let ticks = 0;
  const tick = setInterval(() => {
    if (++ticks % 2 === 0) read();
    each();
  }, 30_000);
  return () => clearInterval(tick);
}

/**
 * The floor (D-103): each section's spots coloured by state, live on the counter's stream; the runners and the layout are
 * read again each minute, so an assignment made on another phone shows without a reload.
 */
async function floorView(): Promise<void> {
  const gen = ++generation;
  const [snap, first] = await Promise.all([
    api<{ orders: StaffOrderView[]; lastEventId: number }>("GET", "/api/orders"),
    api<SectionsInfo>("GET", "/api/sections"),
  ]);
  if (gen !== generation) return;
  let info = first;
  const orders = new Map(snap.orders.map((o) => [o.id, o]));
  const error = h("p", { class: "error", role: "alert" });
  const assign = (section: string, user: string | null) => {
    error.textContent = "";
    api("PUT", `/api/sections/${encodeURIComponent(section)}/runner`, { body: { user } })
      .then(() => {
        const runners: Record<string, string> = { ...info.runners };
        if (user === null) delete runners[section];
        else runners[section] = user;
        info = { ...info, runners };
        keepFocus(render);
      })
      .catch((e: unknown) => {
        error.textContent = failureText(e);
      });
  };
  function render(): void {
    if (gen !== generation) return;
    const rows = runnerOrders([...orders.values()], serverNow(), lateMs());
    // A spot whose guest waits for an answer to a message shows as such (D-104).
    const floor = floorState(
      info.zones,
      rows,
      info.runners,
      new Set(rows.filter((r) => r.unanswered).map((r) => r.id)),
    );
    mount(
      root,
      header(t("floorTitle"), t("floorSub")),
      h(
        "main",
        { class: "floor" },
        error,
        ...floorBlocks(floor, {
          staff: info.staff,
          rows: new Map(rows.map((r) => [r.id, r])),
          assign,
          stationName,
          lineText: runnerLineText,
        }),
      ),
    );
  }
  cleanup.push(
    followStream<StaffOrderView>({
      stream: "/api/stream/counter",
      poll: "/api/poll/counter",
      after: snap.lastEventId,
      onEvent: (e: OrderEvent<StaffOrderView>) => {
        if (e.order.status === "completed" && !unanswered(e.order)) orders.delete(e.order.id);
        else orders.set(e.order.id, e.order);
        keepFocus(render);
      },
    }),
  );
  cleanup.push(
    everyMinute(
      () =>
        void api<SectionsInfo>("GET", "/api/sections")
          .then((next) => {
            info = next;
            keepFocus(render);
          })
          .catch(() => undefined),
      () => keepFocus(render),
    ),
  );
  render();
}

/** A runner line as text, the same way the counter writes a line. */
function runnerLineText(l: RunnerOrder["lines"][number]): string {
  return lineText({
    qty: l.qty,
    name: l.name,
    ...(l.size === undefined ? {} : { size: l.size }),
    ...(l.extras === undefined ? {} : { extras: l.extras.map((name) => ({ name })) }),
    ...(l.note === undefined ? {} : { note: l.note }),
  });
}

/** Whether the business lets rooms: a zone of kind room in spots.json. */
function hasRooms(): boolean {
  return catalog.zones?.some((z) => z.kind === "room") === true;
}

/** Rooms: each room's open bill, settled at checkout; read again whenever an order changes on the counter's stream. */
async function roomsScreen(): Promise<void> {
  const gen = ++generation;
  const shown = new Set<string>();
  const error = h("p", { class: "error", role: "alert" });
  const opts = {
    currency: catalog.business.currency,
    timeZone: catalog.business.timeZone,
    upi: catalog.payments.upi === true,
    card: catalog.payments.card === true,
  };
  const draw = async () => {
    const body = await roomsBody(
      opts,
      () => void draw().catch(showFailure),
      (e) => {
        error.textContent = failureText(e);
      },
      error,
      shown,
    );
    if (gen === generation) mount(root, header(t("roomsTitle"), t("roomsSub")), h("main", { class: "rooms" }, ...body));
  };
  await draw();
  const snap = await api<{ lastEventId: number }>("GET", "/api/orders");
  if (gen !== generation) return;
  cleanup.push(
    followStream<StaffOrderView>({
      stream: "/api/stream/counter",
      poll: "/api/poll/counter",
      after: snap.lastEventId,
      // Only an event about a room-bill order, or one on screen (taken off a bill elsewhere), changes this screen (D-083).
      onEvent: (e: OrderEvent<StaffOrderView>) => {
        if (e.order.roomBill !== undefined || shown.has(e.order.id)) void draw().catch(showFailure);
      },
    }),
  );
}

async function start(): Promise<void> {
  initMode();
  // Signed in, the list holds staff-only events too.
  reloadEvents();
  try {
    catalog ??= await api<StaffCatalog>("GET", "/api/catalog");
    theme = await loadThemeInfo();
    watchTheme(theme, (next) => {
      theme = next;
    });
    document.title = `${t("staffTitle")} · ${catalog.business.name}`;
    try {
      const me = await api<{
        user: string;
        access: typeof access;
        canRefund: boolean;
        refundLimitMinor?: number;
        powers: string[];
      }>("GET", "/api/me");
      // The system admin signs in at /admin and works no counter or station: here that is a sign-in screen.
      if (!me.powers.includes("orders.view")) return loginView();
      powers = me.powers;
      signedIn = me.user;
      access = me.access;
      refunds = { can: me.canRefund, limitMinor: me.refundLimitMinor };
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 401) return loginView();
      throw e;
    }
    stations = (await api<{ stations: StationInfo[] }>("GET", "/api/stations")).stations;
    await route();
  } catch (e) {
    showFailure(e);
  }
}

window.addEventListener("hashchange", () => transition(() => void route()));
void start();
if ("serviceWorker" in navigator && window.isSecureContext) {
  // Its own worker, scoped to the staff page, so the storefront's never fetches staff files and this one no customer's.
  navigator.serviceWorker.register("/staff-sw.js", { scope: "/staff" }).catch(() => {});
}
