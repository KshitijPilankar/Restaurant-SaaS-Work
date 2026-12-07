'use server';

import crypto from 'crypto';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { supabaseAdmin } from '@/lib/supabase/server';
import {
    StaffRole,
    ItemPrepStatus,
    IncidentResolution,
    DishIncident,
} from '@/types/database';
import { recomputeTableStatus, updateTableStatusSafe, revalidateTenantSurfaces } from '@/lib/table-lifecycle';

export interface ActionResult<T = unknown> {
    success: boolean;
    data?: T;
    error?: string;
}

export interface StaffSessionData {
    staffId: string;
    name: string;
    role: StaffRole;
    restaurantId: string;
    restaurantSlug: string;
    iat?: number;
}

// In-memory PIN rate limiting tracking map (per restaurant slug)
const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 15 * 60 * 1000; // 15-minute lockout
const STAFF_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const pinRateLimitMap = new Map<string, { attempts: number; lockedUntil: number }>();

function getStaffSessionSecret(): string {
    const secret =
        process.env.STAFF_SESSION_SECRET?.trim() ||
        process.env.SUPER_ADMIN_PASSKEY?.trim() ||
        process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (!secret) {
        throw new Error('Staff session secret is not configured.');
    }
    return secret;
}

function signStaffCookie(payload: StaffSessionData): string {
    const data: StaffSessionData = { ...payload, iat: Date.now() };
    const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
    const sig = crypto
        .createHmac('sha256', getStaffSessionSecret())
        .update(encoded)
        .digest('base64url');
    return `v1.${encoded}.${sig}`;
}

function verifyStaffCookie(raw: string): StaffSessionData | null {
    if (!raw || !raw.startsWith('v1.')) return null;
    const parts = raw.split('.');
    if (parts.length !== 3) return null;
    const [, encoded, sig] = parts;
    try {
        const expected = crypto
            .createHmac('sha256', getStaffSessionSecret())
            .update(encoded)
            .digest('base64url');
        const sigBuf = Buffer.from(sig);
        const expBuf = Buffer.from(expected);
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            return null;
        }
        const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as StaffSessionData;
        if (!parsed || !parsed.restaurantId || !parsed.role) return null;
        if (parsed.iat && Date.now() - parsed.iat > STAFF_SESSION_TTL_MS) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
}

/**
 * 1. Verify 4-digit Staff PIN & establish HMAC-signed HTTP-only session cookie (12-hour expiry)
 * Includes brute-force protection with 5 attempts max per 15 minutes.
 */
export async function verifyStaffPin(
    slug: string,
    pinCode: string,
    requiredRole?: StaffRole
): Promise<ActionResult<{ staff: { id: string; name: string; role: StaffRole } }>> {
    const trimmedPin = pinCode.trim();
    if (trimmedPin.length !== 4) {
        return { success: false, error: 'Please enter a 4-digit PIN.' };
    }

    const rateLimitKey = slug.toLowerCase();
    const currentRate = pinRateLimitMap.get(rateLimitKey);
    const now = Date.now();

    if (currentRate && currentRate.lockedUntil > now) {
        const remainingMins = Math.ceil((currentRate.lockedUntil - now) / 60000);
        return {
            success: false,
            error: `Too many failed attempts. PIN entry is locked for ${remainingMins} more minute(s).`,
        };
    }

    const { data: restaurant, error: restErr } = await supabaseAdmin
        .from('restaurants')
        .select('id, slug')
        .eq('slug', slug)
        .maybeSingle();

    if (restErr || !restaurant) {
        return { success: false, error: 'Restaurant not found.' };
    }

    const { data: staff, error: staffErr } = await supabaseAdmin
        .from('staff_users')
        .select('id, name, role, is_active')
        .eq('restaurant_id', restaurant.id)
        .eq('pin_code', trimmedPin)
        .eq('is_active', true)
        .maybeSingle();

    if (staffErr || !staff) {
        const record =
            currentRate && currentRate.lockedUntil <= now
                ? { attempts: 1, lockedUntil: 0 }
                : { attempts: (currentRate?.attempts || 0) + 1, lockedUntil: 0 };

        if (record.attempts >= PIN_MAX_ATTEMPTS) {
            record.lockedUntil = now + PIN_LOCKOUT_MS;
            pinRateLimitMap.set(rateLimitKey, record);
            return {
                success: false,
                error: 'Too many failed PIN attempts. PIN entry is locked for 15 minutes.',
            };
        }

        pinRateLimitMap.set(rateLimitKey, record);
        const remaining = PIN_MAX_ATTEMPTS - record.attempts;
        return {
            success: false,
            error: `Invalid PIN. ${remaining} attempt(s) remaining before 15-minute lockout.`,
        };
    }

    if (requiredRole && staff.role !== requiredRole && staff.role !== 'OWNER') {
        return { success: false, error: `Access denied. ${requiredRole} PIN required for this portal.` };
    }

    pinRateLimitMap.delete(rateLimitKey);

    const sessionPayload: StaffSessionData = {
        staffId: staff.id,
        name: staff.name,
        role: staff.role as StaffRole,
        restaurantId: restaurant.id,
        restaurantSlug: restaurant.slug,
    };

    const cookieStore = await cookies();
    cookieStore.set(`dineos_staff_${slug}`, signStaffCookie(sessionPayload), {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 12 * 60 * 60,
        path: '/',
    });

    return {
        success: true,
        data: {
            staff: {
                id: staff.id,
                name: staff.name,
                role: staff.role as StaffRole,
            },
        },
    };
}

