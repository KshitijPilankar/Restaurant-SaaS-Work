'use client';

import { useCallback, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { CartItem } from '@/types/database';
import { addToSharedCart, updateCartItemQuantity } from '@/app/r/[slug]/actions';

const TEMP_PREFIX = 'tmp-';

type CartKeyFields = Pick<CartItem, 'menu_item_id' | 'variant_name' | 'added_by_guest_id'>;

/** Rows are merged per dish + portion + diner, mirroring how addToSharedCart de-duplicates on the server. */
export const cartKey = (c: CartKeyFields): string =>
    `${c.menu_item_id}|${c.variant_name ?? ''}|${c.added_by_guest_id}`;

const isTempId = (id: string): boolean => id.startsWith(TEMP_PREFIX);

const NETWORK_ERROR = 'Connection problem. Your last cart change was not saved.';

/** A server action that throws (offline, timeout) is a failed save, same as one that returns an error. */
async function settle<T extends { success: boolean; error?: string }>(run: () => Promise<T>): Promise<T | { success: false; error: string; data?: undefined }> {
    try {
        return await run();
    } catch {
        return { success: false, error: NETWORK_ERROR };
    }
}

/**
 * Folds a server-confirmed cart row into local state without disturbing the quantity the diner sees:
 * a temp (optimistic) row for the same dish takes the real id, a known id is left alone, anything else is appended.
 */
export function reconcileServerCartItem(prev: CartItem[], real: CartItem): CartItem[] {
    if (prev.some((c) => c.id === real.id)) return prev;
    const key = cartKey(real);
    const tempIdx = prev.findIndex((c) => isTempId(c.id) && cartKey(c) === key);
    if (tempIdx >= 0) {
        return prev.map((c, i) => (i === tempIdx ? { ...real, quantity: c.quantity } : c));
    }
    return [...prev, real];
}

export interface OptimisticAddInput {
    menuItemId: string;
    variantName: string | null;
    unitPrice: number;
    quantity: number;
    notes: string | null;
}

interface UseOptimisticCartOptions {
    restaurantId: string;
    sessionId: string;
    guestId: string;
    guestName: string;
    setCartItems: Dispatch<SetStateAction<CartItem[]>>;
    /** Called only when a background save genuinely fails (after the UI has been rolled back). */
    onError: (message: string) => void;
}

export interface OptimisticCart {
    addItem: (input: OptimisticAddInput) => void;
    /** Adds `delta` (+1 / -1) to the row's latest intended quantity; rapid taps accumulate. 0 or less removes the row. */
    changeQuantity: (item: CartItem, delta: number) => void;
    /** Resolves once every queued background save has finished (call before placing the order). */
    flush: () => Promise<void>;
    /** True while any background save is still in flight. */
    isBusy: () => boolean;
}

/**
 * Zero-latency shared cart: every change updates local state in the same tick, then persists to Supabase
 * through one serial queue (so saves land in tap order). Failures roll the local change back and report once.
 * No route revalidation is involved; other diners are kept in step by Realtime.
 */
export function useOptimisticCart({
    restaurantId,
    sessionId,
    guestId,
    guestName,
    setCartItems,
    onError,
}: UseOptimisticCartOptions): OptimisticCart {
    const queueRef = useRef<Promise<void>>(Promise.resolve());
    const pendingRef = useRef(0);
    const idMapRef = useRef<Map<string, string>>(new Map());
    /** Latest intended quantity per row while saves are in flight, so back-to-back taps build on each other. */
    const intendedQtyRef = useRef<Map<string, number>>(new Map());

    const enqueue = useCallback((task: () => Promise<void>) => {
        pendingRef.current += 1;
        queueRef.current = queueRef.current
            .then(task)
            .catch(() => undefined)
            .finally(() => {
                pendingRef.current -= 1;
            });
    }, []);

    const addItem = useCallback(
        (input: OptimisticAddInput) => {
            const quantity = Math.max(1, Math.floor(input.quantity) || 1);
            const probe: CartKeyFields = {
                menu_item_id: input.menuItemId,
                variant_name: input.variantName,
                added_by_guest_id: guestId,
            };
            const key = cartKey(probe);

            setCartItems((prev) => {
                const idx = prev.findIndex((c) => cartKey(c) === key);
                if (idx >= 0) {
                    return prev.map((c, i) =>
                        i === idx ? { ...c, quantity: c.quantity + quantity, notes: input.notes || c.notes } : c
                    );
                }
                const temp: CartItem = {
                    id: `${TEMP_PREFIX}${crypto.randomUUID()}`,
                    restaurant_id: restaurantId,
                    session_id: sessionId,
                    menu_item_id: input.menuItemId,
                    added_by_guest_id: guestId,
                    added_by_name: guestName,
                    variant_name: input.variantName,
                    unit_price: input.unitPrice,
                    quantity,
                    notes: input.notes,
                    created_at: new Date().toISOString(),
                };
                return [...prev, temp];
            });

            enqueue(async () => {
                const res = await settle(() =>
                    addToSharedCart({
                        restaurantId,
                        sessionId,
                        menuItemId: input.menuItemId,
                        addedByGuestId: guestId,
                        addedByName: guestName,
                        variantName: input.variantName,
                        unitPrice: input.unitPrice,
                        quantity,
                        notes: input.notes,
                    })
                );

                const saved = res.success ? res.data?.cartItem : undefined;
                if (saved) {
                    setCartItems((prev) => {
                        const temp = prev.find((c) => isTempId(c.id) && cartKey(c) === key);
                        if (temp) idMapRef.current.set(temp.id, saved.id);
                        return reconcileServerCartItem(prev, saved);
                    });
                    return;
                }

                // Roll back exactly this add (other in-flight adds of the same dish stay).
                setCartItems((prev) =>
                    prev
                        .map((c) => (cartKey(c) === key ? { ...c, quantity: c.quantity - quantity } : c))
                        .filter((c) => c.quantity > 0)
                );
                onError(res.error || 'Could not add that dish to the table cart. Please try again.');
            });
        },
        [restaurantId, sessionId, guestId, guestName, setCartItems, enqueue, onError]
    );

    const changeQuantity = useCallback(
        (item: CartItem, delta: number) => {
            const previousQuantity = intendedQtyRef.current.get(item.id) ?? item.quantity;
            const newQuantity = previousQuantity + delta;
            intendedQtyRef.current.set(item.id, newQuantity);
            const key = cartKey(item);

            setCartItems((prev) =>
                newQuantity <= 0
                    ? prev.filter((c) => c.id !== item.id)
                    : prev.map((c) => (c.id === item.id ? { ...c, quantity: newQuantity } : c))
            );

            enqueue(async () => {
                const realId = idMapRef.current.get(item.id) ?? item.id;
                if (isTempId(realId)) return; // its add failed and was rolled back; nothing to persist
                if (pendingRef.current <= 1) intendedQtyRef.current.delete(item.id);

                const res = await settle(() => updateCartItemQuantity(restaurantId, sessionId, realId, newQuantity));
                if (res.success) return;

                setCartItems((prev) => {
                    const exists = prev.some((c) => c.id === item.id || c.id === realId);
                    if (exists) {
                        return prev.map((c) =>
                            c.id === item.id || c.id === realId ? { ...c, quantity: previousQuantity } : c
                        );
                    }
                    // Re-add the removed row, unless an identical dish row has meanwhile taken its place.
                    return prev.some((c) => cartKey(c) === key)
                        ? prev
                        : [...prev, { ...item, id: realId, quantity: previousQuantity }];
                });
                onError(res.error || 'Could not update the cart. Please try again.');
            });
        },
        [restaurantId, sessionId, setCartItems, enqueue, onError]
    );

    const flush = useCallback(async () => {
        await queueRef.current;
    }, []);

    const isBusy = useCallback(() => pendingRef.current > 0, []);

    return { addItem, changeQuantity, flush, isBusy };
}
