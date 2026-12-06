'use client';

import React, { useState, useEffect, useTransition, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
    ChefHat,
    Flame,
    Clock,
    CheckCircle2,
    Volume2,
    VolumeX,
    LogOut,
    UtensilsCrossed,
    Check,
    AlertTriangle,
    PauseCircle,
    PlayCircle,
    RotateCcw,
    Ban,
} from 'lucide-react';
import {
    Restaurant,
    KitchenStation,
    Order,
    OrderItem,
    RestaurantTable,
    ItemPrepStatus,
} from '@/types/database';
import { createClient } from '@/lib/supabase/client';
import { useLiveRefresh } from '@/lib/use-live-refresh';
import {
    updateOrderItemPrepStatus,
    bumpOrderReady,
    holdOrder,
    resumeOrder,
    revertOrderReady,
    logoutStaff,
} from '@/app/staff/[slug]/actions';

interface OrderWithItems extends Order {
    order_items?: OrderItem[];
}

interface KdsBoardProps {
    restaurant: Restaurant;
    stations: KitchenStation[];
    initialOrders: OrderWithItems[];
    tables: RestaurantTable[];
    staffName: string;
}

interface UndoBannerState {
    orderId: string;
    tableCode: string;
    orderNumber: number;
    secondsLeft: number;
}