/**
 * 2. Logout Staff
 */
export async function logoutStaff(slug: string): Promise<ActionResult> {
    const cookieStore = await cookies();
    cookieStore.delete(`dineos_staff_${slug}`);
    revalidatePath(`/staff/${slug}/floor`);
    revalidatePath(`/staff/${slug}/kds`);
    return { success: true };
}

/**
 * Helper to verify staff session from cookies
 */
export async function getStaffSession(slug: string): Promise<StaffSessionData | null> {
    const cookieStore = await cookies();
    const raw = cookieStore.get(`dineos_staff_${slug}`)?.value;
    if (!raw) return null;
    return verifyStaffCookie(raw);
}

/**
 * Strict Server Action Authorization Guard:
 * Checks for an HMAC-verified staff session matching restaurantId and optional role requirements.
 */
export async function requireStaffAuth(
    restaurantId: string,
    slug?: string,
    allowedRoles?: StaffRole[]
): Promise<ActionResult<StaffSessionData>> {
    const cookieStore = await cookies();
    let session: StaffSessionData | null = null;

    if (slug) {
        const raw = cookieStore.get(`dineos_staff_${slug}`)?.value;
        if (raw) {
            session = verifyStaffCookie(raw);
        }
    } else {
        const allCookies = cookieStore.getAll();
        for (const c of allCookies) {
            if (c.name.startsWith('dineos_staff_')) {
                const parsed = verifyStaffCookie(c.value);
                if (parsed && parsed.restaurantId === restaurantId) {
                    session = parsed;
                    break;
                }
            }
        }
    }

    if (!session) {
        return { success: false, error: 'Unauthorized: Staff session expired or not authenticated.' };
    }

    if (session.restaurantId !== restaurantId) {
        return { success: false, error: 'Unauthorized: Cross-tenant session mismatch.' };
    }

    if (allowedRoles && allowedRoles.length > 0) {
        if (session.role !== 'OWNER' && !allowedRoles.includes(session.role)) {
            return { success: false, error: 'Access denied: Insufficient role permissions.' };
        }
    }

    return { success: true, data: session };
}

/**
 * 3. Approve Incoming Guest Order -> Move to IN_KITCHEN & recompute Table to COOKING
 */
export async function approveOrder(
    restaurantId: string,
    orderId: string,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER', 'KITCHEN']);
    if (!auth.success) return { success: false, error: auth.error };

    const { data: order, error: orderFetchErr } = await supabaseAdmin
        .from('orders')
        .select('id, table_id, status')
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId)
        .single();

    if (orderFetchErr || !order) {
        return { success: false, error: 'Order not found.' };
    }

    const { error: orderUpdateErr } = await supabaseAdmin
        .from('orders')
        .update({
            status: 'IN_KITCHEN',
            approved_at: new Date().toISOString(),
        })
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId);

    if (orderUpdateErr) {
        return { success: false, error: orderUpdateErr.message };
    }

    await recomputeTableStatus(restaurantId, order.table_id);
    return { success: true };
}

/**
 * 4. Reject Guest Order -> Move to CANCELLED & recompute Table status
 */
export async function rejectOrder(
    restaurantId: string,
    orderId: string,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER', 'KITCHEN']);
    if (!auth.success) return { success: false, error: auth.error };

    const { data: order } = await supabaseAdmin
        .from('orders')
        .select('id, table_id')
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId)
        .single();

    if (!order) {
        return { success: false, error: 'Order not found.' };
    }

    const { error } = await supabaseAdmin
        .from('orders')
        .update({ status: 'CANCELLED' })
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId);

    if (error) {
        return { success: false, error: error.message };
    }

    await recomputeTableStatus(restaurantId, order.table_id);
    return { success: true };
}

/**
 * 5. KDS Hold / Pause & Resume Order
 */
export async function holdOrder(
    restaurantId: string,
    orderId: string,
    holdReason?: string,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER', 'KITCHEN']);
    if (!auth.success) return { success: false, error: auth.error };

    const { data: order } = await supabaseAdmin
        .from('orders')
        .select('id, table_id, status')
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId)
        .single();

    if (!order) return { success: false, error: 'Order not found.' };
    if (order.status !== 'IN_KITCHEN') {
        return { success: false, error: 'Only active kitchen tickets can be placed on hold.' };
    }

    const { error } = await supabaseAdmin
        .from('orders')
        .update({
            status: 'ON_HOLD',
            held_at: new Date().toISOString(),
            hold_reason: holdReason?.trim() || 'Paced by kitchen',
        })
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId);

    if (error) return { success: false, error: error.message };

    await recomputeTableStatus(restaurantId, order.table_id);
    return { success: true };
}

