# Database Schema & Multi-Tenant Security (`database.md`)
## Engine: Supabase (PostgreSQL 15+ with Realtime & RLS)

---

## 1. Status & Check Constraints
Workflow status fields use `TEXT` with explicit `CHECK` constraints for safe migrations and full Realtime compatibility:

- `tables.status`: `'FREE' | 'OCCUPIED' | 'ORDERING' | 'NEW_ORDER' | 'PENDING_APPROVAL' | 'COOKING' | 'FOOD_READY' | 'EATING' | 'HELP' | 'BILL' | 'BILL_PAID'`
- `orders.status`: `'PENDING_APPROVAL' | 'IN_KITCHEN' | 'ON_HOLD' | 'READY' | 'SERVED' | 'CANCELLED'`
- `order_items.prep_status`: `'QUEUED' | 'PREPARING' | 'READY' | 'SERVED' | 'REPLACED' | 'VOIDED'`
- `service_requests.type`: `'WATER' | 'NAPKINS' | 'WAITER' | 'BILL' | 'DISH_ISSUE'`

```sql
CREATE TYPE tenant_status AS ENUM ('DEMO', 'TRIAL', 'ACTIVE', 'PAUSED');
CREATE TYPE staff_role AS ENUM ('OWNER', 'WAITER', 'KITCHEN');
CREATE TYPE spice_level AS ENUM ('NONE', 'MILD', 'MEDIUM', 'SPICY');
CREATE TYPE request_status AS ENUM ('OPEN', 'RESOLVED');
CREATE TYPE payment_method AS ENUM ('UPI', 'CARD', 'CASH');
CREATE TYPE payment_status AS ENUM ('PENDING', 'PAID', 'FAILED');
```

---

## 2. Core Tables

### 2.1 `restaurants` (Tenants)
- `id`, `name`, `slug`, `logo_url`, `cover_image_url`, `primary_color`, `cuisine_preset`, `tax_percentage`, `wifi_ssid`, `wifi_password`, `upi_id`, `google_review_url`, `status`, `enable_host_mode` (`BOOLEAN DEFAULT true`), `demo_expires_at`, `owner_user_id`, `created_at`, `updated_at`.

### 2.2 `staff_users`, `kitchen_stations`, `tables`
- `tables`: `id`, `restaurant_id`, `table_code`, `display_name`, `capacity`, `status` (default `'FREE'`), `active_session_id`, `created_at`.

### 2.3 `menu_categories` & `menu_items`
- Standard category and dish catalog with `station_id`, `variants`, `allergens`, `is_available`.

### 2.4 `table_sessions` & `cart_items`
- Enforced single active session per table via partial unique index: `idx_one_active_session_per_table`.
- `table_sessions` Host Mode columns (from `supabase/migrations/20261207_unified_host_mode.sql`): `host_mode_active` (`BOOLEAN DEFAULT false`), `host_device_id` (`TEXT NULL`), `host_pin_hash` (`TEXT NULL`), `hide_prices_for_host` (`BOOLEAN DEFAULT true`), `host_mode_type` (`TEXT NULL CHECK IN ('multi_phone', 'pass_around')`).

### 2.5 `orders` & `order_items`
- `orders` includes `is_replacement`, `parent_order_id`, `replacement_reason`, `held_at`, `hold_reason`, `served_at`, `approved_at`, `ready_at`.
- `order_items` includes `is_voided`, `void_reason`, `voided_at`, `replaced_by_order_id`.
- Trigger `trg_order_items_sync_subtotal` keeps `orders.subtotal` automatically synchronized with non-voided, non-replaced `order_items`.

### 2.6 `service_requests`, `payments`, `reviews` & `dish_incidents`
- `service_requests` includes `notes` and `metadata` (JSONB for dish issue context).
- `dish_incidents`: permanent operational audit log (`id`, `restaurant_id`, `table_id`, `table_code`, `session_id`, `order_id`, `order_item_id`, `replacement_order_id`, `service_request_id`, `original_dish`, `replacement_dish`, `quantity_affected`, `wastage_cost`, `reason`, `notes`, `resolution`, `reported_by`, `reported_by_staff`, `status`, `created_at`, `resolved_at`).

---

## 3. Atomic RPCs & Realtime Publication
- `public.recompute_table_status(p_table_id UUID)`: Authoritative precedence-ordered table status state machine (`FREE`, `HELP`, `FOOD_READY`, `NEW_ORDER`, `COOKING`, `BILL`, `BILL_PAID`, `EATING`, `OCCUPIED`).
- `public.undo_order_ready(p_restaurant_id UUID, p_order_id UUID)`: Atomic revert from `READY` back to `IN_KITCHEN` with no time limit; blocked only once the waiter marks the order `SERVED` (see `20261207_undo_ready_no_timer.sql`).
- `public.transfer_table_session(p_restaurant_id UUID, p_from_table_id UUID, p_to_table_id UUID)`: Atomic lock-ordered session, order, service request, and incident transfer to a `FREE` table.
- Realtime enabled on: `tables`, `table_sessions`, `cart_items`, `orders`, `order_items`, `service_requests`, `dish_incidents`.
- Full migration script: `supabase/migrations/20261205_dineos_ops_upgrades.sql`.
