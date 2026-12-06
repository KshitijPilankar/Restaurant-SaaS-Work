'use server';

import { supabaseAdmin } from '@/lib/supabase/server';
import {
    TableGuest,
    CartItem,
    RequestType,
    ServiceRequestMetadata,
} from '@/types/database';
import { recomputeTableStatus, updateTableStatusSafe, revalidateTenantSurfaces } from '@/lib/table-lifecycle';

export interface ActionResult<T = unknown> {
    success: boolean;
    data?: T;
    error?: string;
}

export interface JoinSessionResult {
    sessionId: string;
    guestId: string;
    guestName: string;
    guests: TableGuest[];
}

interface ResolvedSession {
    /** The one authoritative session id: tables.active_session_id when active, else the client's. */
    sessionId: string;
    tableId: string;
    /** Every session id whose cart rows belong to this table's live session (authoritative + client's stale one). */
    cartSessionIds: string[];
}

/**
 * Single source of truth for "which table_session does this cart belong to".
 * Both addToSharedCart and placeSharedOrder go through here so the cart a guest fills is
 * exactly the cart that gets ordered, even if the browser holds a stale session id
 * (table reset / transfer / second session) or the table's active session was re-linked.
 */
async function resolveAuthoritativeSession(
    restaurantId: string,
    clientSessionId: string,
    clientTableId?: string
): Promise<ResolvedSession | null> {
    const { data: clientSession } = clientSessionId
        ? await supabaseAdmin
              .from('table_sessions')
              .select('id, table_id, is_active')
              .eq('id', clientSessionId)
              .eq('restaurant_id', restaurantId)
              .maybeSingle()
        : { data: null };

    const tableId = (clientSession?.table_id as string | undefined) || clientTableId;
    if (!tableId) return null;

    const { data: table } = await supabaseAdmin
        .from('tables')
        .select('id, active_session_id')
        .eq('id', tableId)
        .eq('restaurant_id', restaurantId)
        .maybeSingle();
    if (!table) return null;

    let sessionId: string | null = null;
    if (table.active_session_id) {
        const { data: activeSess } = await supabaseAdmin
            .from('table_sessions')
            .select('id')
            .eq('id', table.active_session_id)
            .eq('restaurant_id', restaurantId)
            .eq('is_active', true)
            .maybeSingle();
        if (activeSess) sessionId = activeSess.id as string;
    }
    if (!sessionId && clientSession?.is_active && clientSession.table_id === table.id) {
        sessionId = clientSession.id as string;
    }
    if (!sessionId) return null;

    const cartSessionIds = [sessionId];
    if (
        clientSession &&
        clientSession.id !== sessionId &&
        clientSession.is_active &&
        clientSession.table_id === table.id
    ) {
        cartSessionIds.push(clientSession.id as string);
    }
    return { sessionId, tableId: table.id as string, cartSessionIds };
}

/**
 * 1. Join or Create a Table Session:
 * If table already has an active session, appends the guest.
 * If not, creates a new table_sessions row and updates table.status to 'ORDERING'.
 */
