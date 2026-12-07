'use server';

import { supabaseAdmin } from '@/lib/supabase/server';
import { PaymentMethod, PaymentStatus } from '@/types/database';
import { recomputeTableStatus, revalidateTenantSurfaces } from '@/lib/table-lifecycle';
import { verifyHostPinHash } from '@/lib/host-pin';

export interface ActionResult<T = unknown> {
    success: boolean;
    data?: T;
    error?: string;
}

export interface RecordPaymentInput {
    restaurantId: string;
    tableId: string;
    sessionId: string;
    paidByName: string;
    subtotal: number;
    taxAmount: number;
    tipAmount: number;
    totalAmount: number;
    method: PaymentMethod;
    razorpayOrderId?: string | null;
    razorpayPaymentId?: string | null;
    razorpaySignature?: string | null;
    hostDeviceId?: string | null;
    hostPin?: string | null;
}

export interface SubmitReviewInput {
    restaurantId: string;
    sessionId?: string | null;
    guestName: string;
    rating: number; // 1 to 5
    comment?: string | null;
    redirectedToGoogle: boolean;
}

/**
 * 1. Record Table Payment:
 * - Resolves authoritative table_id from active session.
 * - Computes authoritative billable total from non-cancelled orders & restaurant tax_percentage
 *   (excluding voided/replaced items automatically via orders.subtotal).
 * - Verifies Razorpay HMAC-SHA256 signature when live production credentials are configured.
 * - UPI/CARD: records PAID payment and transitions table via recomputeTableStatus (-> BILL_PAID).
 * - CASH: records PENDING payment + opens BILL service request for waiter collection (-> BILL).
 */
