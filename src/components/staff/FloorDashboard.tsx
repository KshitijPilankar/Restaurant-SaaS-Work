'use client';

import React, { useState, useEffect, useTransition, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
    UtensilsCrossed,
    Bell,
    ChefHat,
    Users,
    CheckCircle2,
    RotateCcw,
    LogOut,
    Volume2,
    VolumeX,
    AlertCircle,
    X,
    Receipt,
    Flame,
    Circle,
    ArrowRightLeft,
    AlertTriangle,
    Banknote,
    Ban,
    Crown,
    Unlock,
} from 'lucide-react';
import {
    Restaurant,
    RestaurantTable,
    Order,
    OrderItem,
    ServiceRequest,
    TableSession,
    TableStatus,
    StaffRole,
    MenuItem,
    DishIncident,
    Payment,
    IncidentResolution,
} from '@/types/database';
import { createClient } from '@/lib/supabase/client';
import { useLiveRefresh } from '@/lib/use-live-refresh';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import {
    approveOrder,
    rejectOrder,
    markOrderServed,
    resolveServiceRequest,
    resetTableSession,
    confirmCashPayment,
    createDishIncidentAndReplacement,
    transferTableSession,
    getFloorIncidents,
    logoutStaff,
    staffDisableHostMode,
} from '@/app/staff/[slug]/actions';

interface OrderWithItems extends Order {
    order_items?: OrderItem[];
}

interface FloorDashboardProps {
    restaurant: Restaurant;
    initialTables: RestaurantTable[];
    initialOrders: OrderWithItems[];
    initialRequests: ServiceRequest[];
    initialSessions: TableSession[];
    menuItems?: MenuItem[];
    initialIncidents?: DishIncident[];
    initialPayments?: Payment[];
    staffName: string;
    staffRole: StaffRole;
}

const TABLE_STATUS_COLORS: Record<
    TableStatus,
    { label: string; border: string; bg: string; text: string; Icon: React.ElementType; urgent: boolean }
> = {
    FREE: { label: 'Free', border: 'border-zinc-700', bg: 'bg-zinc-900/50', text: 'text-zinc-300', Icon: Circle, urgent: false },
    OCCUPIED: { label: 'Occupied', border: 'border-blue-500/70', bg: 'bg-blue-950/30', text: 'text-blue-300', Icon: Users, urgent: false },
    ORDERING: { label: 'Occupied', border: 'border-blue-500/70', bg: 'bg-blue-950/30', text: 'text-blue-300', Icon: Users, urgent: false },
    NEW_ORDER: { label: 'New Order', border: 'border-amber-400', bg: 'bg-amber-950/40', text: 'text-amber-300', Icon: AlertCircle, urgent: false },
    PENDING_APPROVAL: { label: 'New Order', border: 'border-amber-400', bg: 'bg-amber-950/40', text: 'text-amber-300', Icon: AlertCircle, urgent: false },
    COOKING: { label: 'Cooking', border: 'border-orange-500/80', bg: 'bg-orange-950/30', text: 'text-orange-300', Icon: Flame, urgent: false },
    FOOD_READY: { label: 'Ready for Pickup', border: 'border-emerald-400', bg: 'bg-emerald-950/45', text: 'text-emerald-200', Icon: CheckCircle2, urgent: true },
    EATING: { label: 'Eating', border: 'border-teal-500/70', bg: 'bg-teal-950/30', text: 'text-teal-300', Icon: UtensilsCrossed, urgent: false },
    HELP: { label: 'Service Call', border: 'border-red-500', bg: 'bg-red-950/50', text: 'text-red-300', Icon: Bell, urgent: true },
    BILL: { label: 'Bill Requested', border: 'border-indigo-400', bg: 'bg-indigo-950/40', text: 'text-indigo-200', Icon: Receipt, urgent: false },
    BILL_PAID: { label: 'Bill Paid', border: 'border-purple-400', bg: 'bg-purple-950/40', text: 'text-purple-200', Icon: Receipt, urgent: false },
};

const LEGEND_KEYS: TableStatus[] = [
    'FREE',
    'OCCUPIED',
    'NEW_ORDER',
    'COOKING',
    'FOOD_READY',
    'EATING',
    'HELP',
    'BILL',
    'BILL_PAID',
];

const REQUEST_LABELS: Record<string, string> = {
    WATER: 'Water',
    NAPKINS: 'Napkins & cutlery',
    WAITER: 'Call server',
    BILL: 'Bring bill',
    DISH_ISSUE: 'Dish issue',
};

const ORDER_STATUS_LABELS: Record<string, { label: string; chip: string }> = {
    READY: { label: 'Ready for Pickup', chip: 'border-emerald-600 bg-emerald-950 text-emerald-300' },
    IN_KITCHEN: { label: 'Cooking', chip: 'border-orange-600 bg-orange-950 text-orange-300' },
    ON_HOLD: { label: 'On Hold', chip: 'border-amber-500 bg-amber-950 text-amber-300' },
    PENDING_APPROVAL: { label: 'Needs approval', chip: 'border-amber-500 bg-amber-950 text-amber-300' },
    SERVED: { label: 'Served', chip: 'border-teal-600 bg-teal-950 text-teal-300' },
};

const PREP_LABELS: Record<string, string> = {
    QUEUED: 'Queued',
    PREPARING: 'Cooking',
    READY: 'Ready',
    SERVED: 'Served',
    REPLACED: 'Replaced',
    VOIDED: 'Voided',
};

const INCIDENT_REASONS = [
    'Wrong dish served',
    'Hygiene / Hair in food',
    'Cold / Quality issue',
    'Spilled / Damaged',
];

const EMPTY_INCIDENTS: DishIncident[] = [];
const EMPTY_PAYMENTS: Payment[] = [];