export async function resumeOrder(
    restaurantId: string,
    orderId: string,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER', 'KITCHEN']);
    if (!auth.success) return { success: false, error: auth.error };

    const { data: order } = await supabaseAdmin
        .from('orders')
        .select('id, table_id, status')
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId)
        .single();

    if (!order) return { success: false, error: 'Order not found.' };

    const { error } = await supabaseAdmin
        .from('orders')
        .update({
            status: 'IN_KITCHEN',
            held_at: null,
            hold_reason: null,
        })
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId);

    if (error) return { success: false, error: error.message };

    await recomputeTableStatus(restaurantId, order.table_id);
    return { success: true };
}

/**
 * 6. Update Order Item Prep Status (QUEUED -> PREPARING -> READY)
 * Excludes voided/replaced items when determining whether the order is READY.
 * Recomputes table status (-> FOOD_READY) when all items finish.
 */
export async function updateOrderItemPrepStatus(
    restaurantId: string,
    itemId: string,
    prepStatus: ItemPrepStatus,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER', 'KITCHEN']);
    if (!auth.success) return { success: false, error: auth.error };

    const { data: updatedItem, error: itemErr } = await supabaseAdmin
        .from('order_items')
        .update({ prep_status: prepStatus })
        .eq('id', itemId)
        .eq('restaurant_id', restaurantId)
        .eq('is_voided', false)
        .select('order_id')
        .single();

    if (itemErr || !updatedItem) {
        return { success: false, error: itemErr?.message || 'Item not found.' };
    }

    const { data: allItems } = await supabaseAdmin
        .from('order_items')
        .select('prep_status, is_voided')
        .eq('order_id', updatedItem.order_id)
        .eq('restaurant_id', restaurantId);

    const activeItems = (allItems || []).filter(
        (i) => !i.is_voided && i.prep_status !== 'VOIDED' && i.prep_status !== 'REPLACED'
    );

    if (activeItems.length > 0) {
        const allReadyOrServed = activeItems.every(
            (i) => i.prep_status === 'READY' || i.prep_status === 'SERVED'
        );

        if (allReadyOrServed) {
            const { data: ord } = await supabaseAdmin
                .from('orders')
                .update({
                    status: 'READY',
                    ready_at: new Date().toISOString(),
                })
                .eq('id', updatedItem.order_id)
                .eq('restaurant_id', restaurantId)
                .select('table_id')
                .single();

            if (ord?.table_id) {
                await recomputeTableStatus(restaurantId, ord.table_id);
            }
        }
    }

    return { success: true };
}

/**
 * 7. Bump Entire Order Ready (Kitchen Chef Action) -> Table becomes FOOD_READY
 */
export async function bumpOrderReady(
    restaurantId: string,
    orderId: string,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER', 'KITCHEN']);
    if (!auth.success) return { success: false, error: auth.error };

    // Only advance non-voided queued/preparing items (preserve VOIDED/REPLACED/SERVED)
    await supabaseAdmin
        .from('order_items')
        .update({ prep_status: 'READY' })
        .eq('order_id', orderId)
        .eq('restaurant_id', restaurantId)
        .eq('is_voided', false)
        .in('prep_status', ['QUEUED', 'PREPARING']);

    const { data: order, error } = await supabaseAdmin
        .from('orders')
        .update({
            status: 'READY',
            ready_at: new Date().toISOString(),
            held_at: null,
            hold_reason: null,
        })
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId)
        .select('table_id')
        .single();

    if (error) {
        return { success: false, error: error.message };
    }

    if (order?.table_id) {
        await recomputeTableStatus(restaurantId, order.table_id);
    }

    return { success: true };
}

const ALREADY_SERVED_MESSAGE = 'Waiter has already marked this order as Served.';

function describeUndoBlock(rawError: string | undefined, status?: string): string {
    if (status === 'SERVED' || /moved to SERVED|already.*served/i.test(rawError || '')) {
        return ALREADY_SERVED_MESSAGE;
    }
    return rawError || 'Cannot undo ready state.';
}

/**
 * 8. Undo Ready (no time limit)
 * Reverts READY -> IN_KITCHEN at any time, for as long as floor staff has not marked the order SERVED.
 */