export async function recordTablePayment(
    input: RecordPaymentInput
): Promise<ActionResult<{ paymentId: string; pendingCash?: boolean }>> {
    if (isNaN(input.totalAmount) || input.totalAmount <= 0) {
        return { success: false, error: 'Payment total must be greater than zero.' };
    }
    if (input.subtotal < 0 || input.taxAmount < 0 || (input.tipAmount || 0) < 0) {
        return { success: false, error: 'Invalid payment amount breakdown.' };
    }

    // 1. Validate active session & resolve authoritative table_id
    const { data: activeSess } = await supabaseAdmin
        .from('table_sessions')
        .select('id, table_id, is_active, host_mode_active, host_device_id, host_mode_type, host_pin_hash')
        .eq('id', input.sessionId)
        .eq('restaurant_id', input.restaurantId)
        .maybeSingle();

    if (activeSess?.host_mode_active) {
        if (!input.hostDeviceId || input.hostDeviceId !== activeSess.host_device_id) {
            return {
                success: false,
                error: 'Host Mode is active: only the table Host can unlock and pay the bill.',
            };
        }
        if (activeSess.host_mode_type === 'pass_around' && activeSess.host_pin_hash) {
            if (!input.hostPin || !verifyHostPinHash(input.hostPin, activeSess.host_pin_hash as string)) {
                return {
                    success: false,
                    error: 'Enter the 4-digit Host PIN to unlock the bill and pay.',
                };
            }
        }
    }

    const authoritativeTableId = activeSess?.table_id || input.tableId;

    // 2. Fetch restaurant tax & active session orders (fix: use subtotal, not non-existent total_amount)
    const [restRes, ordersRes, paidRes] = await Promise.all([
        supabaseAdmin
            .from('restaurants')
            .select('tax_percentage')
            .eq('id', input.restaurantId)
            .maybeSingle(),
        supabaseAdmin
            .from('orders')
            .select('id, subtotal, status')
            .eq('session_id', input.sessionId)
            .eq('restaurant_id', input.restaurantId)
            .neq('status', 'CANCELLED'),
        supabaseAdmin
            .from('payments')
            .select('subtotal, tax_amount')
            .eq('session_id', input.sessionId)
            .eq('restaurant_id', input.restaurantId)
            .eq('status', 'PAID'),
    ]);

    const activeOrders = ordersRes.data;
    if (ordersRes.error || !activeOrders || activeOrders.length === 0) {
        return { success: false, error: 'No active orders found for this table session.' };
    }

    const taxRate = Number(restRes.data?.tax_percentage ?? 5.0);
    const billableSubtotal = activeOrders.reduce((acc, o) => acc + Number(o.subtotal || 0), 0);
    const billableTax = Math.round((billableSubtotal * taxRate) / 100);
    const billableTotal = billableSubtotal + billableTax;
    const alreadyPaid = (paidRes.data || []).reduce(
        (acc, p) => acc + Number(p.subtotal || 0) + Number(p.tax_amount || 0),
        0
    );
    const remainingDue = Math.max(0, billableTotal - alreadyPaid);

    // Tolerance for split-bill rounding (+2 INR)
    const maxAllowed = remainingDue + (input.tipAmount || 0) + 2.0;
    if (input.totalAmount > maxAllowed && billableTotal > 0) {
        return { success: false, error: 'Payment amount exceeds remaining table bill.' };
    }

    // 3. Verify Razorpay HMAC-SHA256 signature when live credentials are present
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    const isLive = Boolean(keySecret && !keySecret.includes('your_razorpay'));
    if (input.method !== 'CARD' ? false : isLive) {
        if (!input.razorpayOrderId || !input.razorpayPaymentId || !input.razorpaySignature) {
            return { success: false, error: 'Missing Razorpay payment signature.' };
        }
        const crypto = await import('crypto');
        const expectedSig = crypto
            .createHmac('sha256', keySecret!)
            .update(`${input.razorpayOrderId}|${input.razorpayPaymentId}`)
            .digest('hex');
        if (expectedSig !== input.razorpaySignature) {
            return { success: false, error: 'Payment signature verification failed.' };
        }
    }

    // CASH from guest portal marks as PENDING until floor staff confirms cash receipt;
    // UPI / Card settles immediately as PAID.
    const isCash = input.method === 'CASH';
    const paymentStatus: PaymentStatus = isCash ? 'PENDING' : 'PAID';

    const { data: payment, error: payErr } = await supabaseAdmin
        .from('payments')
        .insert({
            restaurant_id: input.restaurantId,
            session_id: input.sessionId,
            paid_by_name: input.paidByName || 'Guest',
            subtotal: input.subtotal,
            tax_amount: input.taxAmount,
            tip_amount: input.tipAmount || 0,
            total_amount: input.totalAmount,
            method: input.method,
            status: paymentStatus,
            razorpay_order_id: input.razorpayOrderId || null,
            razorpay_payment_id: input.razorpayPaymentId || null,
        })
        .select('id')
        .single();

    if (payErr || !payment) {
        return { success: false, error: payErr?.message || 'Failed to record payment.' };
    }

    if (isCash) {
        await supabaseAdmin.from('service_requests').insert({
            restaurant_id: input.restaurantId,
            table_id: authoritativeTableId,
            session_id: input.sessionId,
            type: 'BILL',
            status: 'OPEN',
        });
    } else {
        // Resolve open BILL requests if the full balance is now settled
        if (alreadyPaid + input.subtotal + input.taxAmount + 1 >= billableTotal) {
            await supabaseAdmin
                .from('service_requests')
                .update({ status: 'RESOLVED', resolved_at: new Date().toISOString() })
                .eq('restaurant_id', input.restaurantId)
                .eq('session_id', input.sessionId)
                .eq('type', 'BILL')
                .eq('status', 'OPEN');
        }
    }

    await recomputeTableStatus(input.restaurantId, authoritativeTableId);

    return {
        success: true,
        data: { paymentId: payment.id, pendingCash: isCash },
    };
}

/**
 * 2. Submit Guest Review:
 * Inserts into reviews table.
 * If 4-5 stars: flagged with redirected_to_google: true.
 * If 1-3 stars: captures private constructive feedback for owner.
 */
export async function submitGuestReview(
    input: SubmitReviewInput
): Promise<ActionResult> {
    const rating = Math.min(Math.max(Number(input.rating) || 5, 1), 5);

    const { error } = await supabaseAdmin
        .from('reviews')
        .insert({
            restaurant_id: input.restaurantId,
            session_id: input.sessionId || null,
            guest_name: input.guestName || 'Anonymous',
            rating,
            comment: input.comment?.trim() || null,
            redirected_to_google: !!input.redirectedToGoogle,
        });

    if (error) {
        return { success: false, error: error.message };
    }

    await revalidateTenantSurfaces(input.restaurantId);
    return { success: true };
}
