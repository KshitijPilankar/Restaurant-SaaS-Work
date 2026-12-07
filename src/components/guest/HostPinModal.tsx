'use client';

import React, { useState, useTransition } from 'react';
import { Lock, X, AlertCircle, ArrowRight } from 'lucide-react';
import { verifyHostPin } from '@/app/r/[slug]/actions';
import { BottomSheet } from '@/components/ui/bottom-sheet';

interface HostPinModalProps {
    isOpen: boolean;
    onClose: () => void;
    sessionId: string;
    title?: string;
    subtitle?: string;
    onVerified: (pin: string) => void;
}

export function HostPinModal({
    isOpen,
    onClose,
    sessionId,
    title = 'Enter Host PIN',
    subtitle = 'Enter your 4-digit Host PIN to continue.',
    onVerified,
}: HostPinModalProps) {
    const [pin, setPin] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [isPending, startTransition] = useTransition();

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const cleaned = pin.trim();
        if (!/^\d{4}$/.test(cleaned)) {
            setError('Please enter your 4-digit PIN.');
            return;
        }

        setError(null);
        startTransition(async () => {
            const res = await verifyHostPin({ sessionId, pin: cleaned });
            if (res.success && res.data?.valid) {
                setPin('');
                onVerified(cleaned);
                onClose();
            } else {
                setError(res.error || 'Incorrect Host PIN.');
            }
        });
    };

    return (
        <BottomSheet
            open={isOpen}
            onClose={onClose}
            label={title}
            placement="adaptive"
            zIndexClassName="z-[60]"
            className="max-w-sm"
            contentClassName="px-6 pb-6 pt-1 sm:pt-6 space-y-4"
        >
            <button
                type="button"
                onClick={onClose}
                className="absolute top-2 right-2 flex size-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label="Close PIN prompt"
            >
                <X aria-hidden="true" className="size-5" />
            </button>

            <div className="pr-10">
                <p className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wider text-amber-800 uppercase">
                    <Lock aria-hidden="true" className="size-3.5" />
                    <span>Pass-Around Lock</span>
                </p>
                <h2 className="mt-1 font-display text-xl font-semibold tracking-tight text-foreground">{title}</h2>
                <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
                <input
                    type="password"
                    inputMode="numeric"
                    autoFocus
                    maxLength={4}
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                    placeholder="••••"
                    aria-label="4-digit Host PIN"
                    className="h-12 w-full rounded-xl border border-border bg-muted/40 px-4 text-center font-mono text-2xl font-bold tracking-[0.5em] text-foreground outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/30"
                />

                {error && (
                    <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-700">
                        <AlertCircle aria-hidden="true" className="size-4 shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                <button
                    type="submit"
                    disabled={isPending || pin.length !== 4}
                    className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-bold text-brand-foreground shadow-md transition-transform active:scale-[0.98] disabled:opacity-50"
                >
                    <span>{isPending ? 'Verifying…' : 'Unlock & Continue'}</span>
                    <ArrowRight aria-hidden="true" className="size-4" />
                </button>
            </form>
        </BottomSheet>
    );
}