export async function revertOrderReady(
    restaurantId: string,
    orderId: string,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER', 'KITCHEN']);
    if (!auth.success) return { success: false, error: auth.error };

    try {
        const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc('undo_order_ready', {
            p_restaurant_id: restaurantId,
            p_order_id: orderId,
        });
        if (!rpcErr && rpcRes && typeof rpcRes === 'object') {
            const parsed = rpcRes as { success?: boolean; error?: string };
            if (parsed.success === true) {
                await revalidateTenantSurfaces(restaurantId, slug);
                return { success: true };
            }
            // A database still on the old time-limited function reports "Undo window expired."; the
            // status-guarded update below applies the timerless rule instead.
            if (parsed.success === false && !/window expired/i.test(parsed.error || '')) {
                return { success: false, error: describeUndoBlock(parsed.error) };
            }
        }
    } catch {
        // Fallback if RPC not yet deployed
    }

    const { data: order } = await supabaseAdmin
        .from('orders')
        .select('id, table_id, status')
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId)
        .single();

    if (!order) return { success: false, error: 'Order not found.' };
    if (order.status !== 'READY') {
        return {
            success: false,
            error: describeUndoBlock(`Order has already moved to ${order.status}.`, order.status),
        };
    }

    // Status-guarded: if the waiter marks it SERVED between the read and this write, no row changes.
    const { data: reverted, error } = await supabaseAdmin
        .from('orders')
        .update({ status: 'IN_KITCHEN', ready_at: null })
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId)
        .eq('status', 'READY')
        .select('id');

    if (error) return { success: false, error: error.message };
    if (!reverted || reverted.length === 0) {
        return { success: false, error: ALREADY_SERVED_MESSAGE };
    }

    await supabaseAdmin
        .from('order_items')
        .update({ prep_status: 'PREPARING' })
        .eq('order_id', orderId)
        .eq('restaurant_id', restaurantId)
        .eq('prep_status', 'READY')
        .eq('is_voided', false);

    await recomputeTableStatus(restaurantId, order.table_id);
    return { success: true };
}

/**
 * 9. Mark Order Served (Waiter Floor Action) -> Table becomes EATING & resolves replacement incident
 */
export async function markOrderServed(
    restaurantId: string,
    orderId: string,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER']);
    if (!auth.success) return { success: false, error: auth.error };

    await supabaseAdmin
        .from('order_items')
        .update({ prep_status: 'SERVED' })
        .eq('order_id', orderId)
        .eq('restaurant_id', restaurantId)
        .eq('is_voided', false)
        .in('prep_status', ['QUEUED', 'PREPARING', 'READY']);

    const { data: order, error } = await supabaseAdmin
        .from('orders')
        .update({
            status: 'SERVED',
            served_at: new Date().toISOString(),
        })
        .eq('id', orderId)
        .eq('restaurant_id', restaurantId)
        .select('table_id')
        .single();

    if (error) {
        return { success: false, error: error.message };
    }

    // If this was a replacement/remake order, mark the linked incident RESOLVED
    try {
        await supabaseAdmin
            .from('dish_incidents')
            .update({
                status: 'RESOLVED',
                resolved_at: new Date().toISOString(),
            })
            .eq('restaurant_id', restaurantId)
            .eq('replacement_order_id', orderId);
    } catch {
        // Ignore if dish_incidents not yet migrated
    }

    if (order?.table_id) {
        await recomputeTableStatus(restaurantId, order.table_id);
    }

    return { success: true };
}

/**
 * 10. Confirm Cash / Counter Bill Settlement (Waiter Action -> BILL_PAID)
 */
export async function confirmCashPayment(
    restaurantId: string,
    tableId: string,
    sessionId: string,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER']);
    if (!auth.success) return { success: false, error: auth.error };

    // Mark any PENDING payments for this session as PAID
    const { data: pendingPays } = await supabaseAdmin
        .from('payments')
        .select('id')
        .eq('restaurant_id', restaurantId)
        .eq('session_id', sessionId)
        .eq('status', 'PENDING');

    if (pendingPays && pendingPays.length > 0) {
        await supabaseAdmin
            .from('payments')
            .update({ status: 'PAID' })
            .eq('restaurant_id', restaurantId)
            .eq('session_id', sessionId)
            .eq('status', 'PENDING');
    } else {
        // Calculate remaining due from non-cancelled orders and record cash payment
        const [restRes, ordersRes, paidRes] = await Promise.all([
            supabaseAdmin.from('restaurants').select('tax_percentage').eq('id', restaurantId).maybeSingle(),
            supabaseAdmin
                .from('orders')
                .select('subtotal')
                .eq('restaurant_id', restaurantId)
                .eq('session_id', sessionId)
                .neq('status', 'CANCELLED'),
            supabaseAdmin
                .from('payments')
                .select('subtotal, tax_amount')
                .eq('restaurant_id', restaurantId)
                .eq('session_id', sessionId)
                .eq('status', 'PAID'),
        ]);

        const taxPct = Number(restRes.data?.tax_percentage ?? 5.0);
        const subtotal = (ordersRes.data || []).reduce((s, o) => s + Number(o.subtotal || 0), 0);
        const tax = Math.round((subtotal * taxPct) / 100);
        const paidSubtotal = (paidRes.data || []).reduce((s, p) => s + Number(p.subtotal || 0), 0);
        const paidTax = (paidRes.data || []).reduce((s, p) => s + Number(p.tax_amount || 0), 0);
        const remSub = Math.max(0, subtotal - paidSubtotal);
        const remTax = Math.max(0, tax - paidTax);

        if (remSub + remTax > 0) {
            await supabaseAdmin.from('payments').insert({
                restaurant_id: restaurantId,
                session_id: sessionId,
                paid_by_name: `Settled by ${auth.data?.name || 'Staff'}`,
                subtotal: remSub,
                tax_amount: remTax,
                tip_amount: 0,
                total_amount: remSub + remTax,
                method: 'CASH',
                status: 'PAID',
            });
        }
    }

    // Resolve open BILL requests
    await supabaseAdmin
        .from('service_requests')
        .update({ status: 'RESOLVED', resolved_at: new Date().toISOString() })
        .eq('restaurant_id', restaurantId)
        .eq('session_id', sessionId)
        .eq('type', 'BILL')
        .eq('status', 'OPEN');

    await recomputeTableStatus(restaurantId, tableId);
    return { success: true };
}

