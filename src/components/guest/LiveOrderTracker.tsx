'use client';

import React from 'react';
import { Clock, ChefHat, CheckCircle2, Utensils, ArrowLeft, Receipt, Sparkles, Crown, Lock } from 'lucide-react';
import { Order, OrderItem, Restaurant, RestaurantTable, OrderStatus, HostModeType } from '@/types/database';
import { BottomSheet } from '@/components/ui/bottom-sheet';

interface OrderWithItems extends Order {
    order_items?: OrderItem[];
}

interface LiveOrderTrackerProps {
    restaurant: Restaurant;
    table: RestaurantTable;
    orders: OrderWithItems[];
    isOpen: boolean;
    onClose: () => void;
    onOpenCheckout: () => void;
    arePricesHidden?: boolean;
    hostModeActive?: boolean;
    isHost?: boolean;
    hostModeType?: HostModeType | null;
}

const STATUS_STEPS: { status: OrderStatus; label: string; desc: string; icon: React.ElementType }[] = [
    { status: 'PENDING_APPROVAL', label: 'Order Sent', desc: 'Waiting for waiter approval', icon: Clock },
    { status: 'IN_KITCHEN', label: 'In Kitchen', desc: 'Chefs are cooking your meal', icon: ChefHat },
    { status: 'READY', label: 'Food Ready', desc: 'Plated & ready for pickup', icon: CheckCircle2 },
    { status: 'SERVED', label: 'Served', desc: 'Delivered to your table', icon: Utensils },
];