export function FloorDashboard({
    restaurant,
    initialTables,
    initialOrders,
    initialRequests,
    initialSessions,
    menuItems = [],
    initialIncidents = EMPTY_INCIDENTS,
    initialPayments = EMPTY_PAYMENTS,
    staffName,
    staffRole,
}: FloorDashboardProps) {
    const router = useRouter();
    const [tables, setTables] = useState<RestaurantTable[]>(initialTables);
    const [orders, setOrders] = useState<OrderWithItems[]>(initialOrders);
    const [requests, setRequests] = useState<ServiceRequest[]>(initialRequests);
    const [sessions, setSessions] = useState<TableSession[]>(initialSessions);
    const [incidents, setIncidents] = useState<DishIncident[]>(initialIncidents);
    const [payments, setPayments] = useState<Payment[]>(initialPayments);

    // Selected Table for Drawer Inspection
    const [selectedTable, setSelectedTable] = useState<RestaurantTable | null>(null);

    // Live refresh: Realtime events, tab focus and a slow poll re-fetch the server props...
    useLiveRefresh({
        restaurantId: restaurant.id,
        tables: ['orders', 'tables', 'table_sessions', 'service_requests', 'dish_incidents'],
    });
    // ...and fresh props replace local state (server is the source of truth; Realtime just makes it faster).
    const [prevInit, setPrevInit] = useState({
        initialTables,
        initialOrders,
        initialRequests,
        initialSessions,
        initialIncidents,
        initialPayments,
    });
    if (
        prevInit.initialTables !== initialTables ||
        prevInit.initialOrders !== initialOrders ||
        prevInit.initialRequests !== initialRequests ||
        prevInit.initialSessions !== initialSessions ||
        prevInit.initialIncidents !== initialIncidents ||
        prevInit.initialPayments !== initialPayments
    ) {
        setPrevInit({ initialTables, initialOrders, initialRequests, initialSessions, initialIncidents, initialPayments });
        setTables(initialTables);
        setOrders(initialOrders);
        setRequests(initialRequests);
        setSessions(initialSessions);
        setIncidents(initialIncidents);
        setPayments(initialPayments);
        setSelectedTable((prev) => (prev ? initialTables.find((t) => t.id === prev.id) ?? prev : prev));
    }
    const [feedbackNotice, setFeedbackNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    // Shift / Transfer Table State
    const [transferTargetId, setTransferTargetId] = useState<string>('');

    // Replace / Remake Dish Modal/Form State
    const [replaceForm, setReplaceForm] = useState<{
        orderId: string;
        orderItemId: string;
        itemName: string;
        maxQty: number;
        quantityAffected: number;
        reason: string;
        notes: string;
        resolution: IncidentResolution;
        replacementMenuItemId: string;
        serviceRequestId?: string | null;
        reportedBy: 'GUEST' | 'STAFF';
    } | null>(null);

    // Audio Chime State
    const [audioUnlocked, setAudioUnlocked] = useState(false);
    const [isActionPending, startActionTransition] = useTransition();
    const audioUnlockedRef = useRef(audioUnlocked);
    audioUnlockedRef.current = audioUnlocked;

    const showNotice = (type: 'success' | 'error', text: string) => {
        setFeedbackNotice({ type, text });
        window.setTimeout(() => setFeedbackNotice(null), 4000);
    };

    // Synthesised Web Audio API Chime
    const playChime = (type: 'order' | 'alert') => {
        if (!audioUnlockedRef.current || typeof window === 'undefined') return;
        try {
            const ctx = new (window.AudioContext ||
                (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();

            osc.type = 'sine';
            if (type === 'order') {
                osc.frequency.setValueAtTime(587.33, ctx.currentTime);
                osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15);
                gain.gain.setValueAtTime(0.3, ctx.currentTime);
                gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.5);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start();
                osc.stop(ctx.currentTime + 0.5);
            } else {
                osc.frequency.setValueAtTime(880, ctx.currentTime);
                osc.frequency.exponentialRampToValueAtTime(440, ctx.currentTime + 0.2);
                gain.gain.setValueAtTime(0.4, ctx.currentTime);
                gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.6);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start();
                osc.stop(ctx.currentTime + 0.6);
            }
        } catch {
            // Audio policy blocked
        }
    };

    // Supabase Realtime Listener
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

        const refreshIncidents = async () => {
            const res = await getFloorIncidents(restaurant.id, restaurant.slug);
            if (!disposed && res.success && res.data) {
                setIncidents(res.data);
            }
        };

        const channel = supabase
            .channel(`room:tenant:${restaurant.id}:floor`)
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'tables', filter: `restaurant_id=eq.${restaurant.id}` },
                (payload) => {
                    if (payload.eventType === 'UPDATE') {
                        const updated = payload.new as RestaurantTable;
                        setTables((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
                        setSelectedTable((prev) => (prev?.id === updated.id ? updated : prev));
                    }
                }
            )
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'orders', filter: `restaurant_id=eq.${restaurant.id}` },
                (payload) => {
                    if (payload.eventType === 'INSERT') {
                        const newOrd = payload.new as OrderWithItems;
                        setOrders((prev) => {
                            if (prev.some((o) => o.id === newOrd.id)) return prev;
                            return [newOrd, ...prev];
                        });
                        void hydrateOrderItems(newOrd.id);
                        if (newOrd.status === 'PENDING_APPROVAL') {
                            playChime('order');
                        }
                        if (newOrd.is_replacement) {
                            void refreshIncidents();
                        }
                    } else if (payload.eventType === 'UPDATE') {
                        const updated = payload.new as OrderWithItems;
                        setOrders((prev) => {
                            const exists = prev.some((o) => o.id === updated.id);
                            if (exists) {
                                return prev.map((o) => (o.id === updated.id ? { ...o, ...updated } : o));
                            }
                            return [updated, ...prev];
                        });
                        if (updated.status === 'READY') {
                            playChime('order');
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
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'service_requests', filter: `restaurant_id=eq.${restaurant.id}` },
                (payload) => {
                    if (payload.eventType === 'INSERT') {
                        const newReq = payload.new as ServiceRequest;
                        setRequests((prev) => {
                            if (prev.some((r) => r.id === newReq.id)) return prev;
                            return [newReq, ...prev];
                        });
                        playChime('alert');
                    } else if (payload.eventType === 'UPDATE') {
                        const updated = payload.new as ServiceRequest;
                        setRequests((prev) =>
                            prev.map((r) => (r.id === updated.id ? updated : r)).filter((r) => r.status === 'OPEN')
                        );
                    }
                }
            )
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'table_sessions', filter: `restaurant_id=eq.${restaurant.id}` },
                (payload) => {
                    if (payload.eventType === 'INSERT') {
                        const ns = payload.new as TableSession;
                        setSessions((prev) => (prev.some((s) => s.id === ns.id) ? prev : [ns, ...prev]));
                    } else if (payload.eventType === 'UPDATE') {
                        const updated = payload.new as TableSession;
                        setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
                    }
                }
            )
            .subscribe();

        // Payments live in their own channel: if `payments` is not in the Realtime publication of a
        // deployment, only this channel fails to subscribe instead of taking the whole floor map down.
        const paymentsChannel = supabase
            .channel(`room:tenant:${restaurant.id}:floor-payments`)
            .on(
                'postgres_changes',
                { event: '*', schema: 'public', table: 'payments', filter: `restaurant_id=eq.${restaurant.id}` },
                (payload) => {
                    if (payload.eventType === 'INSERT') {
                        const np = payload.new as Payment;
                        setPayments((prev) => (prev.some((p) => p.id === np.id) ? prev : [np, ...prev]));
                    } else if (payload.eventType === 'UPDATE') {
                        const up = payload.new as Payment;
                        setPayments((prev) => prev.map((p) => (p.id === up.id ? up : p)));
                    }
                }
            )
            .subscribe();

        return () => {
            disposed = true;
            retryTimers.forEach((t) => window.clearTimeout(t));
            supabase.removeChannel(channel);
            supabase.removeChannel(paymentsChannel);
        };
    }, [restaurant.id, restaurant.slug]);

    // Pending Orders needing Waiter Approval
    const pendingOrders = useMemo(() => {
        return orders.filter((o) => o.status === 'PENDING_APPROVAL');
    }, [orders]);

    // Open Service Requests
    const openRequests = useMemo(() => {
        return requests.filter((r) => r.status === 'OPEN');
    }, [requests]);

    // Natural numerical sorting for tables in Live Floor Map (T1, T2, ..., T9, T10)
    const sortedTables = useMemo(() => {
        return [...tables].sort((a, b) => {
            const codeA = a.table_code || '';
            const codeB = b.table_code || '';
            const cmp = codeA.localeCompare(codeB, undefined, {
                numeric: true,
                sensitivity: 'base',
            });
            if (cmp !== 0) return cmp;
            return (a.display_name || '').localeCompare(b.display_name || '', undefined, {
                numeric: true,
                sensitivity: 'base',
            });
        });
    }, [tables]);

    const freeTables = useMemo(() => {
        return sortedTables.filter((t) => t.status === 'FREE' && !t.active_session_id);
    }, [sortedTables]);

    // Actions
    const handleApprove = (orderId: string) => {
        startActionTransition(async () => {
            const res = await approveOrder(restaurant.id, orderId, restaurant.slug);
            if (res.success) {
                const approved = orders.find((o) => o.id === orderId);
                setOrders((prev) =>
                    prev.map((o) =>
                        o.id === orderId ? { ...o, status: 'IN_KITCHEN', approved_at: new Date().toISOString() } : o
                    )
                );
                if (approved) {
                    setTables((prev) =>
                        prev.map((t) =>
                            t.id === approved.table_id && (t.status === 'NEW_ORDER' || t.status === 'PENDING_APPROVAL')
                                ? { ...t, status: 'COOKING' }
                                : t
                        )
                    );
                }
                showNotice('success', 'Order approved and sent to the kitchen.');
                router.refresh();
            } else if (res.error) {
                showNotice('error', res.error);
            }
        });
    };

    const handleReject = (orderId: string) => {
        if (!confirm('Reject this guest order?')) return;
        startActionTransition(async () => {
            const res = await rejectOrder(restaurant.id, orderId, restaurant.slug);
            if (res.success) {
                setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, status: 'CANCELLED' } : o)));
                router.refresh();
            } else if (res.error) {
                showNotice('error', res.error);
            }
        });
    };

    const handleServeOrder = (orderId: string) => {
        startActionTransition(async () => {
            const res = await markOrderServed(restaurant.id, orderId, restaurant.slug);
            if (res.success) {
                setOrders((prev) =>
                    prev.map((o) => (o.id === orderId ? { ...o, status: 'SERVED', served_at: new Date().toISOString() } : o))
                );
                router.refresh();
            } else if (res.error) {
                showNotice('error', res.error);
            }
        });
    };

    const handleResolveRequest = (requestId: string) => {
        startActionTransition(async () => {
            const res = await resolveServiceRequest(restaurant.id, requestId, restaurant.slug);
            if (res.success) {
                setRequests((prev) => prev.filter((r) => r.id !== requestId));
                router.refresh();
            } else if (res.error) {
                showNotice('error', res.error);
            }
        });
    };

    const handleConfirmCash = (tableId: string, sessionId: string) => {
        startActionTransition(async () => {
            const res = await confirmCashPayment(restaurant.id, tableId, sessionId, restaurant.slug);
            if (res.success) {
                setTables((prev) => prev.map((t) => (t.id === tableId ? { ...t, status: 'BILL_PAID' } : t)));
                showNotice('success', 'Cash payment settled. Table marked BILL PAID.');
                router.refresh();
            } else {
                showNotice('error', res.error || 'Failed to settle bill.');
            }
        });
    };

    const handleResetTable = (tableId: string, sessionId?: string | null) => {
        if (!confirm('Reset this table? Current diners and active orders will be archived.')) return;
        startActionTransition(async () => {
            const res = await resetTableSession(restaurant.id, tableId, sessionId, restaurant.slug);
            if (res.success) {
                setTables((prev) =>
                    prev.map((t) => (t.id === tableId ? { ...t, status: 'FREE', active_session_id: null } : t))
                );
                setSelectedTable(null);
                setReplaceForm(null);
                router.refresh();
            } else if (res.error) {
                showNotice('error', res.error);
            }
        });
    };

    const handleDisableHostMode = (sessionId: string) => {
        startActionTransition(async () => {
            const res = await staffDisableHostMode({
                sessionId,
                restaurantId: restaurant.id,
                slug: restaurant.slug,
            });
            if (res.success) {
                setSessions((prev) =>
                    prev.map((s) =>
                        s.id === sessionId
                            ? {
                                  ...s,
                                  host_mode_active: false,
                                  host_device_id: null,
                                  has_host_pin: false,
                                  host_mode_type: null,
                              }
                            : s
                    )
                );
                showNotice('success', 'Host Mode disabled. Normal prices restored for this table.');
                router.refresh();
            } else {
                showNotice('error', res.error || 'Failed to disable Host Mode.');
            }
        });
    };

    const handleTransferTable = () => {
        if (!selectedTable || !transferTargetId) return;
        const target = freeTables.find((t) => t.id === transferTargetId);
        startActionTransition(async () => {
            const res = await transferTableSession(
                restaurant.id,
                selectedTable.id,
                transferTargetId,
                restaurant.slug
            );
            if (res.success) {
                showNotice(
                    'success',
                    `Moved ${selectedTable.table_code} party & orders to ${target?.table_code || 'target table'}.`
                );
                setSelectedTable(null);
                setTransferTargetId('');
                setReplaceForm(null);
                router.refresh();
            } else {
                showNotice('error', res.error || 'Failed to transfer table.');
            }
        });
    };

    const openReplaceFormForItem = (
        order: OrderWithItems,
        item: OrderItem,
        serviceRequestId?: string | null,
        presetReason?: string,
        reportedBy: 'GUEST' | 'STAFF' = 'STAFF'
    ) => {
        setReplaceForm({
            orderId: order.id,
            orderItemId: item.id,
            itemName: item.item_name,
            maxQty: item.quantity,
            quantityAffected: 1,
            reason: presetReason || INCIDENT_REASONS[0],
            notes: '',
            resolution: 'REMAKE',
            replacementMenuItemId: menuItems[0]?.id || '',
            serviceRequestId: serviceRequestId || null,
            reportedBy,
        });
    };

    const handleOpenIssueFromAlert = (req: ServiceRequest) => {
        const reqTable = tables.find((t) => t.id === req.table_id);
        if (!reqTable) return;
        setSelectedTable(reqTable);
        const tableOrds = orders.filter(
            (o) =>
                o.table_id === reqTable.id &&
                (!reqTable.active_session_id || o.session_id === reqTable.active_session_id) &&
                o.status !== 'CANCELLED'
        );
        const targetOrderId = req.metadata?.order_id;
        const targetItemId = req.metadata?.order_item_id;
        let matchedOrder = tableOrds.find((o) => o.id === targetOrderId);
        let matchedItem = matchedOrder?.order_items?.find(
            (oi) => oi.id === targetItemId && !oi.is_voided && oi.prep_status !== 'VOIDED' && oi.prep_status !== 'REPLACED'
        );
        if (!matchedItem) {
            for (const o of tableOrds) {
                const candidate = (o.order_items || []).find(
                    (oi) => !oi.is_voided && oi.prep_status !== 'VOIDED' && oi.prep_status !== 'REPLACED'
                );
                if (candidate) {
                    matchedOrder = o;
                    matchedItem = candidate;
                    break;
                }
            }
        }
        if (matchedOrder && matchedItem) {
            openReplaceFormForItem(
                matchedOrder,
                matchedItem,
                req.id,
                req.metadata?.reason || INCIDENT_REASONS[0],
                'GUEST'
            );
        }
    };

    const handleSubmitReplaceForm = (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedTable || !replaceForm) return;
        startActionTransition(async () => {
            const res = await createDishIncidentAndReplacement({
                restaurantId: restaurant.id,
                slug: restaurant.slug,
                tableId: selectedTable.id,
                orderId: replaceForm.orderId,
                orderItemId: replaceForm.orderItemId,
                resolution: replaceForm.resolution,
                reason: replaceForm.reason,
                notes: replaceForm.notes,
                quantityAffected: replaceForm.quantityAffected,
                replacementMenuItemId:
                    replaceForm.resolution === 'REPLACE_OTHER' ? replaceForm.replacementMenuItemId : null,
                serviceRequestId: replaceForm.serviceRequestId,
                reportedBy: replaceForm.reportedBy,
            });
            if (res.success) {
                showNotice(
                    'success',
                    replaceForm.resolution === 'VOID_ONLY'
                        ? 'Dish voided from bill and logged to audit.'
                        : 'Original dish voided & priority replacement sent to Kitchen KDS.'
                );
                setReplaceForm(null);
                const incRes = await getFloorIncidents(restaurant.id, restaurant.slug);
                if (incRes.success && incRes.data) setIncidents(incRes.data);
                router.refresh();
            } else {
                showNotice('error', res.error || 'Failed to submit replacement.');
            }
        });
    };

    const handleLogout = () => {
        startActionTransition(async () => {
            await logoutStaff(restaurant.slug);
            router.refresh();
        });
    };

    const selectedSession = selectedTable
        ? sessions.find((s) => s.id === selectedTable.active_session_id && s.is_active)
        : undefined;
    const selectedGuests = selectedSession?.guests || [];
    const selectedOrders = selectedTable
        ? orders.filter(
              (o) =>
                  o.table_id === selectedTable.id &&
                  (!selectedTable.active_session_id || o.session_id === selectedTable.active_session_id)
          )
        : [];
    const selectedSessionPayments = selectedSession
        ? payments.filter((p) => p.session_id === selectedSession.id)
        : [];
    const hasPendingCash = selectedSessionPayments.some((p) => p.status === 'PENDING');
    const selectedTableIncidents = selectedTable
        ? incidents.filter(
              (inc) =>
                  inc.table_id === selectedTable.id &&
                  (!selectedTable.active_session_id || inc.session_id === selectedTable.active_session_id)
          )
        : [];

    const toggleChime = () => {
        setAudioUnlocked(true);
        playChime('order');
    };

    return (
        <div className="dark flex min-h-screen flex-col bg-background font-sans text-white selection:bg-primary selection:text-primary-foreground">
            {/* Top navigation */}
            <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card/95 px-4 py-3 backdrop-blur-md lg:px-8">
                <div className="flex items-center gap-3">
                    <div className="flex size-12 items-center justify-center rounded-xl bg-primary text-primary-foreground">
                        <UtensilsCrossed aria-hidden="true" className="size-6" />
                    </div>
                    <div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <h1 className="text-xl font-bold tracking-tight text-foreground">{restaurant.name}</h1>
                            <span className="rounded-full border border-blue-500/30 bg-blue-500/10 px-3 py-0.5 text-sm font-semibold text-blue-300">
                                Floor Service
                            </span>
                        </div>
                        <p className="text-sm text-muted-foreground">
                            Logged in as <strong className="font-semibold text-foreground">{staffName}</strong> ({staffRole})
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-2 sm:gap-3">
                    <button
                        type="button"
                        onClick={toggleChime}
                        className={`inline-flex min-h-12 items-center gap-2 rounded-xl border px-4 text-base font-semibold transition-colors ${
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
                        href={`/staff/${restaurant.slug}/kds`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-4 text-base font-medium text-zinc-100 transition-colors hover:bg-zinc-700"
                    >
                        <ChefHat aria-hidden="true" className="size-5 text-primary" />
                        <span className="hidden sm:inline">Kitchen (KDS)</span>
                        <span className="sr-only sm:hidden">Kitchen (KDS)</span>
                    </a>

                    <button
                        type="button"
                        onClick={handleLogout}
                        disabled={isActionPending}
                        className="inline-flex min-h-12 items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 text-base font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-white disabled:opacity-50"
                    >
                        <LogOut aria-hidden="true" className="size-5" />
                        <span>Sign Out</span>
                    </button>
                </div>
            </header>

            {!audioUnlocked && (
                <button
                    type="button"
                    onClick={toggleChime}
                    className="flex min-h-12 w-full items-center justify-center gap-2 border-b border-amber-500/40 bg-amber-950/50 px-4 text-base font-semibold text-amber-200 transition-colors hover:bg-amber-950/70"
                >
                    <VolumeX aria-hidden="true" className="size-5" />
                    <span>Order chime is muted. Tap here to turn it on.</span>
                </button>
            )}

            {feedbackNotice && (
                <div
                    role="status"
                    className={`border-b px-4 py-2.5 text-sm font-semibold lg:px-8 ${
                        feedbackNotice.type === 'success'
                            ? 'border-emerald-700 bg-emerald-950/80 text-emerald-200'
                            : 'border-red-700 bg-red-950/80 text-red-200'
                    }`}
                >
                    {feedbackNotice.text}
                </div>
            )}

            {/* Open service requests */}
            {openRequests.length > 0 && (
                <section aria-label="Open service requests" className="border-b border-red-800 bg-red-950/70 px-4 py-3 lg:px-8">
                    <div className="mx-auto flex max-w-[1800px] items-center gap-3">
                        <p className="flex shrink-0 items-center gap-2 text-base font-bold text-red-200">
                            <Bell aria-hidden="true" className="size-5 text-red-300" />
                            <span>
                                {openRequests.length} Open Service Request{openRequests.length > 1 ? 's' : ''}
                            </span>
                        </p>
                        <ul className="scrollbar-none flex flex-1 items-center gap-2 overflow-x-auto">
                            {openRequests.map((req) => {
                                const reqTable = tables.find((t) => t.id === req.table_id);
                                const isIssue = req.type === 'DISH_ISSUE';
                                return (
                                    <li
                                        key={req.id}
                                        className={`flex shrink-0 items-center gap-2 rounded-xl border py-1 pr-1 pl-3 text-base ${
                                            isIssue
                                                ? 'border-amber-400 bg-amber-950 text-amber-50'
                                                : 'border-red-700 bg-red-900/60 text-red-100'
                                        }`}
                                    >
                                        {isIssue && (
                                            <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-400 px-2 py-0.5 text-sm font-extrabold text-zinc-950">
                                                <AlertTriangle aria-hidden="true" className="size-3.5" />
                                                Dish issue
                                            </span>
                                        )}
                                        <span className="max-w-[22rem] truncate" title={req.notes || undefined}>
                                            <strong className="font-mono font-semibold">{reqTable?.table_code || 'Table'}</strong>
                                            {' · '}
                                            {isIssue && req.notes ? req.notes : REQUEST_LABELS[req.type] || req.type}
                                        </span>
                                        {isIssue && (
                                            <button
                                                type="button"
                                                onClick={() => handleOpenIssueFromAlert(req)}
                                                className="min-h-12 shrink-0 rounded-lg bg-amber-400 px-4 text-base font-bold text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98]"
                                            >
                                                Replace / Handle
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => handleResolveRequest(req.id)}
                                            className="min-h-12 shrink-0 rounded-lg bg-red-100 px-4 text-base font-bold text-red-950 transition-colors hover:bg-white active:scale-[0.98]"
                                        >
                                            Resolve
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                </section>
            )}

            <main className="mx-auto w-full max-w-[1800px] flex-1 space-y-6 px-4 py-5 lg:px-8">
                {/* 1. Approval queue */}
                {pendingOrders.length > 0 && (
                    <section
                        aria-labelledby="approval-queue-heading"
                        className="space-y-3 rounded-2xl border-2 border-amber-400 bg-amber-950/25 p-4 shadow-xl"
                    >
                        <div className="flex items-center justify-between gap-3">
                            <h2 id="approval-queue-heading" className="text-xl font-extrabold text-amber-200">
                                New Guest Orders Waiting for Approval ({pendingOrders.length})
                            </h2>
                            {pendingOrders.length > 2 && (
                                <span className="hidden shrink-0 text-base font-medium text-amber-300 sm:inline">Scroll sideways →</span>
                            )}
                        </div>

                        <ul className="flex snap-x gap-3 overflow-x-auto pb-1">
                            {pendingOrders.map((order) => {
                                const orderTable = tables.find((t) => t.id === order.table_id);

                                return (
                                    <li
                                        key={order.id}
                                        className="flex w-[300px] shrink-0 snap-start flex-col gap-2.5 rounded-2xl border border-amber-500/50 bg-card p-3.5 shadow-lg sm:w-[340px]"
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="rounded-lg border border-amber-500/50 bg-amber-500/15 px-2.5 py-0.5 font-mono text-lg font-bold text-amber-200">
                                                {orderTable?.display_name || 'Table'}
                                            </span>
                                            <span className="font-mono text-lg font-extrabold text-white tabular-nums">₹{order.subtotal}</span>
                                        </div>

                                        <p className="truncate text-base text-zinc-300">
                                            Placed by <strong className="font-semibold text-white">{order.placed_by_name}</strong>
                                        </p>

                                        {order.order_items && order.order_items.length > 0 && (
                                            <ul className="max-h-24 divide-y divide-zinc-800 overflow-y-auto rounded-xl bg-background px-3 py-1 text-base">
                                                {order.order_items.map((oi) => (
                                                    <li key={oi.id} className="flex justify-between gap-2 py-1 text-zinc-200">
                                                        <span className="truncate">
                                                            <span className="font-mono tabular-nums">{oi.quantity}×</span> {oi.item_name}
                                                            {oi.variant_name && ` (${oi.variant_name})`}
                                                        </span>
                                                        <span className="shrink-0 font-mono text-zinc-400 tabular-nums">
                                                            ₹{Number(oi.unit_price) * oi.quantity}
                                                        </span>
                                                    </li>
                                                ))}
                                            </ul>
                                        )}

                                        <div className="mt-auto flex items-center gap-2 pt-1">
                                            <button
                                                type="button"
                                                onClick={() => handleReject(order.id)}
                                                disabled={isActionPending}
                                                className="min-h-14 shrink-0 rounded-xl border border-red-700 bg-red-950/60 px-4 text-base font-bold text-red-300 transition-colors hover:bg-red-950 disabled:opacity-50"
                                            >
                                                Reject
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleApprove(order.id)}
                                                disabled={isActionPending}
                                                className="flex min-h-14 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-3 text-lg font-bold text-white transition-colors hover:bg-emerald-600 active:scale-[0.98] disabled:opacity-50"
                                            >
                                                <CheckCircle2 aria-hidden="true" className="size-5 shrink-0" />
                                                <span className="truncate">Approve & Send</span>
                                            </button>
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                )}

                {/* 2. Live floor map */}
                <section aria-labelledby="floor-map-heading" className="space-y-4">
                    <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-end">
                        <div>
                            <h2 id="floor-map-heading" className="text-2xl font-bold text-white">
                                Live Floor Map ({tables.length} Tables)
                            </h2>
                            <p className="text-base text-muted-foreground">Tap a table to view diners, serve ready orders, transfer tables, or replace dishes.</p>
                        </div>

                        <ul className="flex flex-wrap items-center gap-2" aria-label="Status key">
                            {LEGEND_KEYS.map((key) => {
                                const conf = TABLE_STATUS_COLORS[key];
                                const LegendIcon = conf.Icon;
                                return (
                                    <li
                                        key={key}
                                        className={`inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-sm font-semibold ${conf.text}`}
                                    >
                                        <LegendIcon aria-hidden="true" className="size-4" />
                                        <span>{conf.label}</span>
                                    </li>
                                );
                            })}
                        </ul>
                    </div>

                    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                        {sortedTables.map((table) => {
                            const conf = TABLE_STATUS_COLORS[table.status] || TABLE_STATUS_COLORS.FREE;
                            const tableSession = sessions.find((s) => s.id === table.active_session_id && s.is_active);
                            const dinersCount = tableSession?.guests?.length || 0;
                            const tableOrders = orders.filter(
                                (o) =>
                                    o.table_id === table.id &&
                                    (!table.active_session_id || o.session_id === table.active_session_id) &&
                                    o.status !== 'SERVED' &&
                                    o.status !== 'CANCELLED'
                            );
                            const hasReadyOrder = tableOrders.some((o) => o.status === 'READY');
                            const effectiveConf =
                                hasReadyOrder && table.status !== 'HELP' ? TABLE_STATUS_COLORS.FOOD_READY : conf;
                            const EffectiveIcon = effectiveConf.Icon;

                            return (
                                <li key={table.id}>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSelectedTable(table);
                                            setReplaceForm(null);
                                            setTransferTargetId('');
                                        }}
                                        aria-label={`${table.table_code}, ${table.display_name}, ${effectiveConf.label}, ${dinersCount} ${dinersCount === 1 ? 'diner' : 'diners'}`}
                                        className={`relative flex min-h-36 w-full select-none flex-col justify-between rounded-2xl border-2 p-4 text-left transition-colors hover:brightness-110 active:scale-[0.98] ${effectiveConf.border} ${effectiveConf.bg}`}
                                    >
                                        {effectiveConf.urgent && (
                                            <span
                                                aria-hidden="true"
                                                className={`animate-borderBeat pointer-events-none absolute -inset-0.5 rounded-2xl border-4 ${
                                                    table.status === 'HELP' ? 'border-red-400' : 'border-emerald-400'
                                                }`}
                                            />
                                        )}

                                        <span className="flex items-start justify-between gap-2">
                                            <span className="font-mono text-3xl leading-none font-black text-white">{table.table_code}</span>
                                            <span className="flex items-center gap-3 text-base font-semibold text-zinc-200">
                                                <span className="flex items-center gap-1">
                                                    <Users aria-hidden="true" className="size-4 text-zinc-400" />
                                                    <span className="font-mono tabular-nums">{dinersCount}</span>
                                                </span>
                                                {tableOrders.length > 0 && (
                                                    <span className="flex items-center gap-1 text-orange-300">
                                                        <Flame aria-hidden="true" className="size-4" />
                                                        <span className="font-mono tabular-nums">{tableOrders.length}</span>
                                                    </span>
                                                )}
                                            </span>
                                        </span>

                                        <span className="block text-base font-medium text-zinc-300">{table.display_name}</span>

                                        {tableSession?.host_mode_active && (
                                            <span className="inline-flex items-center gap-1 self-start rounded-md border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 text-xs font-bold text-amber-200">
                                                <Crown aria-hidden="true" className="size-3.5 shrink-0 text-amber-300" />
                                                <span>
                                                    Host Mode ON ({tableSession.host_mode_type === 'pass_around' ? 'Pass-Around' : 'Multi-Phone'})
                                                </span>
                                            </span>
                                        )}

                                        <span
                                            className={`inline-flex items-center gap-1.5 self-start rounded-lg bg-black/40 px-2.5 py-1 text-sm font-bold ${effectiveConf.text}`}
                                        >
                                            <EffectiveIcon aria-hidden="true" className="size-4 shrink-0" />
                                            <span>{effectiveConf.label}</span>
                                        </span>
                                    </button>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            </main>

            {/* Table detail sheet */}
            <BottomSheet
                open={!!selectedTable}
                onClose={() => {
                    setSelectedTable(null);
                    setReplaceForm(null);
                }}
                label="Table details"
                placement="adaptive"
                className="max-h-[92vh] max-w-lg"
                contentClassName="space-y-5 overflow-y-auto px-6 pt-1 pb-6 pb-safe sm:pt-6"
            >
                {selectedTable && (
                    <>
                        <button
                            type="button"
                            onClick={() => {
                                setSelectedTable(null);
                                setReplaceForm(null);
                            }}
                            className="absolute top-2 right-2 flex size-12 items-center justify-center rounded-full text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-white"
                            aria-label="Close table details drawer"
                        >
                            <X aria-hidden="true" className="size-6" />
                        </button>

                        <div className="pr-12">
                            <div className="flex items-center gap-3">
                                <span className="rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-0.5 font-mono text-lg font-bold text-primary">
                                    {selectedTable.table_code}
                                </span>
                                <h3 className="text-2xl font-bold text-white">{selectedTable.display_name}</h3>
                            </div>
                            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-base text-zinc-300">
                                {(() => {
                                    const sc = TABLE_STATUS_COLORS[selectedTable.status] || TABLE_STATUS_COLORS.FREE;
                                    const SheetIcon = sc.Icon;
                                    return (
                                        <span
                                            className={`inline-flex items-center gap-1.5 rounded-lg border bg-black/30 px-2.5 py-1 text-sm font-bold ${sc.border} ${sc.text}`}
                                        >
                                            <SheetIcon aria-hidden="true" className="size-4" />
                                            {sc.label}
                                        </span>
                                    );
                                })()}
                                <span>
                                    Capacity: <span className="font-mono tabular-nums text-white">{selectedTable.capacity}</span> Seats
                                </span>
                            </p>
                        </div>

                        {/* Host Mode Active Card + Staff Override */}
                        {selectedSession?.host_mode_active && (
                            <div className="space-y-3 rounded-2xl border border-amber-500/40 bg-amber-950/40 p-4 text-sm text-amber-100">
                                <div className="flex items-start gap-2.5">
                                    <Crown aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-amber-300" />
                                    <div>
                                        <strong className="block text-base text-white">
                                            Host Mode ON ({selectedSession.host_mode_type === 'pass_around' ? 'Pass-Around' : 'Multi-Phone'})
                                        </strong>
                                        <span className="text-amber-200/90">
                                            Prices are hidden for guests at this table. Disable if the Host&apos;s phone died or needs help.
                                        </span>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => handleDisableHostMode(selectedSession.id)}
                                    disabled={isActionPending}
                                    className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/20 px-4 text-sm font-bold text-amber-100 transition-colors hover:bg-amber-500/30 disabled:opacity-50"
                                >
                                    <Unlock aria-hidden="true" className="size-4" />
                                    <span>Disable Host Mode (Staff Override)</span>
                                </button>
                            </div>
                        )}

                        {/* Bill Requested / Cash Pending Confirmation */}
                        {selectedSession && (selectedTable.status === 'BILL' || hasPendingCash) && (
                            <div className="space-y-3 rounded-2xl border border-indigo-600 bg-indigo-950/60 p-4 text-sm text-indigo-100">
                                <div className="flex items-center gap-2.5">
                                    <Banknote aria-hidden="true" className="size-5 shrink-0 text-indigo-300" />
                                    <div>
                                        <strong className="block text-base text-white">Bill Requested / Cash Pending</strong>
                                        <span>Confirm once payment is collected at the table or counter.</span>
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => handleConfirmCash(selectedTable.id, selectedSession.id)}
                                    disabled={isActionPending}
                                    className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-base font-bold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
                                >
                                    <CheckCircle2 aria-hidden="true" className="size-5" />
                                    <span>Confirm Payment Received (Mark Bill Paid)</span>
                                </button>
                            </div>
                        )}

                        {selectedTable.status === 'BILL_PAID' && (
                            <div className="flex items-center gap-3 rounded-2xl border border-purple-700 bg-purple-950/60 p-3.5 text-base text-purple-100">
                                <Receipt aria-hidden="true" className="size-6 shrink-0 text-purple-300" />
                                <div>
                                    <strong className="block text-white">Table Payment Settled</strong>
                                    <span>Guests have settled the bill. Reset the table when they leave.</span>
                                </div>
                            </div>
                        )}

                        {/* Shift / Transfer Table (Bonus Hospitality Pro Feature) */}
                        {selectedTable.active_session_id && freeTables.length > 0 && (
                            <div className="space-y-3 rounded-2xl border border-zinc-800 bg-background p-4">
                                <div>
                                    <p className="flex items-center gap-2 text-base font-bold text-white">
                                        <ArrowRightLeft aria-hidden="true" className="size-5 text-primary" />
                                        <span>Shift / Transfer Table</span>
                                    </p>
                                    <p className="mt-0.5 text-sm text-zinc-400">
                                        Moves the party and all open orders to a free table.{' '}
                                        <span className="font-mono tabular-nums text-zinc-200">{freeTables.length}</span> free now.
                                    </p>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    <select
                                        aria-label="Destination free table"
                                        value={transferTargetId}
                                        onChange={(e) => setTransferTargetId(e.target.value)}
                                        className="min-h-12 min-w-0 flex-1 rounded-xl border border-zinc-600 bg-zinc-900 px-3 text-base font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                                    >
                                        <option value="">Select FREE destination table…</option>
                                        {freeTables.map((ft) => (
                                            <option key={ft.id} value={ft.id}>
                                                {ft.table_code} · {ft.display_name} ({ft.capacity} seats)
                                            </option>
                                        ))}
                                    </select>
                                    <button
                                        type="button"
                                        disabled={!transferTargetId || isActionPending}
                                        onClick={handleTransferTable}
                                        className="inline-flex min-h-12 shrink-0 items-center gap-2 rounded-xl bg-primary px-5 text-base font-bold text-primary-foreground transition-colors hover:opacity-90 active:scale-[0.98] disabled:opacity-40"
                                    >
                                        <ArrowRightLeft aria-hidden="true" className="size-5" />
                                        <span>Move</span>
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Replace / Remake Dish Form */}
                        {replaceForm && (
                            <form
                                onSubmit={handleSubmitReplaceForm}
                                className="space-y-4 rounded-2xl border-2 border-rose-500/70 bg-rose-950/30 p-4"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <h4 className="flex items-center gap-2 text-lg font-bold text-rose-100">
                                        <AlertTriangle aria-hidden="true" className="size-5 text-rose-300" />
                                        <span>Replace / Remake Dish</span>
                                    </h4>
                                    <button
                                        type="button"
                                        onClick={() => setReplaceForm(null)}
                                        className="min-h-11 rounded-lg px-4 text-base font-semibold text-zinc-200 hover:bg-zinc-800"
                                    >
                                        Cancel
                                    </button>
                                </div>

                                <div className="rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2.5 text-base text-zinc-300">
                                    Affected dish: <strong className="font-semibold text-white">{replaceForm.itemName}</strong>
                                    {replaceForm.reportedBy === 'GUEST' && (
                                        <span className="ml-2 rounded-md bg-amber-400 px-2 py-0.5 text-sm font-bold text-zinc-950">
                                            Reported by guest
                                        </span>
                                    )}
                                </div>

                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    <div>
                                        <label htmlFor="inc-reason" className="mb-1.5 block text-sm font-semibold text-zinc-200">
                                            Incident reason
                                        </label>
                                        <select
                                            id="inc-reason"
                                            value={replaceForm.reason}
                                            onChange={(e) => setReplaceForm({ ...replaceForm, reason: e.target.value })}
                                            className="min-h-12 w-full rounded-xl border border-zinc-600 bg-zinc-900 px-3 text-base text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-300"
                                        >
                                            {INCIDENT_REASONS.map((r) => (
                                                <option key={r} value={r}>
                                                    {r}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    {replaceForm.maxQty > 1 && (
                                        <div>
                                            <label htmlFor="inc-qty" className="mb-1.5 block text-sm font-semibold text-zinc-200">
                                                Affected qty (of <span className="font-mono tabular-nums">{replaceForm.maxQty}</span>)
                                            </label>
                                            <input
                                                id="inc-qty"
                                                type="number"
                                                min={1}
                                                max={replaceForm.maxQty}
                                                value={replaceForm.quantityAffected}
                                                onChange={(e) =>
                                                    setReplaceForm({
                                                        ...replaceForm,
                                                        quantityAffected: Math.min(
                                                            replaceForm.maxQty,
                                                            Math.max(1, Number(e.target.value) || 1)
                                                        ),
                                                    })
                                                }
                                                className="min-h-12 w-full rounded-xl border border-zinc-600 bg-zinc-900 px-3 font-mono text-base tabular-nums text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-300"
                                            />
                                        </div>
                                    )}
                                </div>

                                <div>
                                    <p id="inc-resolution-label" className="mb-1.5 text-sm font-semibold text-zinc-200">
                                        Resolution
                                    </p>
                                    <div
                                        role="radiogroup"
                                        aria-labelledby="inc-resolution-label"
                                        className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                                    >
                                        {(
                                            [
                                                { id: 'REMAKE', label: 'Remake same dish' },
                                                { id: 'REPLACE_OTHER', label: 'Replace with other' },
                                                { id: 'VOID_ONLY', label: 'Void from bill' },
                                            ] as { id: IncidentResolution; label: string }[]
                                        ).map((opt) => (
                                            <button
                                                key={opt.id}
                                                type="button"
                                                role="radio"
                                                aria-checked={replaceForm.resolution === opt.id}
                                                onClick={() => setReplaceForm({ ...replaceForm, resolution: opt.id })}
                                                className={`min-h-12 rounded-xl border-2 px-3 py-2 text-base font-bold transition-colors active:scale-[0.98] ${
                                                    replaceForm.resolution === opt.id
                                                        ? 'border-rose-300 bg-rose-600 text-white'
                                                        : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800'
                                                }`}
                                            >
                                                {opt.label}
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                {replaceForm.resolution === 'REPLACE_OTHER' && (
                                    <div>
                                        <label htmlFor="inc-repl-dish" className="mb-1.5 block text-sm font-semibold text-zinc-200">
                                            Replacement dish from menu
                                        </label>
                                        <select
                                            id="inc-repl-dish"
                                            value={replaceForm.replacementMenuItemId}
                                            onChange={(e) =>
                                                setReplaceForm({ ...replaceForm, replacementMenuItemId: e.target.value })
                                            }
                                            className="min-h-12 w-full rounded-xl border border-zinc-600 bg-zinc-900 px-3 text-base text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-300"
                                        >
                                            {menuItems.map((mi) => (
                                                <option key={mi.id} value={mi.id}>
                                                    {mi.name} · ₹{mi.base_price}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                )}

                                <div>
                                    <label htmlFor="inc-notes" className="mb-1.5 block text-sm font-semibold text-zinc-200">
                                        Kitchen / audit note <span className="font-normal text-zinc-400">(optional)</span>
                                    </label>
                                    <input
                                        id="inc-notes"
                                        type="text"
                                        value={replaceForm.notes}
                                        onChange={(e) => setReplaceForm({ ...replaceForm, notes: e.target.value })}
                                        placeholder="e.g. Rush remake, guest allergic to nuts"
                                        className="min-h-12 w-full rounded-xl border border-zinc-600 bg-zinc-900 px-3 text-base text-white placeholder:text-zinc-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-300"
                                    />
                                </div>

                                <button
                                    type="submit"
                                    disabled={isActionPending}
                                    className="flex min-h-14 w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-center text-base font-bold text-white transition-colors hover:bg-rose-500 active:scale-[0.99] disabled:opacity-50"
                                >
                                    <RotateCcw aria-hidden="true" className="size-5 shrink-0" />
                                    <span>
                                        {replaceForm.resolution === 'VOID_ONLY'
                                            ? 'Void Dish & Update Bill'
                                            : 'Void Original & Send Priority Ticket to KDS'}
                                    </span>
                                </button>
                            </form>
                        )}

                        {/* Seated diners */}
                        <div className="space-y-2 rounded-2xl border border-zinc-800 bg-background p-4">
                            <p className="flex items-center gap-2 text-base font-semibold text-zinc-200">
                                <Users aria-hidden="true" className="size-4 text-zinc-400" />
                                <span>Active Diners ({selectedGuests.length})</span>
                            </p>
                            {selectedGuests.length > 0 ? (
                                <ul className="flex flex-wrap gap-2">
                                    {selectedGuests.map((g) => (
                                        <li
                                            key={g.guest_id}
                                            className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-800 px-3 py-1 text-base font-medium text-zinc-100"
                                        >
                                            <span aria-hidden="true" className="size-2 rounded-full bg-emerald-400" />
                                            {g.name}
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="text-base text-zinc-400 italic">No diners currently seated.</p>
                            )}
                        </div>

                        {/* Orders */}
                        <div className="space-y-3">
                            <h4 className="text-sm font-bold tracking-wider text-zinc-300 uppercase">
                                Table Orders ({selectedOrders.length})
                            </h4>
                            {selectedOrders.length === 0 ? (
                                <p className="rounded-xl border border-zinc-800 bg-background p-3 text-base text-zinc-400 italic">
                                    No orders placed yet.
                                </p>
                            ) : (
                                selectedOrders.map((ord) => {
                                    const st = ORDER_STATUS_LABELS[ord.status];
                                    const canModifyOrder = ord.status !== 'CANCELLED' && ord.status !== 'PENDING_APPROVAL';
                                    return (
                                        <div key={ord.id} className="space-y-2.5 rounded-2xl border border-zinc-800 bg-background p-4 text-base">
                                            <div className="flex items-center justify-between gap-2">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <span className="font-bold text-white">
                                                        <span className="font-mono tabular-nums">Order #{ord.order_number || 1}</span> · {ord.placed_by_name}
                                                    </span>
                                                    {ord.is_replacement && (
                                                        <span className="rounded-md border border-rose-400/50 bg-rose-950 px-2 py-0.5 text-xs font-bold tracking-wide text-rose-200 uppercase">
                                                            Replacement
                                                        </span>
                                                    )}
                                                </div>
                                                <span
                                                    className={`shrink-0 rounded-lg border px-2.5 py-0.5 text-sm font-semibold ${
                                                        st ? st.chip : 'border-zinc-700 bg-zinc-800 text-zinc-300'
                                                    }`}
                                                >
                                                    {st ? st.label : ord.status}
                                                </span>
                                            </div>

                                            {ord.order_items && (
                                                <ul className="divide-y divide-zinc-800">
                                                    {ord.order_items.map((oi) => {
                                                        const isVoided =
                                                            Boolean(oi.is_voided) ||
                                                            oi.prep_status === 'VOIDED' ||
                                                            oi.prep_status === 'REPLACED';
                                                        return (
                                                            <li key={oi.id} className="flex flex-col gap-1.5 py-2">
                                                                <div className="flex items-center justify-between gap-2 text-zinc-200">
                                                                    <span className={isVoided ? 'text-zinc-500 line-through' : ''}>
                                                                        <span className="font-mono tabular-nums">{oi.quantity}×</span> {oi.item_name}
                                                                        {oi.variant_name && ` (${oi.variant_name})`}
                                                                    </span>
                                                                    <span className="shrink-0 text-sm font-medium text-zinc-300">
                                                                        {isVoided ? (
                                                                            <span className="inline-flex items-center gap-1 text-rose-300">
                                                                                <Ban aria-hidden="true" className="size-3.5" />
                                                                                {PREP_LABELS[oi.prep_status] || oi.prep_status}
                                                                            </span>
                                                                        ) : (
                                                                            PREP_LABELS[oi.prep_status] || oi.prep_status
                                                                        )}
                                                                    </span>
                                                                </div>
                                                                {canModifyOrder && !isVoided && (
                                                                    <div className="flex justify-end">
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => openReplaceFormForItem(ord, oi)}
                                                                            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-rose-600/70 bg-rose-950/50 px-3.5 text-sm font-semibold text-rose-100 transition-colors hover:bg-rose-900/60 active:scale-[0.98]"
                                                                        >
                                                                            <RotateCcw aria-hidden="true" className="size-4" />
                                                                            <span>Replace / Remake Dish</span>
                                                                        </button>
                                                                    </div>
                                                                )}
                                                            </li>
                                                        );
                                                    })}
                                                </ul>
                                            )}

                                            {ord.status === 'PENDING_APPROVAL' && (
                                                <div className="mt-2 flex items-center gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => handleReject(ord.id)}
                                                        disabled={isActionPending}
                                                        className="min-h-14 shrink-0 rounded-xl border border-red-700 bg-red-950/60 px-4 text-base font-bold text-red-300 transition-colors hover:bg-red-950 disabled:opacity-50"
                                                    >
                                                        Reject
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleApprove(ord.id)}
                                                        disabled={isActionPending}
                                                        className="flex min-h-14 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-3 text-lg font-bold text-white transition-colors hover:bg-emerald-600 active:scale-[0.98] disabled:opacity-50"
                                                    >
                                                        <CheckCircle2 aria-hidden="true" className="size-5 shrink-0" />
                                                        <span className="truncate">Approve & Send to Kitchen</span>
                                                    </button>
                                                </div>
                                            )}

                                            {ord.status === 'READY' && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleServeOrder(ord.id)}
                                                    disabled={isActionPending}
                                                    className="mt-2 flex min-h-14 w-full items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 text-lg font-bold text-white transition-colors hover:bg-emerald-600 disabled:opacity-50"
                                                >
                                                    <CheckCircle2 aria-hidden="true" className="size-5" />
                                                    <span>Food Ready · Mark Served to Table</span>
                                                </button>
                                            )}
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        {/* Table Incidents Summary */}
                        {selectedTableIncidents.length > 0 && (
                            <div className="space-y-2 rounded-2xl border border-rose-800/50 bg-rose-950/20 p-4">
                                <h4 className="text-base font-bold text-rose-200">
                                    Table incidents (<span className="font-mono tabular-nums">{selectedTableIncidents.length}</span>)
                                </h4>
                                <ul className="space-y-2 text-base text-zinc-200">
                                    {selectedTableIncidents.map((inc) => (
                                        <li key={inc.id} className="flex items-center justify-between gap-2">
                                            <span className="min-w-0 truncate">
                                                {inc.original_dish} → {inc.replacement_dish || 'Voided'} · {inc.reason}
                                            </span>
                                            <span className="shrink-0 rounded-md border border-zinc-600 bg-zinc-800 px-2 py-0.5 text-sm font-semibold">
                                                {inc.status}
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        {/* Reset */}
                        <div className="border-t border-zinc-800 pt-4">
                            <button
                                type="button"
                                onClick={() => handleResetTable(selectedTable.id, selectedTable.active_session_id)}
                                disabled={isActionPending}
                                className="flex min-h-14 w-full items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-background px-4 text-base font-bold text-zinc-200 transition-colors hover:border-red-800 hover:bg-red-950/30 hover:text-red-300 disabled:opacity-50"
                            >
                                <RotateCcw aria-hidden="true" className="size-5" />
                                <span>Reset / Free This Table</span>
                            </button>
                            <p className="mt-2 text-center text-sm text-zinc-400">
                                Closes the current guest session and frees the table for the next party.
                            </p>
                        </div>
                    </>
                )}
            </BottomSheet>
        </div>
    );
}