export async function joinOrCreateTableSession(
    restaurantId: string,
    tableId: string,
    guestName: string
): Promise<ActionResult<JoinSessionResult>> {
    const trimmedName = guestName?.trim();
    if (!trimmedName) {
        return { success: false, error: 'Please enter your name.' };
    }

    // 1. Fetch current table to verify existence and check active_session_id
    const { data: table, error: tableErr } = await supabaseAdmin
        .from('tables')
        .select('id, active_session_id, status')
        .eq('id', tableId)
        .eq('restaurant_id', restaurantId)
        .single();

    if (tableErr || !table) {
        return { success: false, error: 'Table not found.' };
    }

    const newGuestId = crypto.randomUUID();

    // 2. Check if active session already exists on this table
    if (table.active_session_id) {
        const { data: existingSession } = await supabaseAdmin
            .from('table_sessions')
            .select('*')
            .eq('id', table.active_session_id)
            .eq('restaurant_id', restaurantId)
            .eq('is_active', true)
            .maybeSingle();

        if (existingSession) {
            const currentGuests: TableGuest[] = Array.isArray(existingSession.guests)
                ? (existingSession.guests as TableGuest[])
                : [];

            // Check if guest with same name already exists in this session
            const existingGuest = currentGuests.find(
                (g) => g.name.toLowerCase() === trimmedName.toLowerCase()
            );

            if (existingGuest) {
                // Reconnect existing guest identity
                return {
                    success: true,
                    data: {
                        sessionId: existingSession.id,
                        guestId: existingGuest.guest_id,
                        guestName: existingGuest.name,
                        guests: currentGuests,
                    },
                };
            }

            const updatedGuests: TableGuest[] = [
                ...currentGuests,
                { guest_id: newGuestId, name: trimmedName },
            ];

            const { error: updateErr } = await supabaseAdmin
                .from('table_sessions')
                .update({ guests: updatedGuests })
                .eq('id', existingSession.id)
                .eq('restaurant_id', restaurantId);

            if (updateErr) {
                return { success: false, error: 'Failed to join table session.' };
            }

            if (table.status === 'FREE') {
                await recomputeTableStatus(restaurantId, tableId);
            }

            return {
                success: true,
                data: {
                    sessionId: existingSession.id,
                    guestId: newGuestId,
                    guestName: trimmedName,
                    guests: updatedGuests,
                },
            };
        }
    }

    // 3. No active session -> Create new table_session
    const newSessionId = crypto.randomUUID();
    const initialGuests: TableGuest[] = [{ guest_id: newGuestId, name: trimmedName }];

    const { error: sessionInsertErr } = await supabaseAdmin
        .from('table_sessions')
        .insert({
            id: newSessionId,
            restaurant_id: restaurantId,
            table_id: tableId,
            guests: initialGuests,
            is_active: true,
        });

    if (sessionInsertErr) {
        return { success: false, error: `Failed to create table session: ${sessionInsertErr.message}` };
    }

    // 4. Link session to table and mark OCCUPIED (fallback to ORDERING if legacy enum)
    const { error: tableUpdateErr } = await supabaseAdmin
        .from('tables')
        .update({ active_session_id: newSessionId })
        .eq('id', tableId)
        .eq('restaurant_id', restaurantId);

    if (tableUpdateErr) {
        return { success: false, error: 'Failed to update table status.' };
    }

    await updateTableStatusSafe(restaurantId, tableId, 'OCCUPIED');
    await revalidateTenantSurfaces(restaurantId);

    return {
        success: true,
        data: {
            sessionId: newSessionId,
            guestId: newGuestId,
            guestName: trimmedName,
            guests: initialGuests,
        },
    };
}

/**
 * 2. Add Item to Shared Table Cart:
 * Scoped to restaurant_id and session_id.
 * If the exact same item, variant, and guest already exists, increments quantity.
 */
export async function addToSharedCart(input: {
    restaurantId: string;
    sessionId: string;
    menuItemId: string;
    addedByGuestId: string;
    addedByName: string;
    variantName?: string | null;
    unitPrice?: number;
    quantity: number;
    notes?: string | null;
}): Promise<ActionResult<{ cartItem: CartItem }>> {
    const qty = Math.max(1, Number(input.quantity) || 1);
    const variantName = input.variantName?.trim() || null;
    const notes = input.notes?.trim() || null;

    // 1 + 2. Resolve the authoritative session and the dish in parallel (independent reads; this action runs
    // in the background of an optimistic UI, so it must stay as short as possible). It deliberately does not
    // revalidate any route: the guest screen owns the cart state and Realtime syncs other diners.
    const [resolved, menuRes] = await Promise.all([
        resolveAuthoritativeSession(input.restaurantId, input.sessionId),
        supabaseAdmin
            .from('menu_items')
            .select('id, base_price, variants, is_available')
            .eq('id', input.menuItemId)
            .eq('restaurant_id', input.restaurantId)
            .maybeSingle(),
    ]);
    if (!resolved) {
        return { success: false, error: 'Table session is closed or invalid.' };
    }
    const sessionId = resolved.sessionId;

    // Authoritative server-side price resolution (prevents client price tampering)
    const { data: menuItem, error: menuErr } = menuRes;

    if (menuErr || !menuItem) {
        return { success: false, error: 'Menu item not found.' };
    }

    if (menuItem.is_available === false) {
        return { success: false, error: 'This item is currently sold out.' };
    }

    let authoritativeUnitPrice = Number(menuItem.base_price);
    if (variantName && Array.isArray(menuItem.variants)) {
        interface MenuItemVariant {
            name: string;
            price_delta?: number;
        }
        const variant = (menuItem.variants as MenuItemVariant[]).find((v) => v.name === variantName);
        if (variant && typeof variant.price_delta === 'number') {
            authoritativeUnitPrice += variant.price_delta;
        }
    }

    if (isNaN(authoritativeUnitPrice) || authoritativeUnitPrice < 0) {
        return { success: false, error: 'Invalid dish pricing.' };
    }

    // Check for existing cart item by same guest with same variant
    let query = supabaseAdmin
        .from('cart_items')
        .select('*')
        .eq('restaurant_id', input.restaurantId)
        .eq('session_id', sessionId)
        .eq('menu_item_id', input.menuItemId)
        .eq('added_by_guest_id', input.addedByGuestId);

    if (variantName) {
        query = query.eq('variant_name', variantName);
    } else {
        query = query.is('variant_name', null);
    }

    const { data: existingItem } = await query.maybeSingle();

    if (existingItem) {
        const newQty = existingItem.quantity + qty;
        const { data: updatedItem, error } = await supabaseAdmin
            .from('cart_items')
            .update({
                quantity: newQty,
                unit_price: authoritativeUnitPrice,
                notes: notes || existingItem.notes,
            })
            .eq('id', existingItem.id)
            .eq('restaurant_id', input.restaurantId)
            .select()
            .single();

        if (error) {
            return { success: false, error: error.message };
        }
        return { success: true, data: { cartItem: updatedItem as CartItem } };
    }

    // Insert new cart item with verified authoritative price
    const { data: newItem, error } = await supabaseAdmin
        .from('cart_items')
        .insert({
            restaurant_id: input.restaurantId,
            session_id: sessionId,
            menu_item_id: input.menuItemId,
            added_by_guest_id: input.addedByGuestId,
            added_by_name: input.addedByName,
            variant_name: variantName,
            unit_price: authoritativeUnitPrice,
            quantity: qty,
            notes,
        })
        .select()
        .single();

    if (error || !newItem) {
        return { success: false, error: error?.message || 'Failed to add item to cart.' };
    }

    return { success: true, data: { cartItem: newItem as CartItem } };
}

