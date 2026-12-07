'use client';

import React, { useState, useEffect, useTransition } from 'react';
import { Crown, Users, Smartphone, Lock, Eye, EyeOff, X, AlertCircle, CheckCircle2 } from 'lucide-react';
import { HostModeType, TableSession } from '@/types/database';
import { enableHostMode, disableHostMode } from '@/app/r/[slug]/actions';
import { BottomSheet } from '@/components/ui/bottom-sheet';

interface HostModeModalProps {
    isOpen: boolean;
    onClose: () => void;
    session: TableSession | null;
    deviceId: string;
    activeDeviceCount: number;
    isHost: boolean;
    hostPeekPrices: boolean;
    onTogglePeekPrices: () => void;
    onSessionUpdated: (updated: TableSession) => void;
    onDisabled?: () => void;
}

export function HostModeModal({
    isOpen,
    onClose,
    session,
    deviceId,
    activeDeviceCount,
    isHost,
    hostPeekPrices,
    onTogglePeekPrices,
    onSessionUpdated,
    onDisabled,
}: HostModeModalProps) {
    const isMultiDeviceDetected = activeDeviceCount > 1;
    const [modeType, setModeType] = useState<HostModeType>(isMultiDeviceDetected ? 'multi_phone' : 'pass_around');
    const [pin, setPin] = useState('');
    const [disablePin, setDisablePin] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [isPending, startTransition] = useTransition();

    useEffect(() => {
        if (isOpen) {
            setModeType(activeDeviceCount > 1 ? 'multi_phone' : 'pass_around');
            setPin('');
            setDisablePin('');
            setError(null);
        }
    }, [isOpen, activeDeviceCount]);

    const handleEnable = (e: React.FormEvent) => {
        e.preventDefault();
        if (!session?.id || !deviceId) return;
        setError(null);

        if (modeType === 'pass_around' && !/^\d{4}$/.test(pin.trim())) {
            setError('Enter a 4-digit numeric PIN for Pass-Around mode.');
            return;
        }

        startTransition(async () => {
            const res = await enableHostMode({
                sessionId: session.id,
                deviceId,
                modeType,
                pin: modeType === 'pass_around' ? pin.trim() : null,
            });
            if (res.success && res.data?.session) {
                onSessionUpdated(res.data.session);
                onClose();
            } else {
                setError(res.error || 'Could not enable Host Mode.');
            }
        });
    };

    const handleDisable = (e: React.FormEvent) => {
        e.preventDefault();
        if (!session?.id || !deviceId) return;
        setError(null);

        startTransition(async () => {
            const res = await disableHostMode({
                sessionId: session.id,
                deviceId,
                pin: session.host_mode_type === 'pass_around' ? disablePin.trim() : null,
            });
            if (res.success && res.data?.session) {
                onSessionUpdated(res.data.session);
                onDisabled?.();
                onClose();
            } else {
                setError(res.error || 'Could not turn off Host Mode.');
            }
        });
    };

    const hostModeActive = Boolean(session?.host_mode_active);

    return (
        <BottomSheet
            open={isOpen}
            onClose={onClose}
            label="Host Mode Settings"
            placement="adaptive"
            className="max-w-md"
            contentClassName="px-6 pb-6 pt-1 sm:pt-6 space-y-4"
        >
            <button
                type="button"
                onClick={onClose}
                className="absolute top-2 right-2 flex size-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label="Close Host Mode modal"
            >
                <X aria-hidden="true" className="size-5" />
            </button>

            <div className="pr-10">
                <p className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wider text-amber-800 uppercase">
                    <Crown aria-hidden="true" className="size-3.5" />
                    <span>Host Mode · Mehmaan Mode</span>
                </p>
                <h2 className="mt-1 font-display text-xl leading-tight font-semibold tracking-tight text-foreground">
                    {hostModeActive
                        ? isHost
                            ? 'You are Hosting This Table'
                            : 'Host Mode is Active'
                        : 'Host Your Table'}
                </h2>
                <p className="mt-0.5 text-sm text-muted-foreground">
                    {hostModeActive
                        ? 'Menu prices are hidden for guests so everyone can order comfortably.'
                        : 'Hide menu prices from guests and handle the final bill yourself.'}
                </p>
            </div>

            {hostModeActive ? (
                isHost ? (
                    <form onSubmit={handleDisable} className="space-y-4">
                        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-foreground space-y-2">
                            <div className="flex items-center gap-2 font-semibold">
                                <CheckCircle2 aria-hidden="true" className="size-4 text-emerald-700" />
                                <span>
                                    Mode:{' '}
                                    {session?.host_mode_type === 'pass_around'
                                        ? 'Pass-Around (4-Digit PIN Lock)'
                                        : 'Multi-Phone (Privacy-First Option A)'}
                                </span>
                            </div>
                            <p className="text-xs text-muted-foreground">
                                {session?.host_mode_type === 'pass_around'
                                    ? 'Prices stay hidden while passing your phone around. Enter your PIN when placing the order or paying.'
                                    : 'Prices stay hidden on your screen too so no one next to you peeks. Toggle the Eye Icon anytime to check prices.'}
                            </p>
                        </div>

                        {session?.host_mode_type === 'multi_phone' && (
                            <button
                                type="button"
                                onClick={onTogglePeekPrices}
                                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-border bg-muted/50 px-4 text-sm font-semibold text-foreground transition-colors hover:bg-muted"
                            >
                                {hostPeekPrices ? (
                                    <>
                                        <EyeOff aria-hidden="true" className="size-4" />
                                        <span>Hide Prices on My Screen</span>
                                    </>
                                ) : (
                                    <>
                                        <Eye aria-hidden="true" className="size-4" />
                                        <span>Peek at Prices on My Screen</span>
                                    </>
                                )}
                            </button>
                        )}

                        {session?.host_mode_type === 'pass_around' && (
                            <div>
                                <label htmlFor="disable-host-pin" className="mb-1.5 block text-xs font-bold tracking-wider text-foreground uppercase">
                                    Enter 4-Digit PIN to Turn Off Host Mode
                                </label>
                                <input
                                    id="disable-host-pin"
                                    type="password"
                                    inputMode="numeric"
                                    maxLength={4}
                                    value={disablePin}
                                    onChange={(e) => setDisablePin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                                    placeholder="••••"
                                    className="h-12 w-full rounded-xl border border-border bg-muted/40 px-4 text-center font-mono text-xl font-bold tracking-[0.4em] text-foreground"
                                />
                            </div>
                        )}

                        {error && (
                            <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-700">
                                <AlertCircle aria-hidden="true" className="size-4 shrink-0" />
                                <span>{error}</span>
                            </div>
                        )}

                        <button
                            type="submit"
                            disabled={isPending}
                            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-red-600/30 bg-red-500/10 px-4 text-sm font-bold text-red-800 transition-colors hover:bg-red-500/20 disabled:opacity-50"
                        >
                            <span>{isPending ? 'Turning Off…' : 'Turn Off Host Mode'}</span>
                        </button>
                    </form>
                ) : (
                    <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-5 text-center space-y-2">
                        <Crown aria-hidden="true" className="mx-auto size-8 text-amber-700" />
                        <p className="text-sm font-semibold text-foreground">
                            You&apos;re being hosted today — order anything you like!
                        </p>
                        <p className="text-xs text-muted-foreground">
                            Another diner at your table is managing order confirmation and the final bill.
                        </p>
                    </div>
                )
            ) : (
                <form onSubmit={handleEnable} className="space-y-4">
                    <div className="grid grid-cols-1 gap-2.5">
                        <button
                            type="button"
                            onClick={() => setModeType('multi_phone')}
                            aria-pressed={modeType === 'multi_phone'}
                            className={`flex items-start gap-3 rounded-2xl border-2 p-3.5 text-left transition-colors ${
                                modeType === 'multi_phone'
                                    ? 'border-brand bg-brand-subtle'
                                    : 'border-border bg-card hover:border-foreground/25'
                            }`}
                        >
                            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand text-brand-foreground">
                                <Users aria-hidden="true" className="size-5" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                    <p className="text-sm font-bold text-foreground">Multi-Phone Host Mode</p>
                                    {isMultiDeviceDetected && (
                                        <span className="rounded-full bg-emerald-600/15 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                                            Recommended ({activeDeviceCount} devices)
                                        </span>
                                    )}
                                </div>
                                <p className="mt-0.5 text-xs text-muted-foreground">
                                    Hides prices on guests&apos; phones and yours by default, with a private Eye icon for you to peek.
                                </p>
                            </div>
                        </button>

                        <button
                            type="button"
                            onClick={() => setModeType('pass_around')}
                            aria-pressed={modeType === 'pass_around'}
                            className={`flex items-start gap-3 rounded-2xl border-2 p-3.5 text-left transition-colors ${
                                modeType === 'pass_around'
                                    ? 'border-brand bg-brand-subtle'
                                    : 'border-border bg-card hover:border-foreground/25'
                            }`}
                        >
                            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-white">
                                <Smartphone aria-hidden="true" className="size-5" />
                            </div>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                    <p className="text-sm font-bold text-foreground">Pass-Around Phone Mode</p>
                                    {!isMultiDeviceDetected && (
                                        <span className="rounded-full bg-amber-600/15 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                                            1 device active
                                        </span>
                                    )}
                                </div>
                                <p className="mt-0.5 text-xs text-muted-foreground">
                                    Pass your phone around the table with prices hidden. Locked with a 4-digit PIN for order &amp; bill.
                                </p>
                            </div>
                        </button>
                    </div>

                    {modeType === 'pass_around' && (
                        <div className="rounded-2xl border border-border bg-muted/40 p-4 space-y-2">
                            <label htmlFor="set-host-pin" className="flex items-center gap-1.5 text-xs font-bold tracking-wider text-foreground uppercase">
                                <Lock aria-hidden="true" className="size-3.5" />
                                <span>Set a 4-Digit Host PIN</span>
                            </label>
                            <input
                                id="set-host-pin"
                                type="password"
                                inputMode="numeric"
                                required
                                maxLength={4}
                                value={pin}
                                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                                placeholder="e.g. 1234"
                                className="h-12 w-full rounded-xl border border-border bg-card px-4 text-center font-mono text-xl font-bold tracking-[0.4em] text-foreground outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/30"
                            />
                            <p className="text-xs text-muted-foreground">
                                Required to send the order to kitchen or unlock the bill.
                            </p>
                        </div>
                    )}

                    {error && (
                        <div role="alert" className="flex items-center gap-2 rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-700">
                            <AlertCircle aria-hidden="true" className="size-4 shrink-0" />
                            <span>{error}</span>
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={isPending}
                        className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-bold text-brand-foreground shadow-md transition-transform active:scale-[0.98] disabled:opacity-60"
                    >
                        <Crown aria-hidden="true" className="size-4" />
                        <span>{isPending ? 'Activating Host Mode…' : 'Turn on Host Mode'}</span>
                    </button>
                </form>
            )}
        </BottomSheet>
    );
}
