'use client';

import React, { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import {
    Sparkles,
    LogOut,
    UtensilsCrossed,
    QrCode,
    ExternalLink,
    Copy,
    Check,
    Clock,
    Flame,
    Coffee,
    Pizza,
    ChevronDown,
    Trash2,
    Search,
    ShieldCheck,
    Wifi,
    X,
    LayoutGrid,
    ChefHat,
    Store,
    AlertTriangle,
    RefreshCw,
    DatabaseZap,
    RotateCcw,
} from 'lucide-react';
import { Restaurant, StaffRole, TenantStatus, DishIncident } from '@/types/database';
import { CUISINE_PRESETS, CuisinePreset } from '@/lib/presets/cuisines';
import { getReadableForeground, sanitizeBrandColor } from '@/lib/brand';
import {
    cloneRestaurantDemo,
    updateTenantStatus,
    deleteTenant,
    logoutSuperAdmin,
    CloneRestaurantInput,
} from '@/app/super-admin/actions';

export interface TenantStaffPin {
    id: string;
    role: StaffRole;
    pin: string;
    active: boolean;
}

export interface GlobalDishIncident extends DishIncident {
    restaurants?: { name: string; slug: string } | null;
}

interface SuperAdminDashboardProps {
    initialRestaurants: Restaurant[];
    staffPins?: Record<string, TenantStaffPin[]>;
    globalIncidents?: GlobalDishIncident[];
    loadError?: string | null;
}

const PRESET_ICONS = {
    'north-indian': Flame,
    'cafe-bakery': Coffee,
    'fast-food-qsr': Pizza,
};

const COLOR_PALETTE = [
    { label: 'Amber Orange', hex: '#EA580C' },
    { label: 'Crimson Red', hex: '#DC2626' },
    { label: 'Emerald Green', hex: '#059669' },
    { label: 'Royal Indigo', hex: '#4F46E5' },
    { label: 'Sunset Amber', hex: '#D97706' },
    { label: 'Rose Pink', hex: '#E11D48' },
];

const STATUS_STYLES: Record<TenantStatus, { dot: string; select: string; label: string }> = {
    DEMO: { dot: 'bg-amber-400', select: 'bg-amber-950/50 text-amber-300 border-amber-800/80', label: 'Demo' },
    TRIAL: { dot: 'bg-sky-400', select: 'bg-sky-950/50 text-sky-300 border-sky-800/80', label: 'Trial' },
    ACTIVE: { dot: 'bg-emerald-400', select: 'bg-emerald-950/50 text-emerald-300 border-emerald-800/80', label: 'Active' },
    PAUSED: { dot: 'bg-zinc-400', select: 'bg-zinc-800 text-zinc-300 border-zinc-700', label: 'Paused' },
};

const PIN_ROLES: { role: StaffRole; label: string }[] = [
    { role: 'OWNER', label: 'Owner' },
    { role: 'WAITER', label: 'Waiter' },
    { role: 'KITCHEN', label: 'Kitchen' },
];

const FOCUS =
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-400';
const FIELD_LABEL = 'block text-xs font-semibold text-zinc-300 mb-1.5';
const FIELD_INPUT = `min-h-11 w-full px-3.5 py-2.5 bg-zinc-950 border border-zinc-700 rounded-lg text-sm text-white placeholder:text-zinc-500 ${FOCUS}`;

function slugify(value: string): string {
    return value
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

export function SuperAdminDashboard({
    initialRestaurants,
    staffPins = {},
    globalIncidents = [],
    loadError = null,
}: SuperAdminDashboardProps) {
    const router = useRouter();
    const [restaurants, setRestaurants] = useState<Restaurant[]>(initialRestaurants);
    // Captured once so demo-expiry math stays stable across re-renders
    const [now] = useState(() => Date.now());
    const [searchQuery, setSearchQuery] = useState('');
    const [filterStatus, setFilterStatus] = useState<string>('ALL');

    // Cloner Form State
    const [name, setName] = useState('');
    const [slug, setSlug] = useState('');
    const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
    const [primaryColor, setPrimaryColor] = useState('#EA580C');
    const [cuisinePreset, setCuisinePreset] = useState<CuisinePreset['id']>('north-indian');
    const [tableCount, setTableCount] = useState<number>(8);
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [logoUrl, setLogoUrl] = useState('');
    const [wifiSsid, setWifiSsid] = useState('');
    const [wifiPassword, setWifiPassword] = useState('');
    const [upiId, setUpiId] = useState('');
    const [googleReviewUrl, setGoogleReviewUrl] = useState('');

    // Feedback States
    const [isCreating, startCreateTransition] = useTransition();
    const [isActionPending, startActionTransition] = useTransition();
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [directoryError, setDirectoryError] = useState<string | null>(null);
    const [successTenant, setSuccessTenant] = useState<Restaurant | null>(null);

    // Active QR Modal
    const [qrModalTenant, setQrModalTenant] = useState<{
        restaurant: Restaurant;
        tableCode: string;
    } | null>(null);

    // Copy Feedback Map
    const [copiedKey, setCopiedKey] = useState<string | null>(null);

    // Close the QR modal with Escape
    useEffect(() => {
        if (!qrModalTenant) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setQrModalTenant(null);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [qrModalTenant]);

    // Handle Name to Slug auto-generation
    const handleNameChange = (val: string) => {
        setName(val);
        if (!slugManuallyEdited) {
            setSlug(slugify(val));
        }
    };

    const handleCopy = (text: string, key: string) => {
        if (typeof window === 'undefined') return;
        const fullUrl = text.startsWith('http') ? text : `${window.location.origin}${text}`;
        navigator.clipboard.writeText(fullUrl);
        setCopiedKey(key);
        setTimeout(() => setCopiedKey(null), 2000);
    };

    const handleCreateDemo = (e: React.FormEvent) => {
        e.preventDefault();
        setErrorMessage(null);
        setSuccessTenant(null);

        if (!name.trim()) {
            setErrorMessage('Please enter a restaurant name.');
            return;
        }

        const payload: CloneRestaurantInput = {
            name,
            slug: slug || name,
            primaryColor,
            cuisinePreset,
            tableCount,
            logoUrl: logoUrl || undefined,
            wifiSsid: wifiSsid || undefined,
            wifiPassword: wifiPassword || undefined,
            upiId: upiId || undefined,
            googleReviewUrl: googleReviewUrl || undefined,
        };

        startCreateTransition(async () => {
            const res = await cloneRestaurantDemo(payload);
            if (res.success && res.data?.restaurant) {
                setRestaurants((prev) => [res.data!.restaurant, ...prev]);
                setSuccessTenant(res.data.restaurant);
                // Reset form fields
                setName('');
                setSlug('');
                setSlugManuallyEdited(false);
                setLogoUrl('');
                setWifiSsid('');
                setWifiPassword('');
                setUpiId('');
                setGoogleReviewUrl('');
                router.refresh();
            } else {
                setErrorMessage(res.error || 'Failed to create restaurant demo.');
            }
        });
    };

    const handleStatusChange = (restaurantId: string, newStatus: TenantStatus) => {
        setDirectoryError(null);
        startActionTransition(async () => {
            const res = await updateTenantStatus(restaurantId, newStatus);
            if (res.success) {
                setRestaurants((prev) =>
                    prev.map((r) => (r.id === restaurantId ? { ...r, status: newStatus } : r))
                );
            } else {
                setDirectoryError(res.error || 'Failed to update status');
            }
        });
    };

    const handleDelete = (restaurantId: string, restaurantName: string) => {
        if (!confirm(`Are you sure you want to permanently delete "${restaurantName}"? All categories, items, and tables will be wiped.`)) {
            return;
        }

        setDirectoryError(null);
        startActionTransition(async () => {
            const res = await deleteTenant(restaurantId);
            if (res.success) {
                setRestaurants((prev) => prev.filter((r) => r.id !== restaurantId));
                if (successTenant?.id === restaurantId) setSuccessTenant(null);
            } else {
                setDirectoryError(res.error || 'Failed to delete tenant');
            }
        });
    };

    const handleLogout = () => {
        startActionTransition(async () => {
            await logoutSuperAdmin();
            router.refresh();
        });
    };

    // Filtered Restaurants
    const filteredRestaurants = useMemo(() => {
        return restaurants.filter((r) => {
            const matchesSearch =
                r.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                r.slug.toLowerCase().includes(searchQuery.toLowerCase());
            const matchesStatus = filterStatus === 'ALL' || r.status === filterStatus;
            return matchesSearch && matchesStatus;
        });
    }, [restaurants, searchQuery, filterStatus]);

    // Metrics
    const metrics = useMemo(() => {
        const total = restaurants.length;
        const demo = restaurants.filter((r) => r.status === 'DEMO').length;
        const active = restaurants.filter((r) => r.status === 'ACTIVE' || r.status === 'TRIAL').length;
        const paused = restaurants.filter((r) => r.status === 'PAUSED').length;
        return { total, demo, active, paused };
    }, [restaurants]);

    const getRemainingDays = (expiresAt: string | null) => {
        if (!expiresAt) return null;
        const diff = new Date(expiresAt).getTime() - now;
        return Math.ceil(diff / (1000 * 60 * 60 * 24));
    };

    // Live brand preview values
    const safeColor = sanitizeBrandColor(primaryColor);
    const onBrand = getReadableForeground(safeColor);
    const selectedPreset = CUISINE_PRESETS[cuisinePreset];
    const previewName = name.trim() || 'Your Restaurant';
    const previewSlug = slug || slugify(name) || 'your-restaurant';

    const totalWastage = useMemo(() => {
        return globalIncidents.reduce((sum, inc) => sum + Number(inc.wastage_cost || 0), 0);
    }, [globalIncidents]);

    const kpis: { label: string; value: number; dot: string; hint: string }[] = [
        { label: 'Total Tenants', value: metrics.total, dot: 'bg-zinc-300', hint: 'All restaurants provisioned' },
        { label: 'Live Demos', value: metrics.demo, dot: 'bg-amber-400', hint: 'Seven-day pitch tenants' },
        { label: 'Active / Trials', value: metrics.active, dot: 'bg-emerald-400', hint: 'Paying or on trial' },
        { label: 'Paused', value: metrics.paused, dot: 'bg-zinc-500', hint: 'Guest and staff access off' },
        {
            label: 'Dish Incidents',
            value: globalIncidents.length,
            dot: 'bg-rose-400',
            hint: `₹${totalWastage.toLocaleString('en-IN')} wastage across tenants`,
        },
    ];

    return (
        <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col font-sans selection:bg-orange-500 selection:text-zinc-950">
            {/* Top Navigation */}
            <header className="sticky top-0 z-30 bg-zinc-950/95 border-b border-zinc-800 backdrop-blur-md px-4 lg:px-8 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-orange-500 text-zinc-950 flex items-center justify-center shrink-0">
                        <UtensilsCrossed className="w-5 h-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <h1 className="text-base font-bold text-white tracking-tight">DineOS</h1>
                            <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-200 border border-zinc-700">
                                Super Admin
                            </span>
                        </div>
                        <p className="text-xs text-zinc-400 truncate">Tenant control room and pitch engine</p>
                    </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                    <div className="hidden sm:flex items-center gap-2 text-xs text-zinc-300 px-3 min-h-11">
                        <ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                        <span>Master session active</span>
                    </div>
                    <button
                        onClick={handleLogout}
                        disabled={isActionPending}
                        className={`min-h-11 inline-flex items-center gap-2 px-3.5 rounded-lg text-sm font-medium text-zinc-200 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 transition cursor-pointer disabled:opacity-50 ${FOCUS}`}
                    >
                        <LogOut className="w-4 h-4" aria-hidden="true" />
                        <span>Sign out</span>
                    </button>
                </div>
            </header>

            <main className="flex-1 max-w-7xl w-full mx-auto px-4 lg:px-8 py-6 space-y-8">
                {/* Database unreachable / load error */}
                {loadError && (
                    <div
                        role="alert"
                        className="flex flex-col sm:flex-row sm:items-center gap-3 p-4 rounded-xl bg-red-950/40 border border-red-800/70"
                    >
                        <DatabaseZap className="w-5 h-5 text-red-300 shrink-0" aria-hidden="true" />
                        <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold text-red-100">{loadError}</p>
                            <p className="text-xs text-red-200/80 mt-0.5">
                                Tenant data below may be missing. Resume the project in the Supabase dashboard, then retry.
                            </p>
                        </div>
                        <button
                            onClick={() => router.refresh()}
                            className={`min-h-11 inline-flex items-center justify-center gap-2 px-4 rounded-lg text-sm font-semibold bg-red-900/60 hover:bg-red-900 text-red-50 border border-red-700 transition cursor-pointer ${FOCUS}`}
                        >
                            <RefreshCw className="w-4 h-4" aria-hidden="true" />
                            <span>Retry</span>
                        </button>
                    </div>
                )}

                {/* KPI Strip */}
                <section aria-label="Tenant metrics">
                    <dl className="grid grid-cols-2 lg:grid-cols-5 rounded-xl border border-zinc-800 bg-zinc-900 overflow-hidden divide-zinc-800 divide-y lg:divide-y-0 lg:divide-x [&>*:nth-child(odd)]:max-lg:border-r [&>*:nth-child(odd)]:max-lg:border-zinc-800 [&>*:last-child]:max-lg:col-span-2 [&>*:last-child]:max-lg:border-r-0">
                        {kpis.map((kpi) => (
                            <div key={kpi.label} className="px-4 py-4 lg:px-5">
                                <dt className="flex items-center gap-2 text-xs font-medium text-zinc-300">
                                    <span className={`w-2 h-2 rounded-full ${kpi.dot}`} aria-hidden="true" />
                                    {kpi.label}
                                </dt>
                                <dd className="mt-1.5 text-3xl font-mono font-semibold tabular-nums text-white">
                                    {kpi.value}
                                </dd>
                                <p className="mt-0.5 text-xs text-zinc-400">{kpi.hint}</p>
                            </div>
                        ))}
                    </dl>
                </section>

                {/* 2-Minute Pitch Cloner Card */}
                <section
                    aria-labelledby="cloner-heading"
                    className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden"
                >
                    <div className="px-5 lg:px-7 pt-5 lg:pt-6 pb-4 border-b border-zinc-800 flex flex-col sm:flex-row sm:items-end justify-between gap-2">
                        <div>
                            <h2 id="cloner-heading" className="text-xl font-bold text-white tracking-tight">
                                2-Minute Pitch Cloner
                            </h2>
                            <p className="text-sm text-zinc-300 mt-1 max-w-2xl">
                                Name the restaurant, pick a cuisine and a brand color. DineOS seeds the menu with photos,
                                kitchen stations, tables and staff PINs, ready to scan.
                            </p>
                        </div>
                    </div>

                    {/* Success Banner */}
                    {successTenant && (
                        <div
                            role="status"
                            className="mx-5 lg:mx-7 mt-5 p-4 bg-emerald-950/40 border border-emerald-700/60 rounded-lg text-emerald-100 animate-fadeIn flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                            <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                    <Check className="w-4 h-4 text-emerald-300" aria-hidden="true" />
                                    <h3 className="font-semibold text-white text-sm">
                                        Demo provisioned: {successTenant.name}
                                    </h3>
                                </div>
                                <p className="text-xs text-emerald-200 mt-1 font-mono truncate">
                                    /r/{successTenant.slug}/t/T1
                                </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    onClick={() => setQrModalTenant({ restaurant: successTenant, tableCode: 'T1' })}
                                    className={`min-h-11 inline-flex items-center gap-2 px-4 rounded-lg text-sm font-semibold bg-emerald-500 hover:bg-emerald-400 text-zinc-950 transition cursor-pointer ${FOCUS}`}
                                >
                                    <QrCode className="w-4 h-4" aria-hidden="true" />
                                    <span>Show Table 1 QR</span>
                                </button>
                                <button
                                    onClick={() => setSuccessTenant(null)}
                                    aria-label="Dismiss"
                                    className={`min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg text-emerald-200 hover:text-white hover:bg-emerald-900/50 transition cursor-pointer ${FOCUS}`}
                                >
                                    <X className="w-4 h-4" aria-hidden="true" />
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Error Banner */}
                    {errorMessage && (
                        <div
                            role="alert"
                            className="mx-5 lg:mx-7 mt-5 p-3.5 bg-red-950/40 border border-red-800/70 rounded-lg text-red-100 text-sm flex items-center justify-between gap-3"
                        >
                            <div className="flex items-center gap-2 min-w-0">
                                <AlertTriangle className="w-4 h-4 text-red-300 shrink-0" aria-hidden="true" />
                                <span>{errorMessage}</span>
                            </div>
                            <button
                                onClick={() => setErrorMessage(null)}
                                aria-label="Dismiss error"
                                className={`min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg text-red-200 hover:text-white hover:bg-red-900/40 cursor-pointer shrink-0 ${FOCUS}`}
                            >
                                <X className="w-4 h-4" aria-hidden="true" />
                            </button>
                        </div>
                    )}

                    <form onSubmit={handleCreateDemo} className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px]">
                        {/* Left: Inputs */}
                        <div className="p-5 lg:p-7 space-y-6 lg:border-r border-zinc-800">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <div>
                                    <label htmlFor="sa-1" className={FIELD_LABEL}>
                                        Restaurant name
                                    </label>
                                    <input
                                        id="sa-1"
                                        type="text"
                                        required
                                        value={name}
                                        onChange={(e) => handleNameChange(e.target.value)}
                                        placeholder="e.g. Copper Chimney or Blue Tokai"
                                        className={FIELD_INPUT}
                                    />
                                </div>

                                <div>
                                    <label htmlFor="sa-2" className={FIELD_LABEL}>
                                        Tenant slug (URL path)
                                    </label>
                                    <div className="flex items-center rounded-lg bg-zinc-950 border border-zinc-700 overflow-hidden focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-orange-400">
                                        <span className="px-3 text-xs text-zinc-400 select-none bg-zinc-900 self-stretch flex items-center border-r border-zinc-800 font-mono">
                                            /r/
                                        </span>
                                        <input
                                            id="sa-2"
                                            type="text"
                                            required
                                            value={slug}
                                            onChange={(e) => {
                                                setSlug(e.target.value);
                                                setSlugManuallyEdited(true);
                                            }}
                                            placeholder="copper-chimney"
                                            className="min-h-11 w-full px-3 py-2 bg-transparent text-white placeholder:text-zinc-500 focus:outline-none text-sm font-mono"
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Cuisine presets */}
                            <fieldset>
                                <legend className={FIELD_LABEL}>Cuisine preset and menu template</legend>
                                <div role="radiogroup" aria-label="Cuisine preset" className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                    {(Object.keys(CUISINE_PRESETS) as CuisinePreset['id'][]).map((presetId) => {
                                        const preset = CUISINE_PRESETS[presetId];
                                        const IconComponent = PRESET_ICONS[presetId] || UtensilsCrossed;
                                        const isSelected = cuisinePreset === presetId;

                                        return (
                                            <button
                                                key={presetId}
                                                type="button"
                                                role="radio"
                                                aria-checked={isSelected}
                                                onClick={() => setCuisinePreset(presetId)}
                                                className={`min-h-11 text-left p-4 rounded-lg border transition cursor-pointer flex flex-col gap-3 ${FOCUS} ${
                                                    isSelected
                                                        ? 'bg-orange-500/10 border-orange-500'
                                                        : 'bg-zinc-950 border-zinc-800 hover:border-zinc-600'
                                                }`}
                                            >
                                                <div className="flex items-center justify-between">
                                                    <span
                                                        className={`w-9 h-9 rounded-lg flex items-center justify-center ${
                                                            isSelected ? 'bg-orange-500 text-zinc-950' : 'bg-zinc-800 text-zinc-300'
                                                        }`}
                                                    >
                                                        <IconComponent className="w-5 h-5" aria-hidden="true" />
                                                    </span>
                                                    <span
                                                        className={`text-xs font-mono tabular-nums px-2 py-0.5 rounded-md ${
                                                            isSelected ? 'bg-orange-500/20 text-orange-200' : 'bg-zinc-800 text-zinc-300'
                                                        }`}
                                                    >
                                                        {preset.items.length} dishes
                                                    </span>
                                                </div>
                                                <div>
                                                    <h4 className="text-sm font-semibold text-white">{preset.label}</h4>
                                                    <p className="text-xs text-zinc-400 mt-1 line-clamp-2">
                                                        {preset.stations.join(' · ')}
                                                    </p>
                                                </div>
                                            </button>
                                        );
                                    })}
                                </div>
                            </fieldset>

                            {/* Table count */}
                            <div>
                                <div className="flex items-center justify-between mb-1.5">
                                    <label htmlFor="sa-4" className="text-xs font-semibold text-zinc-300">
                                        Tables
                                    </label>
                                    <span className="text-xs font-mono tabular-nums text-zinc-200">
                                        {tableCount} · T1 to T{tableCount}
                                    </span>
                                </div>
                                <input
                                    id="sa-4"
                                    type="range"
                                    min="1"
                                    max="30"
                                    value={tableCount}
                                    onChange={(e) => setTableCount(Number(e.target.value))}
                                    className={`min-h-11 w-full accent-orange-500 cursor-pointer ${FOCUS}`}
                                />
                            </div>

                            {/* Expandable Advanced Fields */}
                            <div className="border-t border-zinc-800 pt-3">
                                <button
                                    type="button"
                                    onClick={() => setShowAdvanced(!showAdvanced)}
                                    aria-expanded={showAdvanced}
                                    className={`min-h-11 flex items-center gap-2 text-sm font-medium text-zinc-300 hover:text-white transition cursor-pointer rounded-md ${FOCUS}`}
                                >
                                    <ChevronDown
                                        className={`w-4 h-4 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
                                        aria-hidden="true"
                                    />
                                    <span>Optional settings: Wi-Fi, UPI, reviews, logo</span>
                                </button>

                                {showAdvanced && (
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3 animate-fadeIn">
                                        <div>
                                            <label htmlFor="sa-5" className={FIELD_LABEL}>Logo URL</label>
                                            <input id="sa-5" type="url" value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} placeholder="https://example.com/logo.png" className={FIELD_INPUT} />
                                        </div>
                                        <div>
                                            <label htmlFor="sa-6" className={FIELD_LABEL}>UPI ID</label>
                                            <input id="sa-6" type="text" value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="copperchimney@okhdfcbank" className={`${FIELD_INPUT} font-mono`} />
                                        </div>
                                        <div>
                                            <label htmlFor="sa-7" className={FIELD_LABEL}>Wi-Fi SSID</label>
                                            <input id="sa-7" type="text" value={wifiSsid} onChange={(e) => setWifiSsid(e.target.value)} placeholder="CopperChimney_Guest" className={FIELD_INPUT} />
                                        </div>
                                        <div>
                                            <label htmlFor="sa-8" className={FIELD_LABEL}>Wi-Fi password</label>
                                            <input id="sa-8" type="text" value={wifiPassword} onChange={(e) => setWifiPassword(e.target.value)} placeholder="ButterChicken2026" className={`${FIELD_INPUT} font-mono`} />
                                        </div>
                                        <div className="md:col-span-2">
                                            <label htmlFor="sa-9" className={FIELD_LABEL}>Google review URL</label>
                                            <input id="sa-9" type="url" value={googleReviewUrl} onChange={(e) => setGoogleReviewUrl(e.target.value)} placeholder="https://g.page/r/example/review" className={FIELD_INPUT} />
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Right: Brand studio + submit */}
                        <div className="p-5 lg:p-7 bg-zinc-950/50 flex flex-col gap-5 border-t lg:border-t-0 border-zinc-800">
                            <div>
                                <label htmlFor="sa-3" className={FIELD_LABEL}>
                                    Brand color
                                </label>
                                <div className="flex items-center gap-2">
                                    <input
                                        id="sa-3"
                                        type="color"
                                        value={safeColor}
                                        onChange={(e) => setPrimaryColor(e.target.value)}
                                        aria-label="Pick brand color"
                                        className={`size-11 rounded-lg border border-zinc-700 bg-zinc-950 cursor-pointer p-0.5 ${FOCUS}`}
                                    />
                                    <input
                                        type="text"
                                        value={primaryColor}
                                        onChange={(e) => setPrimaryColor(e.target.value)}
                                        placeholder="#EA580C"
                                        aria-label="Brand color hex code"
                                        spellCheck={false}
                                        className={`${FIELD_INPUT} flex-1 font-mono uppercase`}
                                    />
                                </div>
                                <div className="flex flex-wrap items-center gap-1 mt-2">
                                    {COLOR_PALETTE.map((pal) => {
                                        const selected = safeColor.toLowerCase() === pal.hex.toLowerCase();
                                        return (
                                            <button
                                                key={pal.hex}
                                                type="button"
                                                onClick={() => setPrimaryColor(pal.hex)}
                                                className={`size-11 inline-flex items-center justify-center rounded-lg cursor-pointer ${FOCUS}`}
                                                title={pal.label}
                                                aria-label={`Use ${pal.label} (${pal.hex})`}
                                                aria-pressed={selected}
                                            >
                                                <span
                                                    className={`size-7 rounded-md border flex items-center justify-center ${
                                                        selected ? 'border-white ring-2 ring-white/40' : 'border-zinc-600'
                                                    }`}
                                                    style={{ backgroundColor: pal.hex, color: getReadableForeground(pal.hex) }}
                                                >
                                                    {selected && <Check className="w-4 h-4" aria-hidden="true" />}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            {/* Live preview */}
                            <div aria-label="Live brand preview" className="rounded-lg border border-zinc-800 bg-zinc-900 p-4 space-y-3">
                                <p className="text-xs font-medium text-zinc-300">Guest menu preview</p>
                                <div className="flex items-center gap-3">
                                    <span
                                        className="w-10 h-10 rounded-lg flex items-center justify-center text-base font-bold shrink-0"
                                        style={{ backgroundColor: safeColor, color: onBrand }}
                                    >
                                        {previewName.charAt(0).toUpperCase()}
                                    </span>
                                    <div className="min-w-0">
                                        <p className="text-sm font-semibold text-white truncate">{previewName}</p>
                                        <p className="text-xs text-zinc-400 truncate">
                                            {selectedPreset?.label ?? 'Menu'} · {tableCount} tables
                                        </p>
                                    </div>
                                </div>
                                <span
                                    className="inline-flex items-center justify-center min-h-11 px-5 rounded-full text-sm font-semibold"
                                    style={{ backgroundColor: safeColor, color: onBrand }}
                                >
                                    Add to Table Cart · ₹320
                                </span>
                                <p className="text-xs font-mono text-zinc-400 truncate">/r/{previewSlug}/t/T1</p>
                            </div>

                            {/* Seed summary */}
                            <ul className="text-xs text-zinc-300 space-y-1.5">
                                <li className="flex justify-between gap-2">
                                    <span>Menu items</span>
                                    <span className="font-mono tabular-nums text-white">{selectedPreset?.items.length ?? 0}</span>
                                </li>
                                <li className="flex justify-between gap-2">
                                    <span>Kitchen stations</span>
                                    <span className="font-mono tabular-nums text-white">{selectedPreset?.stations.length ?? 0}</span>
                                </li>
                                <li className="flex justify-between gap-2">
                                    <span>Staff PINs (Owner, Waiter, Kitchen)</span>
                                    <span className="font-mono tabular-nums text-white">1111 · 2222 · 3333</span>
                                </li>
                            </ul>

                            <button
                                type="submit"
                                disabled={isCreating}
                                className={`min-h-12 mt-auto flex items-center justify-center gap-2 px-5 py-3 rounded-lg font-semibold text-sm text-zinc-950 bg-orange-500 hover:bg-orange-400 active:scale-[0.99] transition disabled:opacity-60 disabled:pointer-events-none cursor-pointer ${FOCUS}`}
                            >
                                {isCreating ? (
                                    <>
                                        <span className="w-4 h-4 border-2 border-zinc-950/30 border-t-zinc-950 rounded-full animate-spin" aria-hidden="true" />
                                        <span>Provisioning tenant…</span>
                                    </>
                                ) : (
                                    <>
                                        <Sparkles className="w-4 h-4" aria-hidden="true" />
                                        <span>Generate live demo</span>
                                    </>
                                )}
                            </button>
                        </div>
                    </form>
                </section>

                {/* Active Tenants Directory */}
                <section aria-labelledby="tenants-heading" className="space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                        <div>
                            <h2 id="tenants-heading" className="text-xl font-bold text-white tracking-tight flex items-center gap-2">
                                Active Restaurant Tenants
                                <span className="text-sm font-mono tabular-nums font-medium px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-200">
                                    {filteredRestaurants.length}
                                </span>
                            </h2>
                            <p className="text-sm text-zinc-300 mt-1">
                                Status, staff PINs, and one-click launch for every surface.
                            </p>
                        </div>

                        <div className="flex items-center gap-2">
                            <div className="relative">
                                <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                                <input
                                    type="text"
                                    value={searchQuery}
                                    onChange={(e) => setSearchQuery(e.target.value)}
                                    placeholder="Search name or slug"
                                    aria-label="Filter tenants by name or slug"
                                    className={`min-h-11 w-full sm:w-56 pl-9 pr-3 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white placeholder:text-zinc-500 ${FOCUS}`}
                                />
                            </div>

                            <select
                                aria-label="Filter tenants by status"
                                value={filterStatus}
                                onChange={(e) => setFilterStatus(e.target.value)}
                                className={`min-h-11 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-zinc-200 px-3 cursor-pointer ${FOCUS}`}
                            >
                                <option value="ALL">All statuses</option>
                                <option value="DEMO">Demo</option>
                                <option value="ACTIVE">Active</option>
                                <option value="TRIAL">Trial</option>
                                <option value="PAUSED">Paused</option>
                            </select>
                        </div>
                    </div>

                    {directoryError && (
                        <div
                            role="alert"
                            className="p-3.5 bg-red-950/40 border border-red-800/70 rounded-lg text-red-100 text-sm flex items-center justify-between gap-3"
                        >
                            <div className="flex items-center gap-2 min-w-0">
                                <AlertTriangle className="w-4 h-4 text-red-300 shrink-0" aria-hidden="true" />
                                <span>{directoryError}</span>
                            </div>
                            <button
                                onClick={() => setDirectoryError(null)}
                                aria-label="Dismiss error"
                                className={`min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg text-red-200 hover:text-white hover:bg-red-900/40 cursor-pointer shrink-0 ${FOCUS}`}
                            >
                                <X className="w-4 h-4" aria-hidden="true" />
                            </button>
                        </div>
                    )}

                    {filteredRestaurants.length === 0 ? (
                        <div className="bg-zinc-900 border border-dashed border-zinc-700 rounded-xl p-12 text-center">
                            <Store className="w-8 h-8 mx-auto mb-3 text-zinc-400" aria-hidden="true" />
                            <p className="text-sm font-semibold text-white">
                                {loadError ? 'Tenants could not be loaded' : restaurants.length === 0 ? 'No tenants yet' : 'No tenants match your filter'}
                            </p>
                            <p className="text-sm text-zinc-300 mt-1">
                                {loadError
                                    ? 'Resolve the database connection above, then retry.'
                                    : restaurants.length === 0
                                      ? 'Use the 2-Minute Pitch Cloner above to create your first demo tenant.'
                                      : 'Clear the search or choose another status.'}
                            </p>
                        </div>
                    ) : (
                        <ul className="space-y-3">
                            {filteredRestaurants.map((restaurant) => {
                                const remainingDays = getRemainingDays(restaurant.demo_expires_at);
                                const tenantColor = sanitizeBrandColor(restaurant.primary_color);
                                const tenantPins = staffPins[restaurant.id] || [];
                                const statusStyle = STATUS_STYLES[restaurant.status];
                                const guestPath = `/r/${restaurant.slug}/t/T1`;

                                const launchers = [
                                    { key: 'floor', label: 'Floor Map', icon: LayoutGrid, path: `/staff/${restaurant.slug}/floor` },
                                    { key: 'kds', label: 'KDS', icon: ChefHat, path: `/staff/${restaurant.slug}/kds` },
                                    { key: 'admin', label: 'Owner Admin', icon: Store, path: `/admin/${restaurant.slug}` },
                                ];

                                return (
                                    <li
                                        key={restaurant.id}
                                        className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 lg:p-5 space-y-4 hover:border-zinc-700 transition-colors"
                                    >
                                        {/* Identity, status, delete */}
                                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                            <div className="flex items-center gap-3 min-w-0">
                                                <div
                                                    className="w-11 h-11 rounded-lg flex items-center justify-center font-bold text-base shrink-0 overflow-hidden"
                                                    style={{ backgroundColor: tenantColor, color: getReadableForeground(tenantColor) }}
                                                >
                                                    {restaurant.logo_url ? (
                                                        // eslint-disable-next-line @next/next/no-img-element
                                                        <img src={restaurant.logo_url} alt="" className="w-full h-full object-cover" />
                                                    ) : (
                                                        restaurant.name.charAt(0).toUpperCase()
                                                    )}
                                                </div>

                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-baseline gap-x-2">
                                                        <h3 className="text-base font-semibold text-white truncate">{restaurant.name}</h3>
                                                        <span className="text-xs font-mono text-zinc-400">/{restaurant.slug}</span>
                                                    </div>
                                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-400 mt-0.5">
                                                        <span className="capitalize">
                                                            {restaurant.cuisine_preset?.replace(/-/g, ' ') || 'Custom cuisine'}
                                                        </span>
                                                        <span aria-hidden="true">·</span>
                                                        <span className="tabular-nums">
                                                            Created{' '}
                                                            {new Date(restaurant.created_at).toLocaleDateString('en-IN', {
                                                                day: '2-digit',
                                                                month: 'short',
                                                                year: 'numeric',
                                                            })}
                                                        </span>
                                                        {restaurant.status === 'DEMO' && remainingDays !== null && (
                                                            <>
                                                                <span aria-hidden="true">·</span>
                                                                <span
                                                                    className={`inline-flex items-center gap-1 font-medium tabular-nums ${
                                                                        remainingDays > 2 ? 'text-amber-300' : 'text-red-300'
                                                                    }`}
                                                                >
                                                                    <Clock className="w-3 h-3" aria-hidden="true" />
                                                                    {remainingDays > 0 ? `${remainingDays}d demo left` : 'Demo expired'}
                                                                </span>
                                                            </>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-2 self-start sm:self-center">
                                                <div className="relative">
                                                    <span
                                                        className={`absolute left-3 top-1/2 -translate-y-1/2 w-2 h-2 rounded-full pointer-events-none ${statusStyle.dot}`}
                                                        aria-hidden="true"
                                                    />
                                                    <select
                                                        aria-label={`Status for ${restaurant.name}`}
                                                        value={restaurant.status}
                                                        disabled={isActionPending}
                                                        onChange={(e) =>
                                                            handleStatusChange(restaurant.id, e.target.value as TenantStatus)
                                                        }
                                                        className={`min-h-11 text-sm font-semibold pl-7 pr-3 rounded-lg border cursor-pointer disabled:opacity-60 ${FOCUS} ${statusStyle.select}`}
                                                    >
                                                        <option value="DEMO">Demo</option>
                                                        <option value="TRIAL">Trial</option>
                                                        <option value="ACTIVE">Active</option>
                                                        <option value="PAUSED">Paused</option>
                                                    </select>
                                                </div>

                                                <button
                                                    onClick={() => handleDelete(restaurant.id, restaurant.name)}
                                                    disabled={isActionPending}
                                                    className={`min-w-11 min-h-11 inline-flex items-center justify-center text-zinc-400 hover:text-red-300 hover:bg-red-950/40 rounded-lg transition cursor-pointer disabled:opacity-50 ${FOCUS}`}
                                                    title="Delete tenant"
                                                    aria-label={`Delete ${restaurant.name}`}
                                                >
                                                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                                                </button>
                                            </div>
                                        </div>

                                        {/* Staff PIN pills */}
                                        <div className="flex flex-wrap items-center gap-2" aria-label={`Staff PINs for ${restaurant.name}`}>
                                            {PIN_ROLES.map(({ role, label }) => {
                                                const entry = tenantPins.find((p) => p.role === role);
                                                return (
                                                    <span
                                                        key={role}
                                                        className={`inline-flex items-center gap-2 pl-3 pr-1.5 h-9 rounded-full border text-xs ${
                                                            entry && !entry.active
                                                                ? 'bg-zinc-950 border-zinc-800 text-zinc-500'
                                                                : 'bg-zinc-950 border-zinc-700 text-zinc-300'
                                                        }`}
                                                    >
                                                        <span className="font-medium">{label}</span>
                                                        <span
                                                            className={`font-mono tabular-nums tracking-[0.15em] px-2 py-0.5 rounded-full text-sm font-semibold ${
                                                                entry
                                                                    ? entry.active
                                                                        ? 'bg-zinc-800 text-white'
                                                                        : 'bg-zinc-900 text-zinc-500 line-through'
                                                                    : 'bg-zinc-900 text-zinc-500'
                                                            }`}
                                                        >
                                                            {entry ? entry.pin : '····'}
                                                        </span>
                                                    </span>
                                                );
                                            })}
                                        </div>

                                        {/* Surface launchers */}
                                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
                                            <button
                                                onClick={() => setQrModalTenant({ restaurant, tableCode: 'T1' })}
                                                className={`min-h-11 inline-flex items-center justify-center gap-2 px-3 rounded-lg text-sm font-semibold bg-orange-500 hover:bg-orange-400 text-zinc-950 transition cursor-pointer ${FOCUS}`}
                                            >
                                                <QrCode className="w-4 h-4" aria-hidden="true" />
                                                <span>Guest QR</span>
                                            </button>

                                            {launchers.map((l) => {
                                                const Icon = l.icon;
                                                const key = `${l.key}-${restaurant.id}`;
                                                return (
                                                    <div key={l.key} className="flex rounded-lg border border-zinc-700 bg-zinc-950 overflow-hidden">
                                                        <a
                                                            href={l.path}
                                                            target="_blank"
                                                            rel="noreferrer"
                                                            className={`min-h-11 flex-1 inline-flex items-center justify-center gap-2 px-2 text-sm font-medium text-zinc-100 hover:bg-zinc-800 transition ${FOCUS}`}
                                                        >
                                                            <Icon className="w-4 h-4 text-zinc-300" aria-hidden="true" />
                                                            <span>{l.label}</span>
                                                            <ExternalLink className="w-3 h-3 text-zinc-400" aria-hidden="true" />
                                                        </a>
                                                        <button
                                                            onClick={() => handleCopy(l.path, key)}
                                                            className={`min-w-11 min-h-11 inline-flex items-center justify-center border-l border-zinc-700 text-zinc-300 hover:text-white hover:bg-zinc-800 transition cursor-pointer ${FOCUS}`}
                                                            aria-label={`Copy ${l.label} link for ${restaurant.name}`}
                                                            title="Copy link"
                                                        >
                                                            {copiedKey === key ? (
                                                                <Check className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                                                            ) : (
                                                                <Copy className="w-4 h-4" aria-hidden="true" />
                                                            )}
                                                        </button>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                        <p className="sr-only">Guest link: {guestPath}</p>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>

                {/* Global Dish Incidents & Replacements Audit Feed */}
                <section aria-labelledby="global-incidents-heading" className="space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
                        <div>
                            <h2 id="global-incidents-heading" className="text-xl font-bold text-white tracking-tight flex items-center gap-2">
                                <RotateCcw className="w-5 h-5 text-rose-400" aria-hidden="true" />
                                <span>Global Dish Incidents &amp; Replacements</span>
                                <span className="text-sm font-mono tabular-nums font-medium px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-200">
                                    {globalIncidents.length}
                                </span>
                            </h2>
                            <p className="text-sm text-zinc-400 mt-1">
                                Cross-tenant audit stream of kitchen remakes, dish replacements, and wastage cost.
                            </p>
                        </div>
                        <div className="text-sm font-mono tabular-nums text-rose-300 font-semibold">
                            Total Wastage: ₹{totalWastage.toLocaleString('en-IN')}
                        </div>
                    </div>

                    {globalIncidents.length === 0 ? (
                        <div className="bg-zinc-900 border border-dashed border-zinc-700 rounded-xl p-10 text-center space-y-2">
                            <ShieldCheck className="w-7 h-7 mx-auto text-emerald-400" aria-hidden="true" />
                            <p className="text-sm font-semibold text-white">No incidents across tenants</p>
                            <p className="text-sm text-zinc-300">Remakes, replacements and voids from any restaurant show up here.</p>
                        </div>
                    ) : (
                        <>
                        <ul className="md:hidden space-y-3">
                            {globalIncidents.slice(0, 30).map((inc) => (
                                <li key={inc.id} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2.5">
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0">
                                            <p className="font-semibold text-white truncate">{inc.restaurants?.name || 'Tenant'}</p>
                                            <p className="text-xs text-zinc-400 font-mono">
                                                /{inc.restaurants?.slug || '—'} · {inc.table_code}
                                            </p>
                                        </div>
                                        <span className="font-mono tabular-nums font-semibold text-rose-300 shrink-0">
                                            ₹{Number(inc.wastage_cost || 0).toLocaleString('en-IN')}
                                        </span>
                                    </div>
                                    <p className="text-zinc-100">
                                        <span className="font-mono tabular-nums">{inc.quantity_affected}×</span> {inc.original_dish}
                                        <span className="text-zinc-400">
                                            {' '}→ {inc.resolution === 'VOID_ONLY' ? 'Voided' : inc.replacement_dish || inc.original_dish}
                                        </span>
                                    </p>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="px-2 py-0.5 rounded text-xs font-semibold bg-rose-950/70 text-rose-200 border border-rose-800/70">
                                            {inc.reason}
                                        </span>
                                        <span
                                            className={`px-2 py-0.5 rounded text-xs font-semibold ${
                                                inc.status === 'RESOLVED'
                                                    ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-800/70'
                                                    : 'bg-amber-950/60 text-amber-300 border border-amber-800/70'
                                            }`}
                                        >
                                            {inc.status === 'RESOLVED' ? 'Resolved' : 'Open'}
                                        </span>
                                    </div>
                                </li>
                            ))}
                        </ul>
                        <div className="hidden md:block bg-zinc-900 border border-zinc-800 rounded-xl overflow-x-auto">
                            <table className="w-full text-left text-sm">
                                <thead>
                                    <tr className="border-b border-zinc-800 text-zinc-400 text-xs bg-zinc-950/60">
                                        <th scope="col" className="py-3 px-4 font-semibold">Restaurant &amp; Table</th>
                                        <th scope="col" className="py-3 px-4 font-semibold">Original → Replacement</th>
                                        <th scope="col" className="py-3 px-4 font-semibold">Reason</th>
                                        <th scope="col" className="py-3 px-4 font-semibold">Staff</th>
                                        <th scope="col" className="py-3 px-4 font-semibold text-right">Wastage</th>
                                        <th scope="col" className="py-3 px-4 font-semibold">Status</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-zinc-800">
                                    {globalIncidents.slice(0, 30).map((inc) => (
                                        <tr key={inc.id} className="hover:bg-zinc-800/40">
                                            <td className="py-3 px-4 whitespace-nowrap">
                                                <div className="font-semibold text-white">
                                                    {inc.restaurants?.name || 'Tenant'}
                                                </div>
                                                <div className="text-xs text-zinc-400 font-mono tabular-nums">
                                                    /{inc.restaurants?.slug || '—'} · {inc.table_code}
                                                </div>
                                            </td>
                                            <td className="py-3 px-4">
                                                <div className="text-zinc-100 font-medium">
                                                    {inc.quantity_affected}× {inc.original_dish}
                                                </div>
                                                <div className="text-xs text-zinc-400">
                                                    → {inc.resolution === 'VOID_ONLY' ? 'Voided' : inc.replacement_dish || inc.original_dish}
                                                </div>
                                            </td>
                                            <td className="py-3 px-4">
                                                <span className="inline-block px-2 py-0.5 rounded text-xs font-semibold bg-rose-950/70 text-rose-200 border border-rose-800/70">
                                                    {inc.reason}
                                                </span>
                                                {inc.notes && <p className="text-xs text-zinc-400 mt-1">{inc.notes}</p>}
                                            </td>
                                            <td className="py-3 px-4 text-zinc-300 whitespace-nowrap">
                                                {inc.reported_by_staff || inc.reported_by}
                                            </td>
                                            <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-rose-300 whitespace-nowrap">
                                                ₹{Number(inc.wastage_cost || 0).toLocaleString('en-IN')}
                                            </td>
                                            <td className="py-3 px-4 whitespace-nowrap">
                                                <span
                                                    className={`px-2 py-0.5 rounded text-xs font-semibold ${
                                                        inc.status === 'RESOLVED'
                                                            ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-800/70'
                                                            : 'bg-amber-950/60 text-amber-300 border border-amber-800/70'
                                                    }`}
                                                >
                                                    {inc.status === 'RESOLVED' ? 'Resolved' : 'Open'}
                                                </span>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        </>
                    )}
                </section>
            </main>

            {/* QR Code Preview Modal */}
            {qrModalTenant && (
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-label={`Table ${qrModalTenant.tableCode} QR for ${qrModalTenant.restaurant.name}`}
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 animate-fadeIn"
                    onClick={(e) => {
                        if (e.target === e.currentTarget) setQrModalTenant(null);
                    }}
                >
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl max-w-sm w-full p-6 text-center space-y-4 shadow-2xl relative">
                        <button
                            onClick={() => setQrModalTenant(null)}
                            aria-label="Close QR preview"
                            className={`min-w-11 min-h-11 absolute top-2 right-2 inline-flex items-center justify-center text-zinc-300 hover:text-white rounded-lg cursor-pointer ${FOCUS}`}
                        >
                            <X className="w-5 h-5" aria-hidden="true" />
                        </button>

                        <div className="inline-flex p-3 rounded-xl bg-white">
                            <QRCodeSVG
                                value={
                                    typeof window !== 'undefined'
                                        ? `${window.location.origin}/r/${qrModalTenant.restaurant.slug}/t/${qrModalTenant.tableCode}`
                                        : `/r/${qrModalTenant.restaurant.slug}/t/${qrModalTenant.tableCode}`
                                }
                                size={220}
                                level="H"
                                includeMargin={false}
                            />
                        </div>

                        <div>
                            <h3 className="text-xl font-bold text-white">{qrModalTenant.restaurant.name}</h3>
                            <p className="text-sm font-mono text-zinc-300 mt-1">Table {qrModalTenant.tableCode}</p>
                            <p className="text-xs text-zinc-400 mt-2">
                                Scan with any phone camera to open the white-label guest menu.
                            </p>
                        </div>

                        {qrModalTenant.restaurant.wifi_ssid && (
                            <div className="p-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-300 flex items-center justify-center gap-2">
                                <Wifi className="w-3.5 h-3.5 text-zinc-400" aria-hidden="true" />
                                <span>
                                    SSID: <strong>{qrModalTenant.restaurant.wifi_ssid}</strong>
                                </span>
                                {qrModalTenant.restaurant.wifi_password && (
                                    <span>
                                        · Pass: <strong className="font-mono">{qrModalTenant.restaurant.wifi_password}</strong>
                                    </span>
                                )}
                            </div>
                        )}

                        <div className="flex items-center gap-2 pt-1">
                            <button
                                onClick={() =>
                                    handleCopy(
                                        `/r/${qrModalTenant.restaurant.slug}/t/${qrModalTenant.tableCode}`,
                                        'modal-qr'
                                    )
                                }
                                className={`min-h-11 flex-1 inline-flex items-center justify-center gap-2 px-3 rounded-lg text-sm font-medium bg-zinc-800 hover:bg-zinc-700 text-white transition cursor-pointer ${FOCUS}`}
                            >
                                {copiedKey === 'modal-qr' ? (
                                    <>
                                        <Check className="w-4 h-4 text-emerald-400" aria-hidden="true" />
                                        <span>Copied</span>
                                    </>
                                ) : (
                                    <>
                                        <Copy className="w-4 h-4" aria-hidden="true" />
                                        <span>Copy URL</span>
                                    </>
                                )}
                            </button>

                            <a
                                href={`/r/${qrModalTenant.restaurant.slug}/t/${qrModalTenant.tableCode}`}
                                target="_blank"
                                rel="noreferrer"
                                className={`min-h-11 flex-1 inline-flex items-center justify-center gap-2 px-3 rounded-lg text-sm font-semibold bg-orange-500 hover:bg-orange-400 text-zinc-950 transition ${FOCUS}`}
                            >
                                <ExternalLink className="w-4 h-4" aria-hidden="true" />
                                <span>Open menu</span>
                            </a>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
