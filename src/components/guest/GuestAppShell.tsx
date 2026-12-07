'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, AlertCircle, Crown } from 'lucide-react';
import {
    Restaurant,
    RestaurantTable,
    MenuCategory,
    MenuItem,
    TableSession,
    CartItem,
    Order,
    OrderItem,
    TableGuest,
} from '@/types/database';
import { createClient } from '@/lib/supabase/client';
import { useLiveRefresh } from '@/lib/use-live-refresh';
import { useOptimisticCart, reconcileServerCartItem } from '@/lib/use-optimistic-cart';
import { GuestHeader } from '@/components/guest/GuestHeader';
import { TableJoinModal } from '@/components/guest/TableJoinModal';
import { MenuExplorer } from '@/components/guest/MenuExplorer';
import { DishDetailDrawer } from '@/components/guest/DishDetailDrawer';
import { SharedCartDrawer } from '@/components/guest/SharedCartDrawer';
import { LiveOrderTracker } from '@/components/guest/LiveOrderTracker';
import { BillCheckoutDrawer } from '@/components/guest/BillCheckoutDrawer';
import { HostPinModal } from '@/components/guest/HostPinModal';

interface OrderWithItems extends Order {
    order_items?: OrderItem[];
}

interface GuestAppShellProps {
    restaurant: Restaurant;
    table: RestaurantTable;
    categories: MenuCategory[];
    menuItems: MenuItem[];
    initialSession: TableSession | null;
    initialCart: CartItem[];
    initialOrders: OrderWithItems[];
}