/**
 * 11. Resolve Service Request (Water, Napkins, Waiter, Bill, Dish Issue)
 */
export async function resolveServiceRequest(
    restaurantId: string,
    requestId: string,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER']);
    if (!auth.success) return { success: false, error: auth.error };

    const { data: req, error } = await supabaseAdmin
        .from('service_requests')
        .update({
            status: 'RESOLVED',
            resolved_at: new Date().toISOString(),
        })
        .eq('id', requestId)
        .eq('restaurant_id', restaurantId)
        .select('table_id')
        .single();

    if (error || !req) {
        return { success: false, error: error?.message || 'Request not found.' };
    }

    await recomputeTableStatus(restaurantId, req.table_id);
    return { success: true };
}

/**
 * 12. Reset / Free Table Session
 * Closes table session, clears cart, resolves open service requests, and sets tables.status to FREE.
 */
export async function resetTableSession(
    restaurantId: string,
    tableId: string,
    sessionId?: string | null,
    slug?: string
): Promise<ActionResult> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER']);
    if (!auth.success) return { success: false, error: auth.error };

    if (sessionId) {
        await supabaseAdmin
            .from('table_sessions')
            .update({
                is_active: false,
                closed_at: new Date().toISOString(),
            })
            .eq('id', sessionId)
            .eq('restaurant_id', restaurantId);

        await supabaseAdmin
            .from('cart_items')
            .delete()
            .eq('session_id', sessionId)
            .eq('restaurant_id', restaurantId);
    }

    await supabaseAdmin
        .from('service_requests')
        .update({ status: 'RESOLVED', resolved_at: new Date().toISOString() })
        .eq('table_id', tableId)
        .eq('restaurant_id', restaurantId)
        .eq('status', 'OPEN');

    const { error } = await supabaseAdmin
        .from('tables')
        .update({
            status: 'FREE',
            active_session_id: null,
        })
        .eq('id', tableId)
        .eq('restaurant_id', restaurantId);

    if (error) {
        return { success: false, error: error.message };
    }

    await revalidateTenantSurfaces(restaurantId);
    return { success: true };
}

/**
 * 13. End-to-End Dish Replacement / Remake & Incident Audit Action
 * - Marks faulty original item (or split quantity) as REPLACED/VOIDED so it is excluded from billing.
 * - Recomputes original order subtotal immediately.
 * - If REMAKE or REPLACE_OTHER, dispatches a high-priority REPLACEMENT/REMAKE order to KDS.
 * - Logs permanent audit record in dish_incidents.
 * - Resolves linked service request (if triggered from a guest DISH_ISSUE alert) & recomputes table status.
 */
export interface CreateDishIncidentInput {
    restaurantId: string;
    slug?: string;
    tableId: string;
    orderId: string;
    orderItemId: string;
    resolution: IncidentResolution;
    reason: string;
    notes?: string;
    quantityAffected: number;
    replacementMenuItemId?: string | null;
    serviceRequestId?: string | null;
    reportedBy?: 'GUEST' | 'STAFF';
}

