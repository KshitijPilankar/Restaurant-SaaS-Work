-- =============================================================================
-- DineOS Operational Workflows Migration (2026-12-05)
-- 1. Full Table & Order Lifecycle States (TEXT + CHECK constraints)
-- 2. KDS Hold/Wait & 5s Undo Ready RPC
-- 3. Dish Replacement / Remake & dish_incidents Audit System + Billing Sync
-- 4. Atomic Shift / Transfer Table RPC + Concurrency Indexes
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Migrate Rigid ENUMs to TEXT + CHECK Constraints (Idempotent)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    c RECORD;
BEGIN
    -- Drop existing CHECK constraints on target columns if re-running
    FOR c IN
        SELECT conname, conrelid::regclass AS tbl
        FROM pg_constraint
        WHERE contype = 'c'
          AND conrelid IN (
              'public.tables'::regclass,
              'public.orders'::regclass,
              'public.order_items'::regclass,
              'public.service_requests'::regclass
          )
          AND conname IN (
              'chk_tables_status',
              'chk_orders_status',
              'chk_order_items_prep_status',
              'chk_service_requests_type'
          )
    LOOP
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I;', c.tbl, c.conname);
    END LOOP;
END $$;

ALTER TABLE public.tables
    ALTER COLUMN status DROP DEFAULT,
    ALTER COLUMN status TYPE TEXT USING status::text,
    ALTER COLUMN status SET DEFAULT 'FREE';

ALTER TABLE public.orders
    ALTER COLUMN status DROP DEFAULT,
    ALTER COLUMN status TYPE TEXT USING status::text,
    ALTER COLUMN status SET DEFAULT 'PENDING_APPROVAL';

ALTER TABLE public.order_items
    ALTER COLUMN prep_status DROP DEFAULT,
    ALTER COLUMN prep_status TYPE TEXT USING prep_status::text,
    ALTER COLUMN prep_status SET DEFAULT 'QUEUED';

ALTER TABLE public.service_requests
    ALTER COLUMN type TYPE TEXT USING type::text;

DROP TYPE IF EXISTS public.table_status;
DROP TYPE IF EXISTS public.order_status;
DROP TYPE IF EXISTS public.item_prep_status;
DROP TYPE IF EXISTS public.request_type;

ALTER TABLE public.tables
    ADD CONSTRAINT chk_tables_status
    CHECK (status IN (
        'FREE',
        'OCCUPIED',
        'ORDERING',
        'NEW_ORDER',
        'PENDING_APPROVAL',
        'COOKING',
        'FOOD_READY',
        'EATING',
        'HELP',
        'BILL',
        'BILL_PAID'
    ));

ALTER TABLE public.orders
    ADD CONSTRAINT chk_orders_status
    CHECK (status IN (
        'PENDING_APPROVAL',
        'IN_KITCHEN',
        'ON_HOLD',
        'READY',
        'SERVED',
        'CANCELLED'
    ));

ALTER TABLE public.order_items
    ADD CONSTRAINT chk_order_items_prep_status
    CHECK (prep_status IN (
        'QUEUED',
        'PREPARING',
        'READY',
        'SERVED',
        'REPLACED',
        'VOIDED'
    ));

ALTER TABLE public.service_requests
    ADD CONSTRAINT chk_service_requests_type
    CHECK (type IN (
        'WATER',
        'NAPKINS',
        'WAITER',
        'BILL',
        'DISH_ISSUE'
    ));

-- -----------------------------------------------------------------------------
-- 2. Extend Operational Tables (orders, order_items, service_requests)
-- -----------------------------------------------------------------------------
ALTER TABLE public.orders
    ADD COLUMN IF NOT EXISTS is_replacement BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS parent_order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS replacement_reason TEXT,
    ADD COLUMN IF NOT EXISTS held_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS hold_reason TEXT,
    ADD COLUMN IF NOT EXISTS served_at TIMESTAMPTZ;

ALTER TABLE public.order_items
    ADD COLUMN IF NOT EXISTS is_voided BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS void_reason TEXT,
    ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS replaced_by_order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL;

ALTER TABLE public.service_requests
    ADD COLUMN IF NOT EXISTS notes TEXT,
    ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Backfill legacy table statuses to canonical operational states
