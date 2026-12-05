'use client';

import React, { useState, useMemo, useTransition } from 'react';
import {
    Droplet,
    Utensils,
    Bell,
    Receipt,
    Check,
    X,
    AlertCircle,
    AlertTriangle,
    ArrowLeft,
} from 'lucide-react';
import {
    Order,
    OrderItem,
    RequestType,
    RestaurantTable,
    ServiceRequestMetadata,
} from '@/types/database';
import { createServiceRequest } from '@/app/r/[slug]/actions';
import { BottomSheet } from '@/components/ui/bottom-sheet';

interface OrderWithItems extends Order {
    order_items?: OrderItem[];
}

interface ServiceRequestModalProps {
    restaurantId: string;
    table: RestaurantTable;
    sessionId: string | null;
    orders?: OrderWithItems[];
    currentGuestName?: string | null;
    isOpen: boolean;
    onClose: () => void;
}

const SERVICE_PRESETS: { type: RequestType; label: string; desc: string; icon: React.ElementType }[] = [
    { type: 'WATER', label: 'Drinking Water', desc: 'Request water bottle or fresh glasses', icon: Droplet },
    { type: 'NAPKINS', label: 'Napkins & Cutlery', desc: 'Extra forks, spoons, or tissue napkins', icon: Utensils },
    { type: 'WAITER', label: 'Call Server', desc: 'Need help or want to speak with staff', icon: Bell },
    { type: 'BILL', label: 'Request Bill', desc: 'Ask server to bring physical bill or card machine', icon: Receipt },
    {
        type: 'DISH_ISSUE',
        label: 'Report Dish Issue / Request Replacement',
        desc: 'Wrong dish, cold food, something in it, or a spill',
        icon: AlertTriangle,
    },
];

const ISSUE_REASONS = [
    'Wrong dish served',
    'Hygiene / Hair in food',
    'Cold / Quality issue',
    'Spilled / Damaged',
];