export function LiveOrderTracker({
    restaurant,
    table,
    orders,
    isOpen,
    onClose,
    onOpenCheckout,
    arePricesHidden = false,
    hostModeActive = false,
    isHost = false,
    hostModeType = null,
}: LiveOrderTrackerProps) {
    // Sort newest first
    const sortedOrders = [...orders].sort(
        (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );

    const latestOrder = sortedOrders[0];

    // Compute bill totals for non-cancelled orders, excluding voided/replaced items
    const validOrders = orders.filter((o) => o.status !== 'CANCELLED');
    const getBillableOrderSubtotal = (ord: OrderWithItems) => {
        if (ord.order_items && ord.order_items.length > 0) {
            return ord.order_items
                .filter((oi) => !oi.is_voided && oi.prep_status !== 'VOIDED' && oi.prep_status !== 'REPLACED')
                .reduce((sum, oi) => sum + Number(oi.unit_price) * oi.quantity, 0);
        }
        return Number(ord.subtotal);
    };
    const grandSubtotal = validOrders.reduce((sum, ord) => sum + getBillableOrderSubtotal(ord), 0);
    const taxRate = Number(restaurant.tax_percentage) || 5.0;
    const grandTax = Math.round((grandSubtotal * taxRate) / 100);
    const grandTotal = grandSubtotal + grandTax;

    const getStepIndex = (status: OrderStatus) => {
        switch (status) {
            case 'PENDING_APPROVAL':
                return 0;
            case 'IN_KITCHEN':
            case 'ON_HOLD':
                return 1;
            case 'READY':
                return 2;
            case 'SERVED':
                return 3;
            case 'CANCELLED':
                return -1;
            default:
                return 0;
        }
    };

    return (
        <BottomSheet open={isOpen} onClose={onClose} label="Live order status" className="max-w-md max-h-[92vh]">
            {/* Header */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border py-1 pr-5 pl-2">
                <button
                    type="button"
                    onClick={onClose}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    <ArrowLeft aria-hidden="true" className="size-4" />
                    <span>Back to Menu</span>
                </button>
                <div className="text-right">
                    <p className="text-xs font-bold tracking-wider text-muted-foreground uppercase">Live Dine-In</p>
                    <p className="text-sm font-semibold text-foreground">{table.display_name}</p>
                </div>
            </div>

            {/* Content */}
            <div className="flex-1 space-y-6 overflow-y-auto p-5">
                {/* Status tracker for the latest order */}
                {latestOrder ? (
                    <div className="space-y-4 rounded-2xl border border-border bg-muted/40 p-4 shadow-2xs">
                        <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 space-y-1.5">
                                <p className="inline-flex max-w-full flex-wrap items-center gap-x-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs font-semibold text-foreground">
                                    <span className="font-mono tabular-nums">Order #{latestOrder.order_number || 1}</span>
                                    <span aria-hidden="true">·</span>
                                    <span className="truncate">Placed by {latestOrder.placed_by_name}</span>
                                </p>
                                <h2 className="font-display text-xl leading-tight font-semibold tracking-tight text-foreground">
                                    Live Status Tracker
                                </h2>
                            </div>
                            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand text-brand-foreground ring-1 ring-black/5">
                                <Sparkles aria-hidden="true" className="size-4" />
                            </div>
                        </div>

                        {/* Steps */}
                        <ol className="space-y-1 pt-1">
                            {STATUS_STEPS.map((step, idx) => {
                                const currentIdx = getStepIndex(latestOrder.status);
                                const isCompleted = idx <= currentIdx;
                                const isCurrent = idx === currentIdx;
                                const Icon = step.icon;

                                return (
                                    <li
                                        key={step.status}
                                        aria-current={isCurrent ? 'step' : undefined}
                                        className="flex items-start gap-3"
                                    >
                                        <div className="flex flex-col items-center">
                                            <div
                                                className={`flex size-8 items-center justify-center rounded-full transition-colors ${
                                                    isCompleted ? 'bg-brand text-brand-foreground' : 'bg-muted text-muted-foreground'
                                                }`}
                                            >
                                                <Icon aria-hidden="true" className="size-4" />
                                            </div>
                                            {idx < STATUS_STEPS.length - 1 && (
                                                <div
                                                    aria-hidden="true"
                                                    className={`h-6 w-0.5 transition-colors ${
                                                        idx < currentIdx ? 'bg-brand' : 'bg-border'
                                                    }`}
                                                />
                                            )}
                                        </div>
                                        <div className="min-w-0 flex-1 pt-1">
                                            <div className="flex items-center justify-between gap-2">
                                                <h3
                                                    className={`text-sm font-semibold ${
                                                        isCompleted ? 'text-foreground' : 'text-muted-foreground'
                                                    }`}
                                                >
                                                    {step.label}
                                                </h3>
                                                {isCurrent && (
                                                    <span className="rounded-full bg-brand px-2.5 py-0.5 text-xs font-bold text-brand-foreground">
                                                        {latestOrder.status === 'ON_HOLD' ? 'Paused by Kitchen' : 'In Progress'}
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-xs text-muted-foreground">{step.desc}</p>
                                        </div>
                                    </li>
                                );
                            })}
                        </ol>
                    </div>
                ) : (
                    <div className="space-y-2 p-8 text-center">
                        <Utensils aria-hidden="true" className="mx-auto size-8 text-muted-foreground/50" />
                        <p className="text-sm font-semibold text-foreground">No active orders</p>
                        <p className="text-xs text-muted-foreground">Dishes you order will be tracked here in real-time.</p>
                    </div>
                )}

                {/* Order history */}
                {orders.length > 0 && (
                    <section aria-labelledby="order-history-heading" className="space-y-3">
                        <div className="flex items-baseline justify-between gap-3">
                            <h2
                                id="order-history-heading"
                                className="text-xs font-bold tracking-wider text-foreground uppercase"
                            >
                                Order History
                            </h2>
                            <span className="text-xs text-muted-foreground">
                                {orders.length} {orders.length === 1 ? 'order' : 'orders'}
                            </span>
                        </div>
                        <ul className="space-y-3">
                            {orders.map((order) => (
                                <li
                                    key={order.id}
                                    className="space-y-2 rounded-2xl border border-border bg-card p-3.5 text-sm"
                                >
                                    <div className="flex items-center justify-between gap-2 font-semibold text-foreground">
                                        <span className="flex items-center gap-2">
                                            <span className="font-mono tabular-nums">Order #{order.order_number || 1}</span>
                                            {order.is_replacement && (
                                                <span className="rounded-md bg-rose-500/15 px-1.5 py-0.5 text-[11px] font-bold text-rose-700">
                                                    Replacement
                                                </span>
                                            )}
                                            {order.status === 'CANCELLED' && (
                                                <span className="rounded-md bg-zinc-200 px-1.5 py-0.5 text-[11px] font-bold text-zinc-700">
                                                    Cancelled
                                                </span>
                                            )}
                                        </span>
                                        {!arePricesHidden && (
                                            <span className="font-mono tabular-nums">
                                                ₹{order.status === 'CANCELLED' ? 0 : getBillableOrderSubtotal(order)}
                                            </span>
                                        )}
                                    </div>

                                    {order.order_items && order.order_items.length > 0 && (
                                        <ul className="divide-y divide-border/60">
                                            {order.order_items.map((oi) => {
                                                const voided =
                                                    Boolean(oi.is_voided) ||
                                                    oi.prep_status === 'VOIDED' ||
                                                    oi.prep_status === 'REPLACED';
                                                return (
                                                    <li key={oi.id} className="flex items-center justify-between gap-3 py-2">
                                                        <div className="min-w-0">
                                                            <span className={`font-semibold ${voided ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                                                                <span className="font-mono tabular-nums">{oi.quantity}×</span> {oi.item_name}
                                                            </span>
                                                            {oi.variant_name && (
                                                                <span className="ml-1 text-xs text-muted-foreground">({oi.variant_name})</span>
                                                            )}
                                                            {voided ? (
                                                                <p className="text-xs font-medium text-rose-700">
                                                                    Replaced / Voided {oi.void_reason ? `· ${oi.void_reason}` : ''}
                                                                </p>
                                                            ) : (
                                                                <p className="text-xs text-muted-foreground italic">For {oi.ordered_by_name}</p>
                                                            )}
                                                        </div>
                                                        {!arePricesHidden && (
                                                            <span className={`shrink-0 font-mono font-medium tabular-nums ${voided ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                                                                ₹{voided ? 0 : Number(oi.unit_price) * oi.quantity}
                                                            </span>
                                                        )}
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </section>
                )}
            </div>

            {/* Bottom actions */}
            <div className="flex shrink-0 items-center gap-3 border-t border-border bg-card p-4 pb-safe shadow-lg">
                <button
                    type="button"
                    onClick={onClose}
                    className="flex min-h-12 flex-1 items-center justify-center rounded-2xl border border-border bg-muted px-3 text-sm font-bold text-foreground transition-colors hover:bg-muted/70 active:scale-95"
                >
                    Order More Dishes
                </button>

                {hostModeActive && !isHost ? (
                    <div className="flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3 text-xs font-bold text-amber-900">
                        <Crown aria-hidden="true" className="size-4 shrink-0 text-amber-700" />
                        <span>Hosted by Table Host</span>
                    </div>
                ) : (
                    <button
                        type="button"
                        onClick={() => {
                            onClose();
                            onOpenCheckout();
                        }}
                        className="flex min-h-12 flex-1 items-center justify-center gap-1.5 rounded-2xl bg-brand px-3 text-sm font-bold text-brand-foreground shadow transition-transform active:scale-95"
                    >
                        {hostModeActive && hostModeType === 'pass_around' ? (
                            <>
                                <Lock aria-hidden="true" className="size-4" />
                                <span>Unlock Bill</span>
                            </>
                        ) : (
                            <>
                                <Receipt aria-hidden="true" className="size-4" />
                                <span>{hostModeActive ? 'Review & Pay Bill' : 'Pay Bill'}</span>
                                {!arePricesHidden && <span className="font-mono tabular-nums">₹{grandTotal}</span>}
                            </>
                        )}
                    </button>
                )}
            </div>
        </BottomSheet>
    );
}