export function KdsBoard({
    restaurant,
    stations,
    initialOrders,
    tables,
    staffName,
}: KdsBoardProps) {
    const router = useRouter();
    const [orders, setOrders] = useState<OrderWithItems[]>(initialOrders);

    // Live refresh (Realtime / focus / slow poll) re-fetches server props; fresh props replace local state.
    useLiveRefresh({ restaurantId: restaurant.id, tables: ['orders', 'order_items', 'tables'] });
    const [prevInitialOrders, setPrevInitialOrders] = useState(initialOrders);
    if (initialOrders !== prevInitialOrders) {
        setPrevInitialOrders(initialOrders);
        setOrders(initialOrders);
    }
    const [activeStationId, setActiveStationId] = useState<string>('ALL');
    const [audioUnlocked, setAudioUnlocked] = useState(false);
    const [now, setNow] = useState<number>(Date.now());
    const [isActionPending, startActionTransition] = useTransition();
    const [undoBanner, setUndoBanner] = useState<UndoBannerState | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);

    const audioUnlockedRef = useRef(audioUnlocked);
    audioUnlockedRef.current = audioUnlocked;

    // Tick every 15s to update elapsed timers
    useEffect(() => {
        const interval = setInterval(() => setNow(Date.now()), 15000);
        return () => clearInterval(interval);
    }, []);

    // 5-second countdown for the Undo Ready banner
    useEffect(() => {
        if (!undoBanner) return;
        if (undoBanner.secondsLeft <= 0) {
            setUndoBanner(null);
            return;
        }
        const timer = window.setTimeout(() => {
            setUndoBanner((prev) =>
                prev ? (prev.secondsLeft <= 1 ? null : { ...prev, secondsLeft: prev.secondsLeft - 1 }) : null
            );
        }, 1000);
        return () => window.clearTimeout(timer);
    }, [undoBanner]);

    // Audio chime for new kitchen orders
    const playOrderChime = () => {
        if (!audioUnlockedRef.current || typeof window === 'undefined') return;
        try {
            const ctx = new (window.AudioContext ||
                (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();

            osc.type = 'triangle';
            osc.frequency.setValueAtTime(440, ctx.currentTime);
            osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.2);
            gain.gain.setValueAtTime(0.4, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.6);

            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.6);
        } catch {
            // Ignored
        }
    };

    // Supabase Realtime Listener (handles approvals, hold/resume, replacements, and item updates)
    useEffect(() => {
        const supabase = createClient();
        let disposed = false;
        const retryTimers: number[] = [];

        const mergeOrderItems = (orderId: string, items: OrderItem[]) => {
            if (items.length === 0) return;
            setOrders((prev) =>
                prev.map((ord) => {
                    if (ord.id !== orderId) return ord;
                    const byId = new Map((ord.order_items || []).map((oi) => [oi.id, oi]));
                    for (const item of items) {
                        byId.set(item.id, item);
                    }
                    return { ...ord, order_items: Array.from(byId.values()) };
                })
            );
        };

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

        const isKdsStatus = (status: string) =>
            status === 'IN_KITCHEN' || status === 'ON_HOLD' || status === 'READY';

        const channel = supabase
            .channel(`room:tenant:${restaurant.id}:kds`)
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'orders', filter: `restaurant_id=eq.${restaurant.id}` },
                (payload) => {
                    if (payload.eventType === 'INSERT') {
                        const newOrd = payload.new as OrderWithItems;
                        if (isKdsStatus(newOrd.status)) {
                            setOrders((prev) => {
                                if (prev.some((o) => o.id === newOrd.id)) return prev;
                                return [...prev, newOrd];
                            });
                            void hydrateOrderItems(newOrd.id);
                            playOrderChime();
                        }
                    } else if (payload.eventType === 'UPDATE') {
                        const updated = payload.new as OrderWithItems;
                        if (!isKdsStatus(updated.status)) {
                            setOrders((prev) => prev.filter((o) => o.id !== updated.id));
                        } else {
                            let wasKnown = false;
                            setOrders((prev) => {
                                const exists = prev.some((o) => o.id === updated.id);
                                wasKnown = exists;
                                if (exists) {
                                    return prev.map((o) => (o.id === updated.id ? { ...o, ...updated } : o));
                                }
                                return [...prev, updated];
                            });
                            if (!wasKnown) {
                                void hydrateOrderItems(updated.id);
                                playOrderChime();
                            }
                        }
                    }
                }
            )
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'order_items', filter: `restaurant_id=eq.${restaurant.id}` },
                (payload) => {
                    if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
                        const item = payload.new as OrderItem;
                        mergeOrderItems(item.order_id, [item]);
                    }
                }
            )
            .subscribe();

        return () => {
            disposed = true;
            retryTimers.forEach((t) => window.clearTimeout(t));
            supabase.removeChannel(channel);
        };
    }, [restaurant.id]);

    // Filter and prioritize replacement tickets first, then chronological
    const kitchenOrders = useMemo(() => {
        return orders
            .filter((o) => o.status === 'IN_KITCHEN' || o.status === 'ON_HOLD' || o.status === 'READY')
            .sort((a, b) => {
                const aRep = a.is_replacement ? 1 : 0;
                const bRep = b.is_replacement ? 1 : 0;
                if (aRep !== bRep) return bRep - aRep;
                return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
            });
    }, [orders]);

    // Station map
    const stationMap = useMemo(() => {
        return new Map(stations.map((s) => [s.id, s.name]));
    }, [stations]);

    // Actions
    const handleAdvanceItem = (itemId: string, currentStatus: ItemPrepStatus) => {
        if (currentStatus === 'VOIDED' || currentStatus === 'REPLACED') return;
        let nextStatus: ItemPrepStatus = 'PREPARING';
        if (currentStatus === 'QUEUED') nextStatus = 'PREPARING';
        else if (currentStatus === 'PREPARING') nextStatus = 'READY';
        else if (currentStatus === 'READY') nextStatus = 'READY';

        setActionError(null);
        startActionTransition(async () => {
            const res = await updateOrderItemPrepStatus(restaurant.id, itemId, nextStatus, restaurant.slug);
            if (res.success) {
                setOrders((prev) =>
                    prev.map((o) => ({
                        ...o,
                        order_items: (o.order_items || []).map((oi) =>
                            oi.id === itemId ? { ...oi, prep_status: nextStatus } : oi
                        ),
                    }))
                );
                router.refresh();
            } else if (res.error) {
                setActionError(res.error);
            }
        });
    };

    const handleBumpReady = (order: OrderWithItems) => {
        setActionError(null);
        const orderTable = tables.find((t) => t.id === order.table_id);

        startActionTransition(async () => {
            const res = await bumpOrderReady(restaurant.id, order.id, restaurant.slug);
            if (res.success) {
                setOrders((prev) =>
                    prev.map((o) => (o.id === order.id ? { ...o, status: 'READY', ready_at: new Date().toISOString() } : o))
                );
                setUndoBanner({
                    orderId: order.id,
                    tableCode: orderTable?.table_code || 'Table',
                    orderNumber: order.order_number || 1,
                    secondsLeft: 5,
                });
                router.refresh();
            } else if (res.error) {
                setActionError(res.error);
            }
        });
    };

    const handleUndoReady = (orderId: string) => {
        setActionError(null);
        startActionTransition(async () => {
            const res = await revertOrderReady(restaurant.id, orderId, restaurant.slug);
            if (res.success) {
                setUndoBanner(null);
                setOrders((prev) =>
                    prev.map((o) =>
                        o.id === orderId
                            ? {
                                  ...o,
                                  status: 'IN_KITCHEN',
                                  ready_at: null,
                                  order_items: (o.order_items || []).map((oi) =>
                                      !oi.is_voided && oi.prep_status === 'READY'
                                          ? { ...oi, prep_status: 'PREPARING' }
                                          : oi
                                  ),
                              }
                            : o
                    )
                );
                router.refresh();
            } else {
                setUndoBanner(null);
                setActionError(res.error || 'Could not undo ready state.');
            }
        });
    };

    const handleHoldOrder = (orderId: string) => {
        setActionError(null);
        startActionTransition(async () => {
            const res = await holdOrder(restaurant.id, orderId, 'Paced by kitchen', restaurant.slug);
            if (res.success) {
                setOrders((prev) =>
                    prev.map((o) =>
                        o.id === orderId ? { ...o, status: 'ON_HOLD', hold_reason: 'Paced by kitchen' } : o
                    )
                );
                router.refresh();
            } else if (res.error) {
                setActionError(res.error);
            }
        });
    };

    const handleResumeOrder = (orderId: string) => {
        setActionError(null);
        startActionTransition(async () => {
            const res = await resumeOrder(restaurant.id, orderId, restaurant.slug);
            if (res.success) {
                setOrders((prev) =>
                    prev.map((o) =>
                        o.id === orderId ? { ...o, status: 'IN_KITCHEN', hold_reason: null } : o
                    )
                );
                router.refresh();
            } else if (res.error) {
                setActionError(res.error);
            }
        });
    };

    const handleLogout = () => {
        startActionTransition(async () => {
            await logoutStaff(restaurant.slug);
            router.refresh();
        });
    };

    // Timer state for a ticket. Thresholds follow the PRD: under 8 min on time, 8 to 15 slow, 15+ overdue.
    const getTimerConf = (startTime: string, isOnHold: boolean) => {
        const start = new Date(startTime).getTime();
        const mins = Math.max(0, Math.floor((now - start) / 60000));

        if (isOnHold) {
            return {
                mins,
                label: 'On Hold',
                Icon: PauseCircle,
                border: 'border-amber-400',
                text: 'text-amber-300',
                overdue: false,
            };
        }

        if (mins < 8) {
            return {
                mins,
                label: 'On time',
                Icon: Clock,
                border: 'border-emerald-500/70',
                text: 'text-emerald-300',
                overdue: false,
            };
        } else if (mins < 15) {
            return {
                mins,
                label: 'Getting late',
                Icon: Clock,
                border: 'border-amber-400',
                text: 'text-amber-300',
                overdue: false,
            };
        } else {
            return {
                mins,
                label: 'Overdue',
                Icon: AlertTriangle,
                border: 'border-red-500',
                text: 'text-red-300',
                overdue: true,
            };
        }
    };

    const ITEM_STATUS: Record<
        ItemPrepStatus,
        { label: string; next: string; chip: string; Icon: React.ElementType }
    > = {
        QUEUED: { label: 'Queued', next: 'start cooking', chip: 'border-zinc-600 bg-zinc-800 text-zinc-200', Icon: Clock },
        PREPARING: { label: 'Cooking', next: 'mark ready', chip: 'border-amber-400/60 bg-amber-500/15 text-amber-200', Icon: Flame },
        READY: { label: 'Ready', next: '', chip: 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200', Icon: Check },
        SERVED: { label: 'Served', next: '', chip: 'border-zinc-600 bg-zinc-800 text-zinc-300', Icon: Check },
        REPLACED: { label: 'Replaced', next: '', chip: 'border-rose-600/60 bg-rose-950/60 text-rose-300', Icon: Ban },
        VOIDED: { label: 'Voided', next: '', chip: 'border-rose-600/60 bg-rose-950/60 text-rose-300', Icon: Ban },
    };

    return (
        <div className="dark flex min-h-screen flex-col bg-background font-sans text-foreground selection:bg-primary selection:text-primary-foreground">
            {/* Top operational header */}
            <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card/95 px-4 py-3 backdrop-blur-md lg:px-8">
                <div className="flex items-center gap-3">
                    <div className="flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground">
                        <ChefHat aria-hidden="true" className="size-7" />
                    </div>
                    <div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <h1 className="text-xl font-bold tracking-tight text-foreground">{restaurant.name}</h1>
                            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-0.5 text-sm font-semibold text-emerald-300">
                                KDS · {kitchenOrders.length} Active Tickets
                            </span>
                        </div>
                        <p className="text-sm text-muted-foreground">
                            Chef in charge: <strong className="font-semibold text-foreground">{staffName}</strong>
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-2 sm:gap-3">
                    <button
                        type="button"
                        onClick={() => {
                            setAudioUnlocked(true);
                            playOrderChime();
                        }}
                        className={`inline-flex min-h-14 items-center gap-2 rounded-xl border px-4 text-base font-semibold transition-colors ${
                            audioUnlocked
                                ? 'border-emerald-600/60 bg-emerald-950/60 text-emerald-300'
                                : 'border-amber-500/60 bg-amber-950/60 text-amber-200'
                        }`}
                    >
                        {audioUnlocked ? (
                            <Volume2 aria-hidden="true" className="size-5" />
                        ) : (
                            <VolumeX aria-hidden="true" className="size-5" />
                        )}
                        <span className="hidden sm:inline">{audioUnlocked ? 'Sound On' : 'Sound Off'}</span>
                    </button>

                    <a
                        href={`/staff/${restaurant.slug}/floor`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex min-h-14 items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-4 text-base font-medium text-zinc-100 transition-colors hover:bg-zinc-700"
                    >
                        <UtensilsCrossed aria-hidden="true" className="size-5 text-blue-300" />
                        <span className="hidden sm:inline">Floor Map</span>
                        <span className="sr-only sm:hidden">Floor Map</span>
                    </a>

                    <button
                        type="button"
                        onClick={handleLogout}
                        disabled={isActionPending}
                        className="inline-flex min-h-14 items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 text-base font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-white disabled:opacity-50"
                    >
                        <LogOut aria-hidden="true" className="size-5" />
                        <span>Sign Out</span>
                    </button>
                </div>
            </header>

            {/* Sound unlock banner */}
            {!audioUnlocked && (
                <button
                    type="button"
                    onClick={() => {
                        setAudioUnlocked(true);
                        playOrderChime();
                    }}
                    className="flex min-h-14 w-full items-center justify-center gap-2 border-b border-amber-500/40 bg-amber-950/50 px-4 text-base font-semibold text-amber-200 transition-colors hover:bg-amber-950/70"
                >
                    <VolumeX aria-hidden="true" className="size-5" />
                    <span>Order chime is muted. Tap here to turn it on.</span>
                </button>
            )}

            {/* Immediate 5-Second Undo Ready Safety Toast (fixed so it is never scrolled out of reach) */}
            {undoBanner && (
                <div
                    role="status"
                    aria-live="polite"
                    className="animate-slideUp fixed inset-x-3 bottom-3 z-50 mx-auto max-w-2xl overflow-hidden rounded-2xl border-2 border-emerald-400 bg-zinc-900 shadow-2xl shadow-black/60"
                >
                    <div className="flex items-center gap-3 p-3 sm:p-4">
                        <CheckCircle2 aria-hidden="true" className="size-8 shrink-0 text-emerald-300" />
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-lg font-bold text-white">
                                <span className="font-mono tabular-nums">{undoBanner.tableCode}</span>
                                <span aria-hidden="true"> · </span>
                                <span className="font-mono tabular-nums">KOT #{undoBanner.orderNumber}</span>
                            </p>
                            <p className="text-base text-emerald-200">Marked Ready for Pickup</p>
                        </div>
                        <button
                            type="button"
                            onClick={() => handleUndoReady(undoBanner.orderId)}
                            disabled={isActionPending}
                            className="inline-flex min-h-14 shrink-0 items-center gap-2 rounded-xl bg-amber-400 px-5 text-lg font-extrabold text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98] disabled:opacity-60"
                        >
                            <RotateCcw aria-hidden="true" className="size-5" />
                            <span>Undo</span>
                            <span className="font-mono tabular-nums">{undoBanner.secondsLeft}s</span>
                        </button>
                    </div>
                    <div className="h-1.5 bg-zinc-800" aria-hidden="true">
                        <div
                            key={undoBanner.orderId}
                            className="animate-countdown h-full origin-left bg-amber-400"
                        />
                    </div>
                </div>
            )}

            {actionError && (
                <div
                    role="alert"
                    className="flex items-center justify-between gap-3 border-b border-red-700 bg-red-950/90 px-4 py-2.5 text-sm font-medium text-red-100 lg:px-8"
                >
                    <span>{actionError}</span>
                    <button
                        type="button"
                        onClick={() => setActionError(null)}
                        className="min-h-12 rounded-lg px-4 text-base font-bold underline"
                    >
                        Dismiss
                    </button>
                </div>
            )}

            {/* Station filter */}
            <nav
                aria-label="Kitchen stations"
                className="scrollbar-none flex items-center gap-2 overflow-x-auto border-b border-border bg-card/60 px-4 py-2.5 lg:px-8"
            >
                {[
                    { id: 'ALL', name: 'All Stations', count: kitchenOrders.length },
                    ...stations.map((st) => ({
                        id: st.id,
                        name: st.name,
                        count: kitchenOrders.filter((o) =>
                            (o.order_items || []).some((item) => item.station_id === st.id)
                        ).length,
                    })),
                ].map((st) => {
                    const isActive = activeStationId === st.id;
                    return (
                        <button
                            key={st.id}
                            type="button"
                            onClick={() => setActiveStationId(st.id)}
                            aria-pressed={isActive}
                            className={`inline-flex min-h-14 shrink-0 items-center gap-2 rounded-xl px-5 text-base font-semibold whitespace-nowrap transition-colors ${
                                isActive
                                    ? 'bg-primary text-primary-foreground'
                                    : 'border border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                            }`}
                        >
                            <span>{st.name}</span>
                            <span className="font-mono text-sm tabular-nums">({st.count})</span>
                        </button>
                    );
                })}
            </nav>

            {/* Ticket board */}
            <main className={`mx-auto w-full max-w-[1800px] flex-1 px-4 pt-6 lg:px-8 ${undoBanner ? 'pb-32' : 'pb-6'}`}>
                {kitchenOrders.length === 0 ? (
                    <div className="flex h-96 flex-col items-center justify-center space-y-3 text-center">
                        <div className="flex size-20 items-center justify-center rounded-2xl border border-border bg-card text-zinc-500">
                            <ChefHat aria-hidden="true" className="size-10" />
                        </div>
                        <h2 className="text-2xl font-bold text-zinc-200">No Active Kitchen Tickets</h2>
                        <p className="max-w-sm text-base text-muted-foreground">
                            Approved guest orders from the Floor Staff will appear here in real-time.
                        </p>
                    </div>
                ) : (
                    <ul className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                        {kitchenOrders.map((order) => {
                            const orderTable = tables.find((t) => t.id === order.table_id);
                            const isOnHold = order.status === 'ON_HOLD';
                            const isReplacement = Boolean(order.is_replacement);
                            const timer = getTimerConf(order.approved_at || order.created_at, isOnHold);

                            // Items for the selected station only
                            const relevantItems = (order.order_items || []).filter((item) => {
                                if (activeStationId === 'ALL') return true;
                                return item.station_id === activeStationId;
                            });

                            // A station filter hides tickets with nothing for that station. Under "All Stations"
                            // a ticket must always render (even before its items have synced) so the board
                            // never disagrees with the "Active Tickets" count.
                            if (relevantItems.length === 0 && activeStationId !== 'ALL') return null;

                            const activeItems = relevantItems.filter(
                                (i) => !i.is_voided && i.prep_status !== 'VOIDED' && i.prep_status !== 'REPLACED'
                            );
                            const isOrderReady =
                                order.status === 'READY' ||
                                (activeItems.length > 0 && activeItems.every((i) => i.prep_status === 'READY'));
                            const TimerIcon = timer.Icon;
                            const cardBorder = isReplacement ? 'border-rose-500' : timer.border;
                            const cardTint = isReplacement ? 'bg-rose-950/25' : isOnHold ? 'bg-amber-950/20' : 'bg-card';

                            return (
                                <li
                                    key={order.id}
                                    className={`relative flex flex-col gap-4 rounded-2xl border-4 p-4 shadow-xl ${cardTint} ${cardBorder}`}
                                >
                                    {/* Overdue pulse only when actively cooking */}
                                    {timer.overdue && !isOrderReady && !isOnHold && (
                                        <span
                                            aria-hidden="true"
                                            className="animate-borderBeat pointer-events-none absolute -inset-1 rounded-2xl border-4 border-red-400"
                                        />
                                    )}

                                    {/* High-Priority Replacement / Remake Banner */}
                                    {isReplacement && (
                                        <div className="flex items-start gap-3 rounded-xl border border-rose-400/70 bg-rose-950 px-3 py-2.5">
                                            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-rose-600 px-2.5 py-1 text-base font-extrabold tracking-wide text-white uppercase">
                                                <RotateCcw aria-hidden="true" className="size-4" />
                                                Priority
                                            </span>
                                            <div className="min-w-0">
                                                <span className="block text-base font-bold text-rose-100">Replacement / Remake</span>
                                                {order.replacement_reason && (
                                                    <span className="block text-base text-rose-200">
                                                        {order.replacement_reason}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    {/* ON HOLD Banner */}
                                    {isOnHold && (
                                        <div className="flex items-center gap-3 rounded-xl border border-amber-400/60 bg-amber-950 px-3 py-2.5">
                                            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-400 px-2.5 py-1 text-base font-extrabold tracking-wide text-zinc-950 uppercase">
                                                <PauseCircle aria-hidden="true" className="size-4" />
                                                On Hold
                                            </span>
                                            <span className="min-w-0 break-words text-base text-amber-100">
                                                {order.hold_reason || 'Paused by kitchen'}
                                            </span>
                                        </div>
                                    )}

                                    {/* Ticket header */}
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="min-w-0 space-y-1">
                                            <p className="inline-block rounded-xl border border-zinc-600 bg-zinc-800 px-3 py-1 font-mono text-2xl font-black text-white">
                                                {orderTable?.table_code || 'T?'}
                                            </p>
                                            <p className="truncate text-base font-semibold text-zinc-200">
                                                {orderTable?.display_name || 'Table'}
                                            </p>
                                        </div>

                                        <div className={`text-right ${timer.text}`}>
                                            <p className="flex items-baseline justify-end gap-1.5">
                                                <span className="font-mono text-6xl leading-none font-black tabular-nums">{timer.mins}</span>
                                                <span className="text-lg font-bold">min</span>
                                            </p>
                                            <p className="mt-1 inline-flex items-center justify-end gap-1.5 text-base font-semibold">
                                                <TimerIcon aria-hidden="true" className="size-4" />
                                                <span>{timer.label}</span>
                                            </p>
                                        </div>
                                    </div>

                                    <p className="flex flex-wrap items-center justify-between gap-x-3 text-base text-zinc-300">
                                        <span className="font-mono tabular-nums">KOT #{order.order_number || 1}</span>
                                        <span>
                                            Guest: <strong className="font-semibold text-white">{order.placed_by_name}</strong>
                                        </span>
                                    </p>

                                    {/* Items */}
                                    <ul className="divide-y divide-zinc-800 rounded-2xl border border-zinc-800 bg-background">
                                        {relevantItems.length === 0 && (
                                            <li className="px-3 py-4 text-base text-zinc-400">Loading items…</li>
                                        )}
                                        {relevantItems.map((item) => {
                                            const isVoided =
                                                Boolean(item.is_voided) ||
                                                item.prep_status === 'VOIDED' ||
                                                item.prep_status === 'REPLACED';
                                            const status = ITEM_STATUS[item.prep_status] || ITEM_STATUS.QUEUED;
                                            const StatusIcon = status.Icon;
                                            const isReady = item.prep_status === 'READY';
                                            const stationName = item.station_id ? stationMap.get(item.station_id) : null;

                                            return (
                                                <li key={item.id}>
                                                    <button
                                                        type="button"
                                                        disabled={isVoided}
                                                        onClick={() => handleAdvanceItem(item.id, item.prep_status)}
                                                        aria-label={`${item.quantity} ${item.item_name}, ${status.label}.${
                                                            !isVoided && status.next ? ` Tap to ${status.next}.` : ''
                                                        }`}
                                                        className="flex min-h-16 w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-zinc-900 active:bg-zinc-800 disabled:cursor-default disabled:opacity-60"
                                                    >
                                                        <span className="min-w-0 flex-1">
                                                            <span className="flex items-baseline gap-2">
                                                                <span className="font-mono text-xl font-black text-white tabular-nums">
                                                                    {item.quantity}×
                                                                </span>
                                                                <span
                                                                    className={`text-lg leading-snug font-semibold ${
                                                                        isVoided || isReady
                                                                            ? 'text-zinc-500 line-through'
                                                                            : 'text-zinc-100'
                                                                    }`}
                                                                >
                                                                    {item.item_name}
                                                                </span>
                                                            </span>
                                                            {item.variant_name && (
                                                                <span className="block pl-9 text-base text-zinc-400">
                                                                    Portion: {item.variant_name}
                                                                </span>
                                                            )}
                                                            {activeStationId === 'ALL' && stationName && (
                                                                <span className="block pl-9 text-sm text-zinc-400">{stationName}</span>
                                                            )}
                                                            {item.notes && (
                                                                <span className="mt-1 ml-9 block rounded-lg border border-amber-400/30 bg-amber-500/15 px-2 py-1 text-base font-medium text-amber-200">
                                                                    ★ {item.notes}
                                                                </span>
                                                            )}
                                                        </span>

                                                        <span
                                                            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-bold tracking-wide uppercase ${status.chip}`}
                                                        >
                                                            <StatusIcon aria-hidden="true" className="size-4" />
                                                            {status.label}
                                                        </span>
                                                    </button>
                                                </li>
                                            );
                                        })}
                                    </ul>

                                    {/* Ticket Action Footer: Hold / Wait + Order Ready for Pickup + Undo Ready */}
                                    <div className="mt-auto flex flex-col gap-2">
                                        {isOrderReady ? (
                                            <div className="flex items-center gap-2">
                                                <div className="flex min-h-14 flex-1 items-center justify-center gap-2 rounded-xl border border-emerald-700 bg-emerald-950/60 px-3 text-base font-bold text-emerald-300">
                                                    <CheckCircle2 aria-hidden="true" className="size-5 shrink-0" />
                                                    <span>Ready for Pickup</span>
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => handleUndoReady(order.id)}
                                                    disabled={isActionPending}
                                                    className="inline-flex min-h-14 shrink-0 items-center justify-center gap-2 rounded-xl border border-amber-400/70 bg-amber-950/60 px-4 text-base font-bold text-amber-100 transition-colors hover:bg-amber-900/70 disabled:opacity-60"
                                                >
                                                    <RotateCcw aria-hidden="true" className="size-5" />
                                                    <span>Undo Ready</span>
                                                </button>
                                            </div>
                                        ) : isOnHold ? (
                                            <button
                                                type="button"
                                                onClick={() => handleResumeOrder(order.id)}
                                                disabled={isActionPending}
                                                className="flex min-h-16 w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 text-xl font-extrabold text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98] disabled:opacity-60"
                                            >
                                                <PlayCircle aria-hidden="true" className="size-6" />
                                                <span>Resume Cooking</span>
                                            </button>
                                        ) : (
                                            <div className="flex flex-col gap-2">
                                                {/* Primary action gets the full ticket width so its label never truncates. */}
                                                <button
                                                    type="button"
                                                    onClick={() => handleBumpReady(order)}
                                                    disabled={isActionPending}
                                                    className="flex min-h-16 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-xl font-extrabold text-white transition-colors hover:bg-emerald-600 active:scale-[0.98] disabled:opacity-60"
                                                >
                                                    <CheckCircle2 aria-hidden="true" className="size-6 shrink-0" />
                                                    <span>Order Ready for Pickup</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleHoldOrder(order.id)}
                                                    disabled={isActionPending}
                                                    className="inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-xl border-2 border-amber-400/70 bg-amber-950/60 px-4 text-lg font-bold text-amber-100 transition-colors hover:bg-amber-900/70 active:scale-[0.98] disabled:opacity-60"
                                                >
                                                    <PauseCircle aria-hidden="true" className="size-6" />
                                                    <span>Hold / Wait</span>
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </main>
        </div>
    );
}