/**
 * 3. Update Cart Item Quantity or Remove:
 * If newQuantity <= 0, deletes the row.
 */
export async function updateCartItemQuantity(
    restaurantId: string,
    sessionId: string,
    cartItemId: string,
    newQuantity: number
): Promise<ActionResult> {
    const resolved = await resolveAuthoritativeSession(restaurantId, sessionId);
    const sessionIds = resolved?.cartSessionIds ?? [sessionId];

    if (newQuantity <= 0) {
        const { error } = await supabaseAdmin
            .from('cart_items')
            .delete()
            .eq('id', cartItemId)
            .eq('restaurant_id', restaurantId)
            .in('session_id', sessionIds);

        if (error) {
            return { success: false, error: error.message };
        }
        return { success: true };
    }

    const { error } = await supabaseAdmin
        .from('cart_items')
        .update({ quantity: newQuantity })
        .eq('id', cartItemId)
        .eq('restaurant_id', restaurantId)
        .in('session_id', sessionIds);

    if (error) {
        return { success: false, error: error.message };
    }
    return { success: true };
}

/**
 * 4. Place Shared Order:
 * Atomically reads cart_items, creates an orders row with status 'PENDING_APPROVAL',
 * inserts order_items (mapping station_id from menu_items for KDS split),
 * empties cart_items, and updates tables.status to 'PENDING_APPROVAL'.
 */
