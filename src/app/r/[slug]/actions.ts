'use server';

import { supabaseAdmin } from '@/lib/supabase/server';
import {
    TableGuest,
    CartItem,
    RequestType,
    ServiceRequestMetadata,
    TableSession,
    HostModeType,
} from '@/types/database';
import { recomputeTableStatus, updateTableStatusSafe, revalidateTenantSurfaces } from '@/lib/table-lifecycle';
import { hashHostPin, verifyHostPinHash, sanitizeTableSession } from '@/lib/host-pin';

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
    session?: TableSession;
}

async function broadcastHostModeUpdated(sessionId: string, session: TableSession) {
    try {
        const ch = supabaseAdmin.channel(`room:session:${sessionId}`);
        await ch.send({
            type: 'broadcast',
            event: 'HOST_MODE_UPDATED',
            payload: { session },
        });
        await supabaseAdmin.removeChannel(ch);
    } catch {
        // postgres_changes on table_sessions also delivers the update
    }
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
                // Reconnect existing guest identity (never expose host_pin_hash)
                return {
                    success: true,
                    data: {
                        sessionId: existingSession.id,
                        guestId: existingGuest.guest_id,
                        guestName: existingGuest.name,
                        guests: currentGuests,
                        session: sanitizeTableSession(existingSession as Record<string, unknown>),
                    },
                };
            }

            const updatedGuests: TableGuest[] = [
                ...currentGuests,
                { guest_id: newGuestId, name: trimmedName },
            ];

            const { data: updatedSessRow, error: updateErr } = await supabaseAdmin
                .from('table_sessions')
                .update({ guests: updatedGuests })
                .eq('id', existingSession.id)
                .eq('restaurant_id', restaurantId)
                .select('*')
                .single();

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
                    session: sanitizeTableSession(
                        (updatedSessRow || { ...existingSession, guests: updatedGuests }) as Record<string, unknown>
                    ),
                },
            };
        }
    }

    // 3. No active session -> Create new table_session
    const newSessionId = crypto.randomUUID();
    const initialGuests: TableGuest[] = [{ guest_id: newGuestId, name: trimmedName }];

    const { data: insertedSess, error: sessionInsertErr } = await supabaseAdmin
        .from('table_sessions')
        .insert({
            id: newSessionId,
            restaurant_id: restaurantId,
            table_id: tableId,
            guests: initialGuests,
            is_active: true,
        })
        .select('*')
        .single();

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
            session: sanitizeTableSession(
                (insertedSess || {
                    id: newSessionId,
                    restaurant_id: restaurantId,
                    table_id: tableId,
                    guests: initialGuests,
                    is_active: true,
                    started_at: new Date().toISOString(),
                    closed_at: null,
                }) as Record<string, unknown>
            ),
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
    placedByName: string,
    hostContext?: { deviceId?: string | null; pin?: string | null }
): Promise<ActionResult<{ orderId: string }>> {
    // 0. Resolve the authoritative session + table (same resolver addToSharedCart uses)
    const resolved = await resolveAuthoritativeSession(restaurantId, sessionId, tableId);
    if (!resolved) {
        return { success: false, error: 'Table session is closed or invalid.' };
    }
    const authoritativeSessionId = resolved.sessionId;
    const authoritativeTableId = resolved.tableId;

    // 0b. Enforce Host Mode KOT lock when host_mode_active === true
    const { data: sessRow } = await supabaseAdmin
        .from('table_sessions')
        .select('host_mode_active, host_device_id, host_mode_type, host_pin_hash')
        .eq('id', authoritativeSessionId)
        .eq('restaurant_id', restaurantId)
        .maybeSingle();

    if (sessRow?.host_mode_active) {
        if (!hostContext?.deviceId || hostContext.deviceId !== sessRow.host_device_id) {
            return {
                success: false,
                error: 'Host Mode is active: only the table Host can send orders to the kitchen.',
            };
        }
        if (sessRow.host_mode_type === 'pass_around' && sessRow.host_pin_hash) {
            if (!hostContext.pin || !verifyHostPinHash(hostContext.pin, sessRow.host_pin_hash)) {
                return {
                    success: false,
                    error: 'Enter the 4-digit Host PIN to confirm and send order.',
                };
            }
        }
    }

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

/**
 * 6. Enable Host Mode (Mehmaan Mode) with atomic race-condition lock
 */
export async function enableHostMode(input: {
    sessionId: string;
    deviceId: string;
    modeType: HostModeType;
    pin?: string | null;
}): Promise<ActionResult<{ session: TableSession }>> {
    const sessionId = input.sessionId?.trim();
    const deviceId = input.deviceId?.trim();
    if (!sessionId || !deviceId) {
        return { success: false, error: 'Missing table session or device identity.' };
    }
    if (input.modeType !== 'multi_phone' && input.modeType !== 'pass_around') {
        return { success: false, error: 'Invalid Host Mode type.' };
    }

    let pinHash: string | null = null;
    if (input.modeType === 'pass_around') {
        const trimmedPin = (input.pin || '').trim();
        if (!/^\d{4}$/.test(trimmedPin)) {
            return { success: false, error: 'Please set a valid 4-digit numeric Host PIN.' };
        }
        pinHash = hashHostPin(trimmedPin);
    }

    const { data: sess, error: sessErr } = await supabaseAdmin
        .from('table_sessions')
        .select('id, restaurant_id, is_active')
        .eq('id', sessionId)
        .eq('is_active', true)
        .maybeSingle();

    if (sessErr || !sess) {
        return { success: false, error: 'Active table session not found.' };
    }

    const { data: rest } = await supabaseAdmin
        .from('restaurants')
        .select('enable_host_mode')
        .eq('id', sess.restaurant_id)
        .maybeSingle();

    if (rest && rest.enable_host_mode === false) {
        return { success: false, error: 'Host Mode is disabled for this restaurant.' };
    }

    // Atomic conditional update: succeeds only if no other device claimed Host first
    const { data: updated, error: updateErr } = await supabaseAdmin
        .from('table_sessions')
        .update({
            host_mode_active: true,
            host_device_id: deviceId,
            host_mode_type: input.modeType,
            hide_prices_for_host: true,
            host_pin_hash: pinHash,
        })
        .eq('id', sessionId)
        .eq('is_active', true)
        .eq('host_mode_active', false)
        .is('host_device_id', null)
        .select('*')
        .maybeSingle();

    if (updateErr) {
        return { success: false, error: updateErr.message };
    }
    if (!updated) {
        return { success: false, error: 'Someone at your table is already hosting!' };
    }

    const sanitized = sanitizeTableSession(updated as Record<string, unknown>);
    await broadcastHostModeUpdated(sessionId, sanitized);
    return { success: true, data: { session: sanitized } };
}

/**
 * 7. Verify 4-digit Host PIN in constant time (never returns host_pin_hash)
 */
export async function verifyHostPin(input: {
    sessionId: string;
    pin: string;
}): Promise<ActionResult<{ valid: boolean }>> {
    const trimmedPin = (input.pin || '').trim();
    if (!/^\d{4}$/.test(trimmedPin)) {
        return { success: false, error: 'Please enter a 4-digit PIN.' };
    }

    const { data: sess, error } = await supabaseAdmin
        .from('table_sessions')
        .select('host_mode_active, host_pin_hash')
        .eq('id', input.sessionId)
        .maybeSingle();

    if (error || !sess || !sess.host_mode_active) {
        return { success: false, error: 'Host Mode is not active on this table.' };
    }

    const valid = verifyHostPinHash(trimmedPin, sess.host_pin_hash as string | null);
    if (!valid) {
        return { success: false, error: 'Incorrect Host PIN.' };
    }

    return { success: true, data: { valid: true } };
}

/**
 * 8. Disable Host Mode (Host-only, requires PIN if pass_around)
 */
export async function disableHostMode(input: {
    sessionId: string;
    deviceId: string;
    pin?: string | null;
}): Promise<ActionResult<{ session: TableSession }>> {
    const { data: sess, error } = await supabaseAdmin
        .from('table_sessions')
        .select('id, is_active, host_mode_active, host_device_id, host_mode_type, host_pin_hash')
        .eq('id', input.sessionId)
        .eq('is_active', true)
        .maybeSingle();

    if (error || !sess) {
        return { success: false, error: 'Active table session not found.' };
    }
    if (!sess.host_mode_active) {
        return { success: false, error: 'Host Mode is already off.' };
    }
    if (!input.deviceId || sess.host_device_id !== input.deviceId) {
        return { success: false, error: 'Only the table Host can disable Host Mode.' };
    }
    if (sess.host_mode_type === 'pass_around' && sess.host_pin_hash) {
        const trimmedPin = (input.pin || '').trim();
        if (!verifyHostPinHash(trimmedPin, sess.host_pin_hash as string)) {
            return { success: false, error: 'Enter the 4-digit Host PIN to turn off Host Mode.' };
        }
    }

    const { data: updated, error: updateErr } = await supabaseAdmin
        .from('table_sessions')
        .update({
            host_mode_active: false,
            host_device_id: null,
            host_pin_hash: null,
            hide_prices_for_host: true,
            host_mode_type: null,
        })
        .eq('id', input.sessionId)
        .select('*')
        .single();

    if (updateErr || !updated) {
        return { success: false, error: updateErr?.message || 'Failed to disable Host Mode.' };
    }

    const sanitized = sanitizeTableSession(updated as Record<string, unknown>);
    await broadcastHostModeUpdated(input.sessionId, sanitized);
    return { success: true, data: { session: sanitized } };
}
