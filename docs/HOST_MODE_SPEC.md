# Feature Specification: Unified Host Mode (Mehmaan Mode)

## 1. Goal & Locked UX Decisions
Provide a hospitality-first **Host Mode** for QR-based dine-in table ordering that seamlessly handles both **Multi-Phone Shared Cart** and **Single-Phone Pass-Around** scenarios.

### Locked Mode Behavior: Option A (Privacy-First Host)
- **Multi-Phone (>1 active devices on table session):**
  - Any user taps **"Turn on Host Mode"** -> their `device_id` becomes `host_device_id`.
  - **Guests' screens:** All menu item prices, add-on prices, and cart totals immediately disappear in real time. Show warm banner: *"You're being hosted today — order anything you like!"*
  - **Host's screen (Option A):** Prices remain hidden by default so someone sitting next to the Host doesn't accidentally see them, **with a subtle toggleable Eye Icon** in the header/cart bar for the Host to tap and peek at prices anytime.
  - **Checkout / Bill:** Only the Host sees **"Review & Pay Bill"**, which reveals the full itemized bill + GST.
- **Single-Phone Pass-Around (1 active device on table session):**
  - Auto-detected when only 1 device is connected (or manually toggled via *"Passing phone around"* option).
  - Host sets a quick **4-digit PIN** before activation.
  - Prices hide on the Host's own phone + subtle *"Host Mode is ON"* badge appears.
  - Checkout button switches from *"Place Order"* to **"Unlock Bill"** -> requires the 4-digit PIN to reveal prices, confirm order, and pay.

---

## 2. Data Model Requirements

### `table_sessions` (Add Columns/Fields)
- `host_mode_active`: `boolean` (default `false`)
- `host_device_id`: `string | null` (UUID persisted in client `localStorage`)
- `host_pin_hash`: `string | null` (hashed 4-digit PIN; required only for Pass-Around / PIN-locked mode)
- `hide_prices_for_host`: `boolean` (default `true` for Option A & Pass-Around)
- `host_mode_type`: `'multi_phone' | 'pass_around' | null`

### `restaurants` / Tenant Settings (Add Column/Field)
- `enable_host_mode`: `boolean` (default `true` — Admin Dashboard ON/OFF toggle per outlet)

---

## 3. Core Logic, Real-Time Sync & Edge Cases
1. **Atomic Race-Condition Lock:** Enabling Host Mode MUST update conditionally (`WHERE host_device_id IS NULL AND host_mode_active = false`). If another device already claimed Host, return `409 Conflict` and show toast: *"Someone at your table is already hosting!"*
2. **Real-Time Broadcast:** Emit `HOST_MODE_UPDATED` on the table's real-time channel so all connected phones hide/show prices instantly without reload.
3. **Late Joiner Protection:** Initial table session fetch MUST return `host_mode_active` and `host_device_id` before menu render so late joiners never flash prices on screen.
4. **KOT / Order Confirmation Control:** When Host Mode is active, guests can add/edit items in the shared cart, but final **"Send to Kitchen" / "Confirm Order"** is restricted to the Host (or PIN unlock in Pass-Around mode).
5. **Split Bill Conflict Prevention:** Automatically hide/disable **Split Bill** whenever `host_mode_active === true`.
6. **Waiter / Floor Staff Override:** Add a **"Disable Host Mode"** action on the Floor Staff / Waiter table view so staff can unlock the table if the Host's phone dies or browser storage is cleared.
7. **Clean UI Layout (No Blank Gaps):** When prices are hidden, collapse the price container cleanly so dish name, veg/non-veg indicator, description, and `ADD` button stay visually aligned.

---

## 4. Atomic Execution Phases (For Elephant-Goldfish Workflow)
- **Phase 0 (Discovery):** Inspect existing DB schema/ORM, realtime layer, `table_sessions` endpoints, customer menu/cart components, staff dashboard, and admin settings. Do not edit code yet.
- **Phase 1 (DB & Admin Toggle):** Add fields to `table_sessions` and tenant settings + expose `enable_host_mode` toggle in Restaurant Admin settings.
- **Phase 2 (Backend APIs & Realtime):** Build atomic enable/disable Host Mode endpoints, PIN hash/verify endpoint, and real-time `HOST_MODE_UPDATED` broadcast.
- **Phase 3 (Customer UI — Option A + Pass-Around):** Build `device_id` persistence, Host Mode activation modal (auto-detect single vs multi-phone), Eye Icon peek toggle for Host, hidden-price Menu/Cart layout, PIN unlock modal, KOT host-lock, and Split Bill hide.
- **Phase 4 (Staff Override & QA):** Add Waiter/Floor Staff "Disable Host Mode" override button and Playwright E2E tests covering both Multi-Phone (Option A) and Single-Phone Pass-Around flows.