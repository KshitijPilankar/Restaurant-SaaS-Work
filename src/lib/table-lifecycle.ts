import { revalidatePath } from 'next/cache';
import { supabaseAdmin } from '@/lib/supabase/server';
import { TableStatus } from '@/types/database';

/**
 * Invalidates every surface that renders live tenant state (guest table page, floor map, KDS,
 * owner admin) so server-rendered props are fresh after any mutation. Resolves the slug from the
 * restaurant id, so callers only need the tenant id they already scope their queries by.
 * Safe to call from any server action; never throws.
 */
export async function revalidateTenantSurfaces(restaurantId: string, slugHint?: string | null): Promise<void> {
    try {
        let slug = slugHint || null;
        if (!slug) {
            const { data } = await supabaseAdmin
                .from('restaurants')
                .select('slug')
                .eq('id', restaurantId)
                .maybeSingle();
            slug = (data?.slug as string | undefined) || null;
        }
        if (!slug) return;
        revalidatePath(`/r/${slug}`, 'layout');
        revalidatePath(`/staff/${slug}/floor`);
        revalidatePath(`/staff/${slug}/kds`);
        revalidatePath(`/admin/${slug}`);
    } catch {
        // Revalidation is best-effort; clients also refresh via Realtime and router.refresh().
    }
}

const LEGACY_STATUS_FALLBACK: Record<TableStatus, TableStatus> = {
    FREE: 'FREE',
    OCCUPIED: 'ORDERING',
    ORDERING: 'ORDERING',
    NEW_ORDER: 'PENDING_APPROVAL',
    PENDING_APPROVAL: 'PENDING_APPROVAL',
    COOKING: 'EATING',
    FOOD_READY: 'EATING',
    EATING: 'EATING',
    HELP: 'HELP',
    BILL: 'BILL',
    BILL_PAID: 'BILL',
};

/**
 * Updates a table's status while gracefully falling back to legacy ENUM values
 * if the 20261205_dineos_ops_upgrades.sql migration has not been applied yet.
 */
export async function updateTableStatusSafe(
    restaurantId: string,
    tableId: string,
    targetStatus: TableStatus
): Promise<TableStatus> {
    const { error } = await supabaseAdmin
        .from('tables')
        .update({ status: targetStatus })
        .eq('id', tableId)
        .eq('restaurant_id', restaurantId);

    if (!error) {
        return targetStatus;
    }

    // 22P02 = invalid input value for enum (legacy Postgres enum still active)
    if (error.code === '22P02' || error.message?.includes('invalid input value for enum')) {
        const fallback = LEGACY_STATUS_FALLBACK[targetStatus] || 'ORDERING';
        await supabaseAdmin
            .from('tables')
            .update({ status: fallback })
            .eq('id', tableId)
            .eq('restaurant_id', restaurantId);
        return fallback;
    }

    return targetStatus;
}

/**
 * Authoritative Table Status State Machine.
 * Delegates to the Postgres `recompute_table_status` RPC when deployed,
 * with a deterministic TypeScript fallback using the exact same precedence rules:
 *   FREE -> HELP -> FOOD_READY -> NEW_ORDER -> COOKING -> BILL -> BILL_PAID -> EATING -> OCCUPIED
 */
export async function recomputeTableStatus(
    restaurantId: string,
    tableId: string
): Promise<TableStatus> {
    const status = await recomputeTableStatusCore(restaurantId, tableId);
    // Every order / payment / approval / KDS transition ends here, so refresh all live surfaces.
    await revalidateTenantSurfaces(restaurantId);
    return status;
}

async function recomputeTableStatusCore(
    restaurantId: string,
    tableId: string
): Promise<TableStatus> {
    try {
        const { data, error } = await supabaseAdmin.rpc('recompute_table_status', {
            p_table_id: tableId,
        });
        if (!error && typeof data === 'string') {
            return data as TableStatus;
        }
    } catch {
        // Fall through to TypeScript state machine if RPC is not yet deployed
    }

    const { data: table } = await supabaseAdmin
        .from('tables')
        .select('id, active_session_id, status')
        .eq('id', tableId)
        .eq('restaurant_id', restaurantId)
        .maybeSingle();

    if (!table) return 'FREE';
    if (!table.active_session_id) {
        return await updateTableStatusSafe(restaurantId, tableId, 'FREE');
    }

    const sessionId = table.active_session_id as string;

    const [restRes, reqsRes, ordersRes, paymentsRes] = await Promise.all([
        supabaseAdmin
            .from('restaurants')
            .select('tax_percentage')
            .eq('id', restaurantId)
            .maybeSingle(),
        supabaseAdmin
            .from('service_requests')
            .select('type')
            .eq('restaurant_id', restaurantId)
            .eq('session_id', sessionId)
            .eq('status', 'OPEN'),
        supabaseAdmin
            .from('orders')
            .select('status, subtotal')
            .eq('restaurant_id', restaurantId)
            .eq('session_id', sessionId),
        supabaseAdmin
            .from('payments')
            .select('subtotal, tax_amount, status')
            .eq('restaurant_id', restaurantId)
            .eq('session_id', sessionId)
            .eq('status', 'PAID'),
    ]);

    const openReqs = reqsRes.data || [];
    const sessionOrders = ordersRes.data || [];
    const paidPayments = paymentsRes.data || [];
    const taxPct = Number(restRes.data?.tax_percentage ?? 5.0);

    const hasHelp = openReqs.some((r) => r.type !== 'BILL');
    const hasBillReq = openReqs.some((r) => r.type === 'BILL');

    const hasReady = sessionOrders.some((o) => o.status === 'READY');
    const hasNewOrder = sessionOrders.some((o) => o.status === 'PENDING_APPROVAL');
    const hasCooking = sessionOrders.some((o) => o.status === 'IN_KITCHEN' || o.status === 'ON_HOLD');
    const hasServed = sessionOrders.some((o) => o.status === 'SERVED');

    const billableSubtotal = sessionOrders
        .filter((o) => o.status !== 'CANCELLED')
        .reduce((sum, o) => sum + Number(o.subtotal || 0), 0);
    const billableTotal = Math.round(billableSubtotal * (1 + taxPct / 100));
    const paidTotal = paidPayments.reduce(
        (sum, p) => sum + Number(p.subtotal || 0) + Number(p.tax_amount || 0),
        0
    );
    const hasPaid = paidPayments.length > 0;

    let nextStatus: TableStatus = 'OCCUPIED';

    if (hasHelp) {
        nextStatus = 'HELP';
    } else if (hasReady) {
        nextStatus = 'FOOD_READY';
    } else if (hasNewOrder) {
        nextStatus = 'NEW_ORDER';
    } else if (hasCooking) {
        nextStatus = 'COOKING';
    } else if (hasBillReq && (!hasPaid || paidTotal + 1 < billableTotal)) {
        nextStatus = 'BILL';
    } else if (hasPaid && (paidTotal + 1 >= billableTotal || billableTotal === 0)) {
        nextStatus = 'BILL_PAID';
    } else if (hasServed) {
        nextStatus = 'EATING';
    }

    return await updateTableStatusSafe(restaurantId, tableId, nextStatus);
}
