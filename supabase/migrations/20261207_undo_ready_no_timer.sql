-- Undo Ready no longer expires: the chef can revert READY -> IN_KITCHEN at any time
-- until the waiter marks the order SERVED. Safe to re-run.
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

    IF v_order.status = 'SERVED' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Waiter has already marked this order as Served.');
    END IF;

    IF v_order.status <> 'READY' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Order has already moved to ' || v_order.status || '.');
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