export async function createDishIncidentAndReplacement(
    input: CreateDishIncidentInput
): Promise<ActionResult<{ incidentId: string; replacementOrderId?: string }>> {
    const auth = await requireStaffAuth(input.restaurantId, input.slug, ['WAITER', 'KITCHEN']);
    if (!auth.success || !auth.data) return { success: false, error: auth.error };

    // 1. Load table, original order, and original order_item scoped by restaurant_id
    const [tableRes, orderRes, itemRes] = await Promise.all([
        supabaseAdmin
            .from('tables')
            .select('id, table_code')
            .eq('id', input.tableId)
            .eq('restaurant_id', input.restaurantId)
            .single(),
        supabaseAdmin
            .from('orders')
            .select('id, table_id, session_id, placed_by_name, status')
            .eq('id', input.orderId)
            .eq('restaurant_id', input.restaurantId)
            .single(),
        supabaseAdmin
            .from('order_items')
            .select('*')
            .eq('id', input.orderItemId)
            .eq('order_id', input.orderId)
            .eq('restaurant_id', input.restaurantId)
            .single(),
    ]);

    if (!tableRes.data || !orderRes.data || !itemRes.data) {
        return { success: false, error: 'Order item or table not found.' };
    }

    const origItem = itemRes.data;
    if (origItem.is_voided || origItem.prep_status === 'VOIDED' || origItem.prep_status === 'REPLACED') {
        return { success: false, error: 'This dish item has already been voided or replaced.' };
    }

    const qtyAffected = Math.min(Math.max(1, Number(input.quantityAffected) || 1), origItem.quantity);
    const nowIso = new Date().toISOString();
    const targetPrepStatus = input.resolution === 'VOID_ONLY' ? 'VOIDED' : 'REPLACED';
    let voidedItemId = origItem.id as string;

    // 2. Void full row or split partial quantity cleanly
    if (qtyAffected === origItem.quantity) {
        const { error: voidErr } = await supabaseAdmin
            .from('order_items')
            .update({
                prep_status: targetPrepStatus,
                is_voided: true,
                void_reason: input.reason,
                voided_at: nowIso,
            })
            .eq('id', origItem.id)
            .eq('restaurant_id', input.restaurantId);

        if (voidErr) return { success: false, error: voidErr.message };
    } else {
        // Partial replacement: keep remaining healthy quantity active and split out faulty quantity
        const remainingQty = origItem.quantity - qtyAffected;
        const { error: decErr } = await supabaseAdmin
            .from('order_items')
            .update({ quantity: remainingQty })
            .eq('id', origItem.id)
            .eq('restaurant_id', input.restaurantId);

        if (decErr) return { success: false, error: decErr.message };

        const { data: splitRow, error: splitErr } = await supabaseAdmin
            .from('order_items')
            .insert({
                restaurant_id: input.restaurantId,
                order_id: input.orderId,
                menu_item_id: origItem.menu_item_id,
                station_id: origItem.station_id,
                item_name: origItem.item_name,
                variant_name: origItem.variant_name,
                quantity: qtyAffected,
                unit_price: origItem.unit_price,
                ordered_by_name: origItem.ordered_by_name,
                notes: origItem.notes,
                prep_status: targetPrepStatus,
                is_voided: true,
                void_reason: input.reason,
                voided_at: nowIso,
            })
            .select('id')
            .single();

        if (splitErr || !splitRow) {
            return { success: false, error: splitErr?.message || 'Failed to split faulty dish quantity.' };
        }
        voidedItemId = splitRow.id;
    }

    // 3. Recompute original order subtotal from remaining non-voided items
    const { data: remainingItems } = await supabaseAdmin
        .from('order_items')
        .select('unit_price, quantity, is_voided, prep_status')
        .eq('order_id', input.orderId)
        .eq('restaurant_id', input.restaurantId);

    const newOriginalSubtotal = (remainingItems || [])
        .filter((i) => !i.is_voided && i.prep_status !== 'VOIDED' && i.prep_status !== 'REPLACED')
        .reduce((sum, i) => sum + Number(i.unit_price) * i.quantity, 0);

    await supabaseAdmin
        .from('orders')
        .update({ subtotal: newOriginalSubtotal })
        .eq('id', input.orderId)
        .eq('restaurant_id', input.restaurantId);

    // 4. Create high-priority REPLACEMENT / REMAKE KDS order when resolution != VOID_ONLY
    let replacementOrderId: string | null = null;
    let replacementDishName: string | null = null;

    if (input.resolution === 'REMAKE' || input.resolution === 'REPLACE_OTHER') {
        let targetMenuItemId = origItem.menu_item_id as string | null;
        let targetStationId = origItem.station_id as string | null;
        let targetName = origItem.item_name as string;
        let targetVariant = origItem.variant_name as string | null;
        let targetPrice = Number(origItem.unit_price);

        if (input.resolution === 'REPLACE_OTHER' && input.replacementMenuItemId) {
            const { data: menuDish } = await supabaseAdmin
                .from('menu_items')
                .select('id, name, station_id, base_price')
                .eq('id', input.replacementMenuItemId)
                .eq('restaurant_id', input.restaurantId)
                .single();

            if (!menuDish) {
                return { success: false, error: 'Selected replacement menu item was not found.' };
            }
            targetMenuItemId = menuDish.id;
            targetStationId = menuDish.station_id;
            targetName = menuDish.name;
            targetVariant = null;
            targetPrice = Number(menuDish.base_price);
        }

        replacementDishName = targetName;
        const replacementSubtotal = targetPrice * qtyAffected;

        const { data: replOrder, error: replOrdErr } = await supabaseAdmin
            .from('orders')
            .insert({
                restaurant_id: input.restaurantId,
                table_id: orderRes.data.table_id,
                session_id: orderRes.data.session_id,
                placed_by_name: orderRes.data.placed_by_name,
                status: 'IN_KITCHEN',
                subtotal: replacementSubtotal,
                is_replacement: true,
                parent_order_id: input.orderId,
                replacement_reason: `${input.reason}${input.notes?.trim() ? ` — ${input.notes.trim()}` : ''}`,
                approved_at: nowIso,
            })
            .select('id')
            .single();

        if (replOrdErr || !replOrder) {
            return { success: false, error: replOrdErr?.message || 'Failed to dispatch replacement ticket to KDS.' };
        }

        replacementOrderId = replOrder.id;

        const itemNote = `[REPLACEMENT: ${input.reason}]${input.notes?.trim() ? ` ${input.notes.trim()}` : ''}`;

        const { error: replItemErr } = await supabaseAdmin.from('order_items').insert({
            restaurant_id: input.restaurantId,
            order_id: replacementOrderId,
            menu_item_id: targetMenuItemId,
            station_id: targetStationId,
            item_name: targetName,
            variant_name: targetVariant,
            quantity: qtyAffected,
            unit_price: targetPrice,
            ordered_by_name: origItem.ordered_by_name,
            notes: itemNote,
            prep_status: 'QUEUED',
        });

        if (replItemErr) {
            return { success: false, error: replItemErr.message };
        }

        await supabaseAdmin
            .from('order_items')
            .update({ replaced_by_order_id: replacementOrderId })
            .eq('id', voidedItemId)
            .eq('restaurant_id', input.restaurantId);
    }

    // 5. Log permanent audit record in dish_incidents
    const wastageCost = Number(origItem.unit_price) * qtyAffected;
    const { data: incident, error: incErr } = await supabaseAdmin
        .from('dish_incidents')
        .insert({
            restaurant_id: input.restaurantId,
            table_id: orderRes.data.table_id,
            table_code: tableRes.data.table_code,
            session_id: orderRes.data.session_id,
            order_id: input.orderId,
            order_item_id: voidedItemId,
            replacement_order_id: replacementOrderId,
            service_request_id: input.serviceRequestId || null,
            original_dish: origItem.item_name,
            replacement_dish: replacementDishName,
            quantity_affected: qtyAffected,
            wastage_cost: wastageCost,
            reason: input.reason,
            notes: input.notes?.trim() || null,
            resolution: input.resolution,
            reported_by: input.reportedBy || 'STAFF',
            reported_by_staff: auth.data.name,
            status: input.resolution === 'VOID_ONLY' ? 'RESOLVED' : 'IN_PROGRESS',
            resolved_at: input.resolution === 'VOID_ONLY' ? nowIso : null,
        })
        .select('id')
        .single();

    if (incErr) {
        return { success: false, error: `Incident log error: ${incErr.message}` };
    }

    // 6. Resolve linked service request if triggered from guest alert
    if (input.serviceRequestId) {
        await supabaseAdmin
            .from('service_requests')
            .update({ status: 'RESOLVED', resolved_at: nowIso })
            .eq('id', input.serviceRequestId)
            .eq('restaurant_id', input.restaurantId);
    }

    await recomputeTableStatus(input.restaurantId, orderRes.data.table_id);
    revalidatePath(`/admin/${auth.data.restaurantSlug}`);
    revalidatePath('/super-admin');

    return {
        success: true,
        data: {
            incidentId: incident.id,
            replacementOrderId: replacementOrderId || undefined,
        },
    };
}