export function GuestAppShell({
    restaurant,
    table,
    categories,
    menuItems,
    initialSession,
    initialCart,
    initialOrders,
}: GuestAppShellProps) {
    // Session & Diners State
    const router = useRouter();
    const [session, setSession] = useState<TableSession | null>(initialSession);
    const [currentGuestId, setCurrentGuestId] = useState<string | null>(null);
    const [currentGuestName, setCurrentGuestName] = useState<string | null>(null);
    const [isJoinModalOpen, setIsJoinModalOpen] = useState(false);

    // Host Mode (Mehmaan Mode) State
    const [deviceId, setDeviceId] = useState<string>('');
    const [activeDeviceCount, setActiveDeviceCount] = useState<number>(1);
    const [hostPeekPrices, setHostPeekPrices] = useState<boolean>(false);
    const [unlockedHostPin, setUnlockedHostPin] = useState<string | null>(null);
    const [isPinModalOpen, setIsPinModalOpen] = useState<boolean>(false);

    useEffect(() => {
        try {
            let storedId = localStorage.getItem('dineos_device_id');
            if (!storedId) {
                storedId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                    ? crypto.randomUUID()
                    : `dev_${Math.random().toString(36).slice(2)}_${Date.now()}`;
                localStorage.setItem('dineos_device_id', storedId);
            }
            setDeviceId(storedId);
        } catch {
            setDeviceId(`dev_${Date.now()}`);
        }
    }, []);

    const hostModeActive = Boolean(session?.host_mode_active);
    const hostModeType = session?.host_mode_type || null;
    const isHost = Boolean(hostModeActive && session?.host_device_id && deviceId && session.host_device_id === deviceId);
    const arePricesHidden = !hostModeActive
        ? false
        : hostModeType === 'pass_around'
            ? !unlockedHostPin
            : !isHost
                ? true
                : !hostPeekPrices;

    // Live Cart & Orders State
    const [cartItems, setCartItems] = useState<CartItem[]>(initialCart);
    const [orders, setOrders] = useState<OrderWithItems[]>(initialOrders);

    // Live refresh (Realtime / focus / slow poll) re-fetches server props; fresh props replace local state,
    // so order placement, approvals, KDS progress and payment status show up without a manual reload.
    useLiveRefresh({
        restaurantId: restaurant.id,
        tables: ['orders', 'tables', 'table_sessions'],
    });
    const [toast, setToast] = useState<string | null>(null);
    const showToast = useCallback((message: string) => setToast(message), []);
    useEffect(() => {
        if (!toast) return;
        const t = window.setTimeout(() => setToast(null), 4500);
        return () => window.clearTimeout(t);
    }, [toast]);

    const cart = useOptimisticCart({
        restaurantId: restaurant.id,
        sessionId: session?.id || '',
        guestId: currentGuestId || '',
        guestName: currentGuestName || '',
        setCartItems,
        onError: showToast,
    });
    const isCartBusy = cart.isBusy;

    const [prevInit, setPrevInit] = useState({ initialOrders, initialCart, initialSession });
    if (
        prevInit.initialOrders !== initialOrders ||
        prevInit.initialCart !== initialCart ||
        prevInit.initialSession !== initialSession
    ) {
        setPrevInit({ initialOrders, initialCart, initialSession });
        setOrders(initialOrders);
        // A refresh that started before an in-flight cart save would overwrite the optimistic cart with stale
        // rows. Keep local cart state while saves are pending; Realtime keeps it consistent afterwards.
        if (!isCartBusy()) setCartItems(initialCart);
        // Never adopt a null session from a refresh (a refresh that started before the guest joined would
        // wipe the session); closure of a session is handled by the effect below and the Realtime handler.
        if (initialSession) setSession(initialSession);
    }

    // Drawers / Modals
    const [selectedDish, setSelectedDish] = useState<MenuItem | null>(null);
    const [isDishOpen, setIsDishOpen] = useState(false);
    const [isCartOpen, setIsCartOpen] = useState(false);
    const [isTrackerOpen, setIsTrackerOpen] = useState(false);
    const [isBillOpen, setIsBillOpen] = useState(false);

    const storageKey = `dineos_guest_${table.id}`;

    // Read stored guest identity on mount, verifying it matches an active server session
    const initialSessionId = initialSession?.id ?? null;
    useEffect(() => {
        if (!initialSessionId) {
            try {
                localStorage.removeItem(storageKey);
            } catch {
                // Ignore
            }
            setIsJoinModalOpen(true);
            return;
        }
        try {
            const raw = localStorage.getItem(storageKey);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (
                    parsed.guestId &&
                    parsed.guestName &&
                    (!parsed.sessionId || parsed.sessionId === initialSessionId)
                ) {
                    setCurrentGuestId(parsed.guestId);
                    setCurrentGuestName(parsed.guestName);
                    return;
                }
            }
        } catch {
            // Ignore parse errors
        }
        setIsJoinModalOpen(true);
    }, [storageKey, initialSessionId]);

    // Handle joining table session
    const handleJoined = (guestId: string, guestName: string, sessionId: string) => {
        setCurrentGuestId(guestId);
        setCurrentGuestName(guestName);
        setIsJoinModalOpen(false);

        try {
            localStorage.setItem(storageKey, JSON.stringify({ guestId, guestName, sessionId }));
        } catch {
            // Ignore storage quota
        }

        // Optimistically update session guests
        setSession((prev) => {
            if (!prev) {
                return {
                    id: sessionId,
                    restaurant_id: restaurant.id,
                    table_id: table.id,
                    guests: [{ guest_id: guestId, name: guestName }],
                    is_active: true,
                    started_at: new Date().toISOString(),
                    closed_at: null,
                    host_mode_active: false,
                    host_device_id: null,
                    has_host_pin: false,
                    hide_prices_for_host: true,
                    host_mode_type: null,
                };
            }
            const exists = prev.guests.some((g) => g.guest_id === guestId);
            if (exists) return prev;
            return {
                ...prev,
                guests: [...prev.guests, { guest_id: guestId, name: guestName }],
            };
        });
    };

    // Supabase Realtime Subscription
    useEffect(() => {
        const supabase = createClient();
        const activeSessionId = session?.id || table.active_session_id;

        // A Realtime order INSERT carries only the order row; its items are written a moment later.
        // Merge items into the matching order (no duplicates) so the tracker and the bill's
        // "By Person" split show them right away.
        let disposed = false;
        const retryTimers: number[] = [];

        const mergeOrderItems = (orderId: string, items: OrderItem[]) => {
            if (items.length === 0) return;
            setOrders((prev) =>
                prev.map((ord) => {
                    if (ord.id !== orderId) return ord;
                    const known = new Set((ord.order_items || []).map((oi) => oi.id));
                    const fresh = items.filter((oi) => !known.has(oi.id));
                    return fresh.length > 0
                        ? { ...ord, order_items: [...(ord.order_items || []), ...fresh] }
                        : ord;
                })
            );
        };

        // Fetch the order's items; if they are not written yet, retry a few times.
        const hydrateOrderItems = async (orderId: string, attempt = 0) => {
            const { data } = await supabase
                .from('order_items')
                .select('*')
                .eq('restaurant_id', restaurant.id)
                .eq('order_id', orderId);
            if (disposed) return;
            if (data && data.length > 0) {
                mergeOrderItems(orderId, data as OrderItem[]);
            } else if (attempt < 3) {
                retryTimers.push(
                    window.setTimeout(() => void hydrateOrderItems(orderId, attempt + 1), 500 * (attempt + 1))
                );
            }
        };

        const channel = supabase
            .channel(`room:session:${activeSessionId || table.id}`, {
                config: {
                    presence: {
                        key: deviceId || currentGuestId || 'anon',
                    },
                },
            })
            .on('presence', { event: 'sync' }, () => {
                const state = channel.presenceState();
                setActiveDeviceCount(Math.max(1, Object.keys(state).length));
            })
            .on('broadcast', { event: 'HOST_MODE_UPDATED' }, (msg) => {
                const raw = msg.payload as { session?: Partial<TableSession> } & Partial<TableSession> | undefined;
                const updatedSession = raw?.session ?? raw;
                if (!updatedSession) return;
                setSession((prev) => (prev ? { ...prev, ...updatedSession } : prev));
                if (updatedSession.host_mode_active === false) {
                    setUnlockedHostPin(null);
                    setHostPeekPrices(false);
                }
            })
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'cart_items',
                    filter: `restaurant_id=eq.${restaurant.id}`,
                },
                (payload) => {
                    if (payload.eventType === 'INSERT') {
                        const newItem = payload.new as CartItem;
                        if (!activeSessionId || newItem.session_id === activeSessionId) {
                            setCartItems((prev) => reconcileServerCartItem(prev, newItem));
                        }
                    } else if (payload.eventType === 'UPDATE') {
                        // Our own saves echo back through here; while any are in flight the local quantity is
                        // newer than the row, so applying it would make the count jump backwards.
                        if (isCartBusy()) return;
                        const updated = payload.new as CartItem;
                        setCartItems((prev) =>
                            prev.map((c) => (c.id === updated.id ? updated : c))
                        );
                    } else if (payload.eventType === 'DELETE') {
                        const oldId = (payload.old as { id: string }).id;
                        setCartItems((prev) => prev.filter((c) => c.id !== oldId));
                    }
                }
            )
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'orders',
                    filter: `restaurant_id=eq.${restaurant.id}`,
                },
                (payload) => {
                    if (payload.eventType === 'INSERT') {
                        const newOrder = payload.new as Order;
                        if (!activeSessionId || newOrder.session_id === activeSessionId) {
                            setOrders((prev) => [newOrder as OrderWithItems, ...prev]);
                            void hydrateOrderItems(newOrder.id);
                        }
                    } else if (payload.eventType === 'UPDATE') {
                        const updated = payload.new as Order;
                        setOrders((prev) =>
                            prev.map((ord) => (ord.id === updated.id ? { ...ord, ...updated } : ord))
                        );
                    }
                }
            )
            .on(
                'postgres_changes',
                {
                    event: 'INSERT',
                    schema: 'public',
                    table: 'order_items',
                    filter: `restaurant_id=eq.${restaurant.id}`,
                },
                (payload) => {
                    const newItem = payload.new as OrderItem;
                    mergeOrderItems(newItem.order_id, [newItem]);
                }
            )
            .on(
                'postgres_changes',
                {
                    event: 'UPDATE',
                    schema: 'public',
                    table: 'order_items',
                    filter: `restaurant_id=eq.${restaurant.id}`,
                },
                (payload) => {
                    const updatedItem = payload.new as OrderItem;
                    setOrders((prev) =>
                        prev.map((ord) => {
                            if (ord.id !== updatedItem.order_id) return ord;
                            return {
                                ...ord,
                                order_items: (ord.order_items || []).map((oi) =>
                                    oi.id === updatedItem.id ? updatedItem : oi
                                ),
                            };
                        })
                    );
                }
            )
            .on(
                'postgres_changes',
                {
                    event: '*',
                    schema: 'public',
                    table: 'table_sessions',
                    filter: `restaurant_id=eq.${restaurant.id}`,
                },
                async (payload) => {
                    if (payload.eventType === 'UPDATE') {
                        const updated = payload.new as TableSession;
                        if (updated.id === activeSessionId) {
                            setSession(updated);

                            // If table was transferred to another table, redirect guest seamlessly
                            if (updated.is_active && updated.table_id && updated.table_id !== table.id) {
                                const { data: destTable } = await supabase
                                    .from('tables')
                                    .select('table_code')
                                    .eq('id', updated.table_id)
                                    .eq('restaurant_id', restaurant.id)
                                    .maybeSingle();
                                if (destTable?.table_code && !disposed) {
                                    try {
                                        const cur = localStorage.getItem(storageKey);
                                        if (cur) {
                                            localStorage.setItem(`dineos_guest_${updated.table_id}`, cur);
                                            localStorage.removeItem(storageKey);
                                        }
                                    } catch {
                                        // Ignore
                                    }
                                    router.replace(`/r/${restaurant.slug}/t/${destTable.table_code}`);
                                }
                            } else if (!updated.is_active && !disposed) {
                                // Session closed by waiter -> clear local identity
                                try {
                                    localStorage.removeItem(storageKey);
                                } catch {
                                    // Ignore
                                }
                                setCurrentGuestId(null);
                                setCurrentGuestName(null);
                                setOrders([]);
                                setCartItems([]);
                                setUnlockedHostPin(null);
                                setHostPeekPrices(false);
                                setIsJoinModalOpen(true);
                            }
                        }
                    }
                }
            )
            .subscribe(async (status) => {
                if (status === 'SUBSCRIBED' && deviceId) {
                    await channel.track({ deviceId });
                }
            });

        return () => {
            disposed = true;
            retryTimers.forEach((t) => window.clearTimeout(t));
            supabase.removeChannel(channel);
        };
    }, [restaurant.id, restaurant.slug, router, session?.id, storageKey, table.active_session_id, table.id, isCartBusy, deviceId, currentGuestId]);

    // Cart calculations
    const cartCount = useMemo(() => {
        return cartItems.reduce((acc, item) => acc + item.quantity, 0);
    }, [cartItems]);

    const cartSubtotal = useMemo(() => {
        return cartItems.reduce(
            (acc, item) => acc + Number(item.unit_price) * item.quantity,
            0
        );
    }, [cartItems]);

    // Active unserved orders
    const activeOrders = useMemo(() => {
        return orders.filter((o) => o.status !== 'SERVED' && o.status !== 'CANCELLED');
    }, [orders]);

    const trackerHeadline = useMemo(() => {
        if (activeOrders.some((o) => o.status === 'READY')) return 'Food Ready for Pickup!';
        if (activeOrders.some((o) => o.status === 'IN_KITCHEN')) return 'Cooking in Kitchen';
        if (activeOrders.some((o) => o.status === 'ON_HOLD')) return 'Order Paused by Kitchen';
        if (activeOrders.some((o) => o.status === 'PENDING_APPROVAL')) return 'Awaiting Waiter Approval';
        return 'Orders Placed';
    }, [activeOrders]);

    return (
        <div className="min-h-screen bg-background md:bg-zinc-100/70 dark:md:bg-zinc-950 flex justify-center items-start md:py-8 md:px-4">
            {/* Desktop Elevated Mobile Phone Container (max-w-[440px]) */}
            <div className="w-full max-w-[440px] min-h-screen md:min-h-[calc(100vh-4rem)] bg-background flex flex-col pb-32 relative md:rounded-[36px] md:border md:border-zinc-200/90 dark:md:border-zinc-800 md:shadow-2xl md:shadow-zinc-950/10 overflow-x-hidden border-x border-border/60 md:border-x-0">
                {/* Top Navigation */}
                <GuestHeader
                    restaurant={restaurant}
                    table={table}
                    sessionId={session?.id || null}
                    session={session}
                    guests={session?.guests || []}
                    currentGuestName={currentGuestName}
                    orders={orders}
                    deviceId={deviceId}
                    activeDeviceCount={activeDeviceCount}
                    isHost={isHost}
                    hostPeekPrices={hostPeekPrices}
                    onTogglePeekPrices={() => setHostPeekPrices((prev) => !prev)}
                    onSessionUpdated={(updated) => setSession(updated)}
                    onHostModeDisabled={() => {
                        setUnlockedHostPin(null);
                        setHostPeekPrices(false);
                    }}
                />

                {/* Menu Explorer */}
                <main className="flex-1 pt-2">
                    {hostModeActive && (
                        <div className="mx-4 mb-2 flex items-center gap-2.5 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-950">
                            <Crown aria-hidden="true" className="size-4 shrink-0 text-amber-700" />
                            <p className="leading-snug font-medium">
                                {isHost
                                    ? 'Host Mode is active — prices are hidden for your guests.'
                                    : "You're being hosted today. Order anything you'd like — prices are hidden."}
                            </p>
                        </div>
                    )}
                    <MenuExplorer
                        categories={categories}
                        menuItems={menuItems}
                        cartItems={cartItems}
                        currentGuestId={currentGuestId}
                        currentGuestName={currentGuestName}
                        arePricesHidden={arePricesHidden}
                        onSelectDish={(dish) => {
                            if (!currentGuestId || !currentGuestName) {
                                setIsJoinModalOpen(true);
                            } else {
                                setSelectedDish(dish);
                                setIsDishOpen(true);
                            }
                        }}
                    />
                </main>

                {/* Floating Bottom Sticky Bar */}
                {cartCount > 0 ? (
                    <aside aria-label="Shared Table Cart" className="pointer-events-none fixed right-0 bottom-0 left-0 z-40 mx-auto max-w-[440px] p-4 pb-safe">
                        <button
                            type="button"
                            onClick={() => {
                                if (!currentGuestId) {
                                    setIsJoinModalOpen(true);
                                } else {
                                    setIsCartOpen(true);
                                }
                            }}
                            className="pointer-events-auto animate-slideUp flex min-h-14 w-full items-center justify-between gap-3 rounded-2xl bg-brand px-4 py-2.5 text-left text-brand-foreground shadow-xl shadow-black/15 ring-1 ring-black/10 transition-transform active:scale-[0.98]"
                        >
                            <span className="flex min-w-0 items-center gap-3">
                                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-current/15 font-mono text-sm font-extrabold tabular-nums">
                                    {cartCount}
                                </span>
                                <span className="min-w-0">
                                    <span className="block text-sm leading-tight font-bold">Shared Table Cart</span>
                                    <span className="block font-mono text-xs font-medium tabular-nums opacity-80">
                                        {arePricesHidden ? 'Prices hidden (Host Mode)' : `₹${cartSubtotal} + taxes`}
                                    </span>
                                </span>
                            </span>

                            <span className="inline-flex shrink-0 items-center gap-1.5 text-sm font-bold">
                                <span>View Cart</span>
                                <ArrowRight aria-hidden="true" className="size-4" />
                            </span>
                        </button>
                    </aside>
                ) : orders.length > 0 ? (
                    <aside aria-label="Live Order Status" className="pointer-events-none fixed right-0 bottom-0 left-0 z-40 mx-auto max-w-[440px] p-4 pb-safe">
                        <button
                            type="button"
                            onClick={() => setIsTrackerOpen(true)}
                            className="pointer-events-auto animate-slideUp flex min-h-14 w-full items-center justify-between gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/95 px-4 py-2.5 text-left text-white shadow-xl shadow-black/25 backdrop-blur-md transition-transform active:scale-[0.98]"
                        >
                            <span className="flex min-w-0 items-center gap-3">
                                <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-brand ring-4 ring-white/10" />
                                <span className="min-w-0">
                                    <span className="block text-sm leading-tight font-bold">
                                        {trackerHeadline}
                                    </span>
                                    <span className="block text-xs font-medium text-zinc-300">
                                        {orders.length} {orders.length === 1 ? 'order' : 'orders'} · Tap to track live
                                    </span>
                                </span>
                            </span>

                            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-zinc-800 px-3 py-2 text-sm font-bold text-white">
                                <span>Track</span>
                                <ArrowRight aria-hidden="true" className="size-4" />
                            </span>
                        </button>
                    </aside>
                ) : null}

                {/* Customization Drawer */}
                <DishDetailDrawer
                    dish={selectedDish}
                    isOpen={isDishOpen}
                    onClose={() => setIsDishOpen(false)}
                    onAdd={cart.addItem}
                    arePricesHidden={arePricesHidden}
                />

                {/* Shared Cart Drawer */}
                {session && currentGuestId && currentGuestName && (
                    <SharedCartDrawer
                        restaurant={restaurant}
                        table={table}
                        sessionId={session.id}
                        cartItems={cartItems}
                        menuItems={menuItems}
                        currentGuestId={currentGuestId}
                        currentGuestName={currentGuestName}
                        isOpen={isCartOpen}
                        onClose={() => setIsCartOpen(false)}
                        onChangeQuantity={cart.changeQuantity}
                        onQuickAdd={cart.addItem}
                        waitForCartSync={cart.flush}
                        arePricesHidden={arePricesHidden}
                        hostModeActive={hostModeActive}
                        isHost={isHost}
                        hostModeType={hostModeType}
                        deviceId={deviceId}
                        unlockedHostPin={unlockedHostPin}
                        onRequestPinUnlock={() => {
                            setIsCartOpen(false);
                            setIsPinModalOpen(true);
                        }}
                        onOrderPlaced={() => {
                            // The server cleared the cart rows it ordered: mirror that locally right away,
                            // open the tracker, and pull the new order + table status.
                            setCartItems([]);
                            setIsTrackerOpen(true);
                            router.refresh();
                        }}
                        onCartOutOfSync={() => {
                            setCartItems([]);
                            router.refresh();
                        }}
                    />
                )}

                {/* Live Order Tracker */}
                <LiveOrderTracker
                    restaurant={restaurant}
                    table={table}
                    orders={orders}
                    isOpen={isTrackerOpen}
                    onClose={() => setIsTrackerOpen(false)}
                    onOpenCheckout={() => setIsBillOpen(true)}
                    arePricesHidden={arePricesHidden}
                    hostModeActive={hostModeActive}
                    isHost={isHost}
                    hostModeType={hostModeType}
                />

                {/* Bill & Checkout Drawer */}
                {session && currentGuestName && (
                    <BillCheckoutDrawer
                        restaurant={restaurant}
                        table={table}
                        sessionId={session.id}
                        orders={orders}
                        currentGuestName={currentGuestName}
                        isOpen={isBillOpen}
                        onClose={() => setIsBillOpen(false)}
                        hostModeActive={hostModeActive}
                        isHost={isHost}
                        hostModeType={hostModeType}
                        deviceId={deviceId}
                        unlockedHostPin={unlockedHostPin}
                        onPinVerified={(pin) => setUnlockedHostPin(pin)}
                    />
                )}

                {/* Host PIN Modal (Pass-Around unlock for sending order) */}
                {session && (
                    <HostPinModal
                        isOpen={isPinModalOpen}
                        onClose={() => {
                            setIsPinModalOpen(false);
                            setIsCartOpen(true);
                        }}
                        sessionId={session.id}
                        title="Unlock Host Action"
                        subtitle="Enter your 4-digit Host PIN to send this order to the kitchen."
                        onVerified={(pin) => setUnlockedHostPin(pin)}
                    />
                )}

                {/* Background-save failure notice (the optimistic change has already been rolled back) */}
                {toast && (
                    <div
                        role="alert"
                        className="animate-slideUp pointer-events-none fixed inset-x-0 bottom-24 z-50 mx-auto flex max-w-[440px] justify-center px-4"
                    >
                        <p className="pointer-events-auto flex items-center gap-2 rounded-xl border border-red-500/30 bg-zinc-900 px-4 py-3 text-sm font-semibold text-white shadow-xl">
                            <AlertCircle aria-hidden="true" className="size-4 shrink-0 text-red-400" />
                            <span>{toast}</span>
                        </p>
                    </div>
                )}

                {/* Table Join Modal */}
                <TableJoinModal
                    restaurant={restaurant}
                    table={table}
                    existingGuests={session?.guests || []}
                    isOpen={isJoinModalOpen}
                    onJoined={handleJoined}
                />
            </div>
        </div>
    );
}