export function ServiceRequestModal({
    restaurantId,
    table,
    sessionId,
    orders = [],
    currentGuestName,
    isOpen,
    onClose,
}: ServiceRequestModalProps) {
    const [selectedType, setSelectedType] = useState<RequestType | null>(null);
    const [showIssueForm, setShowIssueForm] = useState(false);
    const [selectedOrderItemId, setSelectedOrderItemId] = useState<string>('');
    const [issueReason, setIssueReason] = useState<string>(ISSUE_REASONS[0]);
    const [issueNotes, setIssueNotes] = useState<string>('');
    const [isSent, setIsSent] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isPending, startTransition] = useTransition();

    const orderedItems = useMemo(() => {
        const list: { orderId: string; orderNumber: number; item: OrderItem }[] = [];
        for (const ord of orders) {
            if (ord.status === 'CANCELLED') continue;
            for (const oi of ord.order_items || []) {
                if (oi.is_voided || oi.prep_status === 'VOIDED' || oi.prep_status === 'REPLACED') continue;
                list.push({ orderId: ord.id, orderNumber: ord.order_number || 1, item: oi });
            }
        }
        return list;
    }, [orders]);

    const resetAndClose = () => {
        setShowIssueForm(false);
        setSelectedType(null);
        setIssueNotes('');
        setError(null);
        setIsSent(false);
        onClose();
    };

    const handleSendRequest = (
        type: RequestType,
        details?: { notes?: string; metadata?: ServiceRequestMetadata }
    ) => {
        setSelectedType(type);
        setError(null);

        startTransition(async () => {
            const res = await createServiceRequest(restaurantId, table.id, sessionId, type, details);
            if (res.success) {
                setIsSent(true);
                setTimeout(() => {
                    resetAndClose();
                }, 1800);
            } else {
                setError(res.error || 'Failed to alert staff. Please try again.');
            }
        });
    };

    const handleSubmitDishIssue = (e: React.FormEvent) => {
        e.preventDefault();
        const picked = orderedItems.find((x) => x.item.id === selectedOrderItemId) || orderedItems[0];
        const metadata: ServiceRequestMetadata = {
            order_id: picked?.orderId,
            order_item_id: picked?.item.id,
            item_name: picked?.item.item_name || 'Table Dish',
            reason: issueReason,
            reported_by_name: currentGuestName || 'Guest',
        };
        const summaryNote = `${picked ? `${picked.item.item_name}: ` : ''}${issueReason}${issueNotes.trim() ? ` (${issueNotes.trim()})` : ''}`;
        handleSendRequest('DISH_ISSUE', { notes: summaryNote, metadata });
    };

    return (
        <BottomSheet
            open={isOpen}
            onClose={resetAndClose}
            label="Request service at your table"
            placement="adaptive"
            className="max-w-md"
            contentClassName="px-6 pb-6 pt-1 sm:pt-6 space-y-4"
        >
            <button
                type="button"
                onClick={resetAndClose}
                className="absolute top-2 right-2 flex size-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label="Close service request modal"
            >
                <X aria-hidden="true" className="size-5" />
            </button>

            <div className="pr-10">
                <h2 className="font-display text-2xl leading-tight font-semibold tracking-tight text-balance text-foreground">
                    {showIssueForm ? 'Something wrong with your dish?' : 'Need something at your table?'}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                    {showIssueForm
                        ? `We're sorry about that. Tell us what happened and your server will come to ${table.display_name} to put it right.`
                        : `Tap a request and a server will come to ${table.display_name}.`}
                </p>
            </div>

            {isSent ? (
                <div role="status" className="animate-fadeIn space-y-2 rounded-2xl border border-emerald-600/20 bg-emerald-500/10 p-6 text-center">
                    <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-emerald-700 text-white shadow-md">
                        <Check aria-hidden="true" className="size-6 stroke-[3]" />
                    </div>
                    <h3 className="text-base font-bold text-emerald-800">Server Notified!</h3>
                    <p className="text-sm text-emerald-900">
                        {selectedType === 'DISH_ISSUE'
                            ? `Floor captain alerted about your dish at ${table.display_name}.`
                            : `A floor captain has received your alert for ${table.display_name}.`}
                    </p>
                </div>
            ) : showIssueForm ? (
                <form onSubmit={handleSubmitDishIssue} className="space-y-4">
                    {orderedItems.length > 0 && (
                        <div>
                            <label htmlFor="dish-issue-item" className="mb-1.5 block text-sm font-semibold text-foreground">
                                Which dish?
                            </label>
                            <select
                                id="dish-issue-item"
                                value={selectedOrderItemId || orderedItems[0]?.item.id || ''}
                                onChange={(e) => setSelectedOrderItemId(e.target.value)}
                                className="min-h-12 w-full rounded-xl border border-border bg-white px-3.5 py-2 text-base font-medium text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                            >
                                {orderedItems.map(({ orderNumber, item }) => (
                                    <option key={item.id} value={item.id}>
                                        #{orderNumber} · {item.quantity}× {item.item_name}
                                        {item.variant_name ? ` (${item.variant_name})` : ''}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}

                    {orderedItems.length === 0 && (
                        <p className="rounded-xl bg-muted/60 px-3.5 py-3 text-sm text-muted-foreground">
                            No dishes on your table yet. Your server will check with you about what went wrong.
                        </p>
                    )}

                    <div role="radiogroup" aria-labelledby="dish-issue-reason-label" className="space-y-2">
                        <p id="dish-issue-reason-label" className="text-sm font-semibold text-foreground">
                            What went wrong?
                        </p>
                        <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2">
                            {ISSUE_REASONS.map((r) => {
                                const active = issueReason === r;
                                return (
                                    <button
                                        key={r}
                                        type="button"
                                        role="radio"
                                        aria-checked={active}
                                        onClick={() => setIssueReason(r)}
                                        className={`flex min-h-12 items-center justify-between gap-2 rounded-xl border-2 px-3.5 py-2 text-left text-sm font-semibold transition-colors active:scale-[0.98] ${
                                            active
                                                ? 'border-foreground bg-white text-foreground'
                                                : 'border-border bg-muted/40 text-foreground hover:bg-muted'
                                        }`}
                                    >
                                        <span>{r}</span>
                                        {active && <Check aria-hidden="true" className="size-4 shrink-0 stroke-[3]" />}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    <div>
                        <label htmlFor="dish-issue-notes" className="mb-1.5 block text-sm font-semibold text-foreground">
                            Anything else we should know? <span className="font-normal text-muted-foreground">(optional)</span>
                        </label>
                        <textarea
                            id="dish-issue-notes"
                            rows={2}
                            value={issueNotes}
                            onChange={(e) => setIssueNotes(e.target.value)}
                            placeholder="e.g. Please remake it fresh, or swap it for another dish"
                            className="w-full rounded-xl border border-border bg-white px-3.5 py-2.5 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                        />
                    </div>

                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => setShowIssueForm(false)}
                            className="inline-flex min-h-12 items-center justify-center gap-1.5 rounded-xl border border-border bg-white px-4 text-sm font-semibold text-foreground transition-colors hover:bg-muted active:scale-[0.98]"
                        >
                            <ArrowLeft aria-hidden="true" className="size-4" />
                            <span>Back</span>
                        </button>
                        <button
                            type="submit"
                            disabled={isPending}
                            className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-base font-bold text-brand-foreground transition-opacity hover:opacity-90 active:scale-[0.98] disabled:opacity-60"
                        >
                            <Bell aria-hidden="true" className="size-4" />
                            <span>{isPending ? 'Calling your server…' : 'Call my server'}</span>
                        </button>
                    </div>
                </form>
            ) : (
                <ul className="grid grid-cols-1 gap-2.5">
                    {SERVICE_PRESETS.map((preset) => {
                        const Icon = preset.icon;
                        const isCurrent = isPending && selectedType === preset.type;
                        const isIssue = preset.type === 'DISH_ISSUE';

                        return (
                            <li key={preset.type} className={isIssue ? 'mt-2 border-t border-border pt-4' : undefined}>
                                {isIssue && (
                                    <p className="mb-2 text-sm font-semibold text-foreground">Something wrong with your food?</p>
                                )}
                                <button
                                    type="button"
                                    disabled={isPending}
                                    onClick={() => {
                                        if (isIssue) {
                                            setShowIssueForm(true);
                                        } else {
                                            handleSendRequest(preset.type);
                                        }
                                    }}
                                    className={`flex min-h-16 w-full items-center gap-3.5 rounded-2xl border p-3.5 text-left transition-colors active:scale-[0.98] disabled:opacity-50 ${
                                        isIssue
                                            ? 'border-amber-300 bg-amber-50 hover:border-amber-400 hover:bg-amber-100/70'
                                            : 'border-border bg-muted/40 hover:border-foreground/20 hover:bg-muted'
                                    }`}
                                >
                                    <div
                                        className={`flex size-10 shrink-0 items-center justify-center rounded-xl shadow-xs ring-1 ring-black/5 ${
                                            isIssue ? 'bg-amber-200 text-amber-950' : 'bg-brand text-brand-foreground'
                                        }`}
                                    >
                                        <Icon aria-hidden="true" className="size-5" />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <p className="text-sm font-semibold text-foreground">{preset.label}</p>
                                        <p className="text-xs text-muted-foreground">{preset.desc}</p>
                                    </div>
                                    {isCurrent && (
                                        <span
                                            aria-hidden="true"
                                            className="size-4 shrink-0 animate-spin rounded-full border-2 border-zinc-400 border-t-foreground"
                                        />
                                    )}
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}

            {error && (
                <div
                    role="alert"
                    className="flex items-center gap-2 rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-700"
                >
                    <AlertCircle aria-hidden="true" className="size-4 shrink-0" />
                    <span>{error}</span>
                </div>
            )}
        </BottomSheet>
    );
}