UPDATE public.tables SET status = 'OCCUPIED' WHERE status = 'ORDERING';
UPDATE public.tables SET status = 'NEW_ORDER' WHERE status = 'PENDING_APPROVAL';
UPDATE public.tables SET status = 'COOKING'
WHERE status = 'EATING'
  AND active_session_id IS NOT NULL
  AND EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.session_id = tables.active_session_id
        AND o.status IN ('IN_KITCHEN', 'ON_HOLD')
  );
UPDATE public.tables SET status = 'FOOD_READY'
WHERE status IN ('EATING', 'COOKING')
  AND active_session_id IS NOT NULL
  AND EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.session_id = tables.active_session_id
        AND o.status = 'READY'
  );

-- -----------------------------------------------------------------------------
-- 3. New Audit Table: dish_incidents
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dish_incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
    table_id UUID NOT NULL REFERENCES public.tables(id) ON DELETE CASCADE,
    table_code TEXT NOT NULL,
    session_id UUID REFERENCES public.table_sessions(id) ON DELETE SET NULL,
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    order_item_id UUID REFERENCES public.order_items(id) ON DELETE SET NULL,
    replacement_order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
    service_request_id UUID REFERENCES public.service_requests(id) ON DELETE SET NULL,
    original_dish TEXT NOT NULL,
    replacement_dish TEXT,
    quantity_affected INT NOT NULL DEFAULT 1 CHECK (quantity_affected > 0),
    wastage_cost NUMERIC(10,2) NOT NULL DEFAULT 0,
    reason TEXT NOT NULL,
    notes TEXT,
    resolution TEXT NOT NULL CHECK (resolution IN ('REMAKE', 'REPLACE_OTHER', 'VOID_ONLY')),
    reported_by TEXT NOT NULL DEFAULT 'STAFF' CHECK (reported_by IN ('GUEST', 'STAFF')),
    reported_by_staff TEXT,
    status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_dish_incidents_rest_created
    ON public.dish_incidents(restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dish_incidents_rest_status
    ON public.dish_incidents(restaurant_id, status);
CREATE INDEX IF NOT EXISTS idx_dish_incidents_created
    ON public.dish_incidents(created_at DESC);

-- Strict RLS on dish_incidents (Server Actions via service_role only)
ALTER TABLE public.dish_incidents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dish_incidents_service_role_all ON public.dish_incidents;
CREATE POLICY dish_incidents_service_role_all ON public.dish_incidents
    FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS dish_incidents_public_read ON public.dish_incidents;
CREATE POLICY dish_incidents_public_read ON public.dish_incidents
    FOR SELECT TO anon, authenticated USING (false);

DROP POLICY IF EXISTS dish_incidents_public_insert ON public.dish_incidents;
CREATE POLICY dish_incidents_public_insert ON public.dish_incidents
    FOR INSERT TO anon, authenticated WITH CHECK (false);

DROP POLICY IF EXISTS dish_incidents_public_update ON public.dish_incidents;
CREATE POLICY dish_incidents_public_update ON public.dish_incidents
    FOR UPDATE TO anon, authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS dish_incidents_public_delete ON public.dish_incidents;
CREATE POLICY dish_incidents_public_delete ON public.dish_incidents
    FOR DELETE TO anon, authenticated USING (false) WITH CHECK (false);

-- -----------------------------------------------------------------------------
-- 4. Concurrency & Replay Protection Indexes
-- -----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_session_per_table
    ON public.table_sessions(table_id)
    WHERE is_active = true;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_razorpay_payment_id
    ON public.payments(razorpay_payment_id)
    WHERE razorpay_payment_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. Billing Integrity Trigger: Auto-sync orders.subtotal from non-voided items
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.sync_order_subtotal()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_order_id UUID := COALESCE(NEW.order_id, OLD.order_id);
BEGIN
    UPDATE public.orders
    SET subtotal = COALESCE((
        SELECT SUM(unit_price * quantity)
        FROM public.order_items
        WHERE order_id = v_order_id
          AND is_voided = false
          AND prep_status NOT IN ('VOIDED', 'REPLACED')
    ), 0)
    WHERE id = v_order_id;
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_order_items_sync_subtotal ON public.order_items;
CREATE TRIGGER trg_order_items_sync_subtotal
    AFTER INSERT OR UPDATE OF prep_status, is_voided, quantity, unit_price OR DELETE
    ON public.order_items
    FOR EACH ROW
    EXECUTE FUNCTION public.sync_order_subtotal();

-- -----------------------------------------------------------------------------
-- 6. Authoritative Table State Machine RPC: recompute_table_status
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.recompute_table_status(p_table_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_session_id UUID;
    v_rest_id UUID;
    v_tax_pct NUMERIC(5,2);
    v_has_help BOOLEAN := FALSE;
    v_has_bill_req BOOLEAN := FALSE;
    v_has_ready BOOLEAN := FALSE;
    v_has_new BOOLEAN := FALSE;
    v_has_cooking BOOLEAN := FALSE;
    v_has_served BOOLEAN := FALSE;
    v_billable_subtotal NUMERIC(10,2) := 0;
    v_billable_total NUMERIC(10,2) := 0;
    v_paid_total NUMERIC(10,2) := 0;
    v_has_paid BOOLEAN := FALSE;
    v_next_status TEXT := 'OCCUPIED';
BEGIN
    SELECT t.active_session_id, t.restaurant_id, r.tax_percentage
    INTO v_session_id, v_rest_id, v_tax_pct
    FROM public.tables t
    JOIN public.restaurants r ON r.id = t.restaurant_id
    WHERE t.id = p_table_id
    FOR UPDATE OF t;

    IF NOT FOUND OR v_session_id IS NULL THEN
        UPDATE public.tables SET status = 'FREE' WHERE id = p_table_id AND status IS DISTINCT FROM 'FREE';
        RETURN 'FREE';
    END IF;

    SELECT
        BOOL_OR(type IN ('DISH_ISSUE', 'WAITER', 'WATER', 'NAPKINS')),
        BOOL_OR(type = 'BILL')
    INTO v_has_help, v_has_bill_req
    FROM public.service_requests
    WHERE session_id = v_session_id
      AND restaurant_id = v_rest_id
      AND status = 'OPEN';

    SELECT
        BOOL_OR(status = 'READY'),
        BOOL_OR(status = 'PENDING_APPROVAL'),
        BOOL_OR(status IN ('IN_KITCHEN', 'ON_HOLD')),
        BOOL_OR(status = 'SERVED'),
        COALESCE(SUM(CASE WHEN status <> 'CANCELLED' THEN subtotal ELSE 0 END), 0)
    INTO v_has_ready, v_has_new, v_has_cooking, v_has_served, v_billable_subtotal
    FROM public.orders
    WHERE session_id = v_session_id AND restaurant_id = v_rest_id;

    v_billable_total := ROUND(v_billable_subtotal * (1 + COALESCE(v_tax_pct, 5.0) / 100.0), 2);

    SELECT
        COALESCE(SUM(subtotal + tax_amount), 0),
        COUNT(*) > 0
    INTO v_paid_total, v_has_paid
    FROM public.payments
    WHERE session_id = v_session_id
      AND restaurant_id = v_rest_id
      AND status = 'PAID';

    IF COALESCE(v_has_help, FALSE) THEN
        v_next_status := 'HELP';
    ELSIF COALESCE(v_has_ready, FALSE) THEN
        v_next_status := 'FOOD_READY';
    ELSIF COALESCE(v_has_new, FALSE) THEN
        v_next_status := 'NEW_ORDER';
    ELSIF COALESCE(v_has_cooking, FALSE) THEN
        v_next_status := 'COOKING';
    ELSIF COALESCE(v_has_bill_req, FALSE) AND (v_paid_total + 1.0 < v_billable_total OR NOT v_has_paid) THEN
        v_next_status := 'BILL';
    ELSIF v_has_paid AND (v_paid_total + 1.0 >= v_billable_total OR v_billable_total = 0) THEN
        v_next_status := 'BILL_PAID';
    ELSIF COALESCE(v_has_served, FALSE) THEN
        v_next_status := 'EATING';
    ELSE
        v_next_status := 'OCCUPIED';
    END IF;

    UPDATE public.tables
    SET status = v_next_status
    WHERE id = p_table_id AND status IS DISTINCT FROM v_next_status;

    RETURN v_next_status;
END;
$$;

-- -----------------------------------------------------------------------------
-- 7. Atomic KDS Undo Ready RPC (protects against waiter racing to SERVED)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.undo_order_ready(
    p_restaurant_id UUID,
    p_order_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_order RECORD;
BEGIN
    SELECT id, table_id, status, ready_at
    INTO v_order
    FROM public.orders
    WHERE id = p_order_id AND restaurant_id = p_restaurant_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Order not found.');
    END IF;

    IF v_order.status <> 'READY' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Order has already moved to ' || v_order.status || '.');
    END IF;

    IF v_order.ready_at IS NULL OR v_order.ready_at < NOW() - INTERVAL '20 seconds' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Undo window expired.');
    END IF;

    UPDATE public.orders
    SET status = 'IN_KITCHEN', ready_at = NULL
    WHERE id = p_order_id AND restaurant_id = p_restaurant_id;

    UPDATE public.order_items
    SET prep_status = 'PREPARING'
    WHERE order_id = p_order_id
      AND restaurant_id = p_restaurant_id
      AND prep_status = 'READY'
      AND is_voided = false;

    PERFORM public.recompute_table_status(v_order.table_id);

    RETURN jsonb_build_object('success', true);
END;
$$;

-- -----------------------------------------------------------------------------
-- 8. Atomic Shift / Transfer Table RPC
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.transfer_table_session(
    p_restaurant_id UUID,
    p_from_table_id UUID,
    p_to_table_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_from RECORD;
    v_to RECORD;
    v_session_id UUID;
BEGIN
    IF p_from_table_id = p_to_table_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'Source and target tables must be different.');
    END IF;

    -- Lock both rows in deterministic UUID order to avoid deadlocks
    PERFORM 1
    FROM public.tables
    WHERE restaurant_id = p_restaurant_id
      AND id IN (p_from_table_id, p_to_table_id)
    ORDER BY id
    FOR UPDATE;

    SELECT id, table_code, status, active_session_id
    INTO v_from
    FROM public.tables
    WHERE id = p_from_table_id AND restaurant_id = p_restaurant_id;

    SELECT id, table_code, status, active_session_id
    INTO v_to
    FROM public.tables
    WHERE id = p_to_table_id AND restaurant_id = p_restaurant_id;

    IF v_from.id IS NULL OR v_to.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Table not found.');
    END IF;

    IF v_from.active_session_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Source table has no active session to transfer.');
    END IF;

    IF v_to.status <> 'FREE' OR v_to.active_session_id IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Destination table is not FREE.');
    END IF;

    v_session_id := v_from.active_session_id;

    UPDATE public.table_sessions
    SET table_id = p_to_table_id
    WHERE id = v_session_id AND restaurant_id = p_restaurant_id AND is_active = true;

    UPDATE public.orders
    SET table_id = p_to_table_id
    WHERE session_id = v_session_id AND restaurant_id = p_restaurant_id;

    UPDATE public.service_requests
    SET table_id = p_to_table_id
    WHERE session_id = v_session_id AND restaurant_id = p_restaurant_id;

    UPDATE public.dish_incidents
    SET table_id = p_to_table_id, table_code = v_to.table_code
    WHERE session_id = v_session_id AND restaurant_id = p_restaurant_id;

    UPDATE public.tables
    SET active_session_id = NULL, status = 'FREE'
    WHERE id = p_from_table_id AND restaurant_id = p_restaurant_id;

    UPDATE public.tables
    SET active_session_id = v_session_id
    WHERE id = p_to_table_id AND restaurant_id = p_restaurant_id;

    PERFORM public.recompute_table_status(p_to_table_id);

    RETURN jsonb_build_object('success', true, 'session_id', v_session_id, 'target_table_code', v_to.table_code);
END;
$$;

-- -----------------------------------------------------------------------------
-- 9. Realtime Publication Coverage
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    tbl TEXT;
    realtime_tables TEXT[] := ARRAY[
        'tables',
        'table_sessions',
        'cart_items',
        'orders',
        'order_items',
        'service_requests',
        'dish_incidents'
    ];
BEGIN
    FOREACH tbl IN ARRAY realtime_tables LOOP
        BEGIN
            EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
        EXCEPTION
            WHEN duplicate_object THEN NULL;
        END;
    END LOOP;
END $$;

COMMIT;