/**
 * 14. Shift / Transfer Table Session (T1 -> T5)
 * Moves active session, guests, orders, service requests, and incidents to a FREE target table.
 */
export async function transferTableSession(
    restaurantId: string,
    fromTableId: string,
    toTableId: string,
    slug?: string
): Promise<ActionResult<{ targetTableCode: string }>> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER']);
    if (!auth.success) return { success: false, error: auth.error };

    if (fromTableId === toTableId) {
        return { success: false, error: 'Source and destination tables must be different.' };
    }

    try {
        const { data: rpcRes, error: rpcErr } = await supabaseAdmin.rpc('transfer_table_session', {
            p_restaurant_id: restaurantId,
            p_from_table_id: fromTableId,
            p_to_table_id: toTableId,
        });
        if (!rpcErr && rpcRes && typeof rpcRes === 'object') {
            const parsed = rpcRes as { success?: boolean; error?: string; target_table_code?: string };
            if (parsed.success === false) {
                return { success: false, error: parsed.error || 'Table transfer failed.' };
            }
            if (parsed.success === true) {
                return {
                    success: true,
                    data: { targetTableCode: parsed.target_table_code || '' },
                };
            }
        }
    } catch {
        // Fallback if RPC not yet deployed
    }

    const [fromRes, toRes] = await Promise.all([
        supabaseAdmin
            .from('tables')
            .select('id, table_code, active_session_id, status')
            .eq('id', fromTableId)
            .eq('restaurant_id', restaurantId)
            .single(),
        supabaseAdmin
            .from('tables')
            .select('id, table_code, active_session_id, status')
            .eq('id', toTableId)
            .eq('restaurant_id', restaurantId)
            .single(),
    ]);

    if (!fromRes.data || !toRes.data) {
        return { success: false, error: 'Table not found.' };
    }
    if (!fromRes.data.active_session_id) {
        return { success: false, error: 'Source table has no active session.' };
    }
    if (toRes.data.status !== 'FREE' || toRes.data.active_session_id) {
        return { success: false, error: 'Destination table is not FREE.' };
    }

    const sessionId = fromRes.data.active_session_id;

    // Conditionally claim destination table first to prevent concurrent transfer races
    const { data: claimed, error: claimErr } = await supabaseAdmin
        .from('tables')
        .update({ active_session_id: sessionId })
        .eq('id', toTableId)
        .eq('restaurant_id', restaurantId)
        .eq('status', 'FREE')
        .is('active_session_id', null)
        .select('id');

    if (claimErr || !claimed || claimed.length === 0) {
        return { success: false, error: 'Destination table is no longer FREE.' };
    }

    await Promise.all([
        supabaseAdmin
            .from('table_sessions')
            .update({ table_id: toTableId })
            .eq('id', sessionId)
            .eq('restaurant_id', restaurantId),
        supabaseAdmin
            .from('orders')
            .update({ table_id: toTableId })
            .eq('session_id', sessionId)
            .eq('restaurant_id', restaurantId),
        supabaseAdmin
            .from('service_requests')
            .update({ table_id: toTableId })
            .eq('session_id', sessionId)
            .eq('restaurant_id', restaurantId),
        supabaseAdmin
            .from('dish_incidents')
            .update({ table_id: toTableId, table_code: toRes.data.table_code })
            .eq('session_id', sessionId)
            .eq('restaurant_id', restaurantId),
    ]);

    await supabaseAdmin
        .from('tables')
        .update({ active_session_id: null })
        .eq('id', fromTableId)
        .eq('restaurant_id', restaurantId);
    await updateTableStatusSafe(restaurantId, fromTableId, 'FREE');
    await recomputeTableStatus(restaurantId, toTableId);

    return { success: true, data: { targetTableCode: toRes.data.table_code } };
}