export async function placeSharedOrder(
    restaurantId: string,
    tableId: string,
    sessionId: string,
    placedByName: string
): Promise<ActionResult<{ orderId: string }>> {
    // 0. Resolve the authoritative session + table (same resolver addToSharedCart uses)
    const resolved = await resolveAuthoritativeSession(restaurantId, sessionId, tableId);
    if (!resolved) {
        return { success: false, error: 'Table session is closed or invalid.' };
    }
    const authoritativeSessionId = resolved.sessionId;
    const authoritativeTableId = resolved.tableId;

    // 1. Fetch current cart items (authoritative session + the browser's own session if it differs)
    const { data: cartItems, error: cartErr } = await supabaseAdmin
        .from('cart_items')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .in('session_id', resolved.cartSessionIds)
        .order('created_at', { ascending: true });

    if (cartErr) {
        return { success: false, error: `Could not read your table cart: ${cartErr.message}` };
    }
    if (!cartItems || cartItems.length === 0) {
        return { success: false, error: 'Your table cart is empty.' };
    }

    // 2. Fetch menu items to map station_id and dish names
    const menuItemIds = Array.from(new Set(cartItems.map((ci) => ci.menu_item_id)));
    const { data: menuItems } = await supabaseAdmin
        .from('menu_items')
        .select('id, name, station_id')
        .eq('restaurant_id', restaurantId)
        .in('id', menuItemIds);

    const itemMap = new Map((menuItems || []).map((m) => [m.id, m]));

    // 3. Compute Subtotal
    const subtotal = cartItems.reduce(
        (sum, item) => sum + Number(item.unit_price) * item.quantity,
        0
    );

    // 4. Insert Order
    const { data: order, error: orderErr } = await supabaseAdmin
        .from('orders')
        .insert({
            restaurant_id: restaurantId,
            table_id: authoritativeTableId,
            session_id: authoritativeSessionId,
            placed_by_name: placedByName || 'Table Guest',
            status: 'PENDING_APPROVAL',
            subtotal,
        })
        .select()
        .single();

    if (orderErr || !order) {
        return { success: false, error: `Failed to create order: ${orderErr?.message}` };
    }

    // 5. Insert Order Items
    const orderItemsToInsert = cartItems.map((ci) => {
        const mi = itemMap.get(ci.menu_item_id);
        return {
            restaurant_id: restaurantId,
            order_id: order.id,
            menu_item_id: ci.menu_item_id,
            station_id: mi?.station_id || null,
            item_name: mi?.name || 'Dish',
            variant_name: ci.variant_name,
            quantity: ci.quantity,
            unit_price: ci.unit_price,
            ordered_by_name: ci.added_by_name,
            notes: ci.notes,
            prep_status: 'QUEUED' as const,
        };
    });

    const { error: itemsErr } = await supabaseAdmin
        .from('order_items')
        .insert(orderItemsToInsert);

    if (itemsErr) {
        // Do not leave an empty orphan order behind; the cart stays intact so the guest can retry.
        await supabaseAdmin.from('orders').delete().eq('id', order.id).eq('restaurant_id', restaurantId);
        return { success: false, error: `Failed to create order items: ${itemsErr.message}` };
    }

    // 6. Clear only the cart rows that were just ordered (items added mid-order stay in the cart)
    await supabaseAdmin
        .from('cart_items')
        .delete()
        .eq('restaurant_id', restaurantId)
        .in('id', cartItems.map((ci) => ci.id));

    // 7. Recompute table status -> NEW_ORDER (awaiting waiter approval)
    await recomputeTableStatus(restaurantId, authoritativeTableId);

    return { success: true, data: { orderId: order.id } };
}

/**
 * 5. Create Service Request (Call Waiter / Water / Napkins / Bill / Dish Issue):
 * Scoped to restaurant_id and authoritative table_id.
 */
export async function createServiceRequest(
    restaurantId: string,
    tableId: string,
    sessionId: string | null,
    type: RequestType,
    details?: { notes?: string | null; metadata?: ServiceRequestMetadata | null }
): Promise<ActionResult> {
    let authoritativeTableId = tableId;
    if (sessionId) {
        const { data: activeSess } = await supabaseAdmin
            .from('table_sessions')
            .select('table_id')
            .eq('id', sessionId)
            .eq('restaurant_id', restaurantId)
            .eq('is_active', true)
            .maybeSingle();
        if (activeSess?.table_id) {
            authoritativeTableId = activeSess.table_id;
        }
    }

    const basePayload = {
        restaurant_id: restaurantId,
        table_id: authoritativeTableId,
        session_id: sessionId || null,
        type,
        status: 'OPEN' as const,
    };

    const extendedPayload =
        details && (details.notes || details.metadata)
            ? {
                  ...basePayload,
                  notes: details.notes?.trim() || null,
                  metadata: details.metadata || {},
              }
            : basePayload;

    let { error } = await supabaseAdmin.from('service_requests').insert(extendedPayload);

    // Graceful fallback if migration has not yet added DISH_ISSUE enum / notes / metadata
    if (error && (error.code === '22P02' || error.code === 'PGRST204' || error.message?.includes('column'))) {
        const fallbackType = type === 'DISH_ISSUE' ? 'WAITER' : type;
        const retry = await supabaseAdmin.from('service_requests').insert({
            ...basePayload,
            type: fallbackType,
        });
        error = retry.error;
    }

    if (error) {
        return { success: false, error: error.message };
    }

    // Recompute table status -> HELP (or BILL)
    await recomputeTableStatus(restaurantId, authoritativeTableId);

    return { success: true };
}