/**
 * 15. Authenticated Fetch for Floor/KDS Dish Incidents
 */
export async function getFloorIncidents(
    restaurantId: string,
    slug?: string
): Promise<ActionResult<DishIncident[]>> {
    const auth = await requireStaffAuth(restaurantId, slug, ['WAITER', 'KITCHEN']);
    if (!auth.success) return { success: false, error: auth.error };

    const { data, error } = await supabaseAdmin
        .from('dish_incidents')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .order('created_at', { ascending: false })
        .limit(50);

    if (error) {
        return { success: false, error: error.message };
    }
    return { success: true, data: (data as DishIncident[]) || [] };
}

/**
 * 16. Floor Staff / Waiter Override: Disable Host Mode on a table session
 * Used when the Host's phone dies or browser storage is cleared.
 */
export async function staffDisableHostMode(input: {
    sessionId: string;
    restaurantId?: string;
    slug?: string;
}): Promise<ActionResult> {
    const { data: sess, error: fetchErr } = await supabaseAdmin
        .from('table_sessions')
        .select('id, restaurant_id')
        .eq('id', input.sessionId)
        .maybeSingle();

    if (fetchErr || !sess) {
        return { success: false, error: 'Table session not found.' };
    }

    const targetRestaurantId = input.restaurantId || (sess.restaurant_id as string);
    if (targetRestaurantId !== sess.restaurant_id) {
        return { success: false, error: 'Unauthorized: Cross-tenant session mismatch.' };
    }

    const auth = await requireStaffAuth(targetRestaurantId, input.slug, ['WAITER', 'OWNER']);
    if (!auth.success) return { success: false, error: auth.error };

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
        .eq('restaurant_id', targetRestaurantId)
        .select('id, restaurant_id, table_id, guests, is_active, started_at, closed_at, host_mode_active, host_device_id, hide_prices_for_host, host_mode_type')
        .single();

    if (updateErr) {
        return { success: false, error: updateErr.message };
    }

    try {
        const ch = supabaseAdmin.channel(`room:session:${input.sessionId}`);
        await ch.send({
            type: 'broadcast',
            event: 'HOST_MODE_UPDATED',
            payload: { session: { ...updated, has_host_pin: false } },
        });
        await supabaseAdmin.removeChannel(ch);
    } catch {
        // postgres_changes on table_sessions also delivers the update
    }

    await revalidateTenantSurfaces(targetRestaurantId);
    return { success: true };
}
