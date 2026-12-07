'use client';

import React, { useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import {
    LayoutDashboard,
    UtensilsCrossed,
    QrCode,
    Settings,
    LogOut,
    ExternalLink,
    Copy,
    Check,
    Search,
    Plus,
    Trash2,
    Receipt,
    AlertCircle,
    CheckCircle2,
    Printer,
    Pencil,
    Wifi,
    Globe,
    ChefHat,
    MessageSquare,
    EyeOff,
    Eye,
    Star,
    X,
    KeyRound,
    Smartphone,
    AlertTriangle,
    RotateCcw,
} from 'lucide-react';
import {
    Restaurant,
    RestaurantTable,
    MenuCategory,
    MenuItem,
    KitchenStation,
    Payment,
    Order,
    Review,
    SpiceLevel,
    StaffRole,
    DishIncident,
} from '@/types/database';
import {
    toggleMenuItemAvailability,
    updateMenuItemPrice,
    createMenuItem,
    deleteMenuItem,
    updateRestaurantSettings,
    resolveDishIncident,
    logoutOwner,
    CreateMenuItemInput,
    UpdateRestaurantSettingsInput,
} from '@/app/admin/[slug]/actions';
import { getBrandCssVars, getReadableForeground, sanitizeBrandColor } from '@/lib/brand';

export interface OwnerStaffPin {
    id: string;
    name: string;
    role: StaffRole;
    pin: string;
    active: boolean;
}

interface OwnerAdminDashboardProps {
    restaurant: Restaurant;
    tables: RestaurantTable[];
    categories: MenuCategory[];
    stations: KitchenStation[];
    menuItems: MenuItem[];
    payments: Payment[];
    orders: Order[];
    reviews: Review[];
    incidents?: DishIncident[];
    adminName: string;
    staff?: OwnerStaffPin[];
}

type TabType = 'overview' | 'menu' | 'qrs' | 'incidents' | 'settings';

const TABS: { id: TabType; label: string; icon: typeof LayoutDashboard }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'menu', label: 'Menu Manager', icon: UtensilsCrossed },
    { id: 'qrs', label: 'Tables & QRs', icon: QrCode },
    { id: 'incidents', label: 'Incidents & Replacements', icon: AlertTriangle },
    { id: 'settings', label: 'Staff PINs & Settings', icon: Settings },
];

const FOCUS =
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-900';
const LABEL = 'block text-sm font-medium text-zinc-800 mb-1.5';
const INPUT = `min-h-11 w-full bg-white border border-zinc-300 rounded-lg px-3.5 py-2 text-sm text-zinc-900 placeholder:text-zinc-500 hover:border-zinc-400 ${FOCUS}`;

const ROLE_META: Record<StaffRole, { label: string; where: string; path: (slug: string) => string }> = {
    OWNER: { label: 'Owner', where: 'Owner Admin (this portal)', path: (slug) => `/admin/${slug}` },
    WAITER: { label: 'Waiter', where: 'Floor Map and approval queue', path: (slug) => `/staff/${slug}/floor` },
    KITCHEN: { label: 'Kitchen', where: 'Kitchen Display (KDS)', path: (slug) => `/staff/${slug}/kds` },
};
const ROLE_ORDER: StaffRole[] = ['OWNER', 'WAITER', 'KITCHEN'];

function DietMark({ isVeg }: { isVeg: boolean }) {
    return (
        <span
            role="img"
            aria-label={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
            title={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
            className={`inline-flex size-4 shrink-0 items-center justify-center rounded-[3px] border-2 ${
                isVeg ? 'border-emerald-700' : 'border-red-700'
            }`}
        >
            <span className={`size-2 rounded-full ${isVeg ? 'bg-emerald-700' : 'bg-red-700'}`} />
        </span>
    );
}

function Rating({ value }: { value: number }) {
    return (
        <span className="inline-flex items-center gap-0.5" role="img" aria-label={`${value} out of 5 stars`}>
            {[1, 2, 3, 4, 5].map((n) => (
                <Star
                    key={n}
                    className={`w-3.5 h-3.5 ${n <= value ? 'fill-amber-500 text-amber-500' : 'text-zinc-300'}`}
                    aria-hidden="true"
                />
            ))}
        </span>
    );
}

export function OwnerAdminDashboard({
    restaurant,
    tables,
    categories,
    stations,
    menuItems: initialMenuItems,
    payments,
    orders,
    reviews,
    incidents: initialIncidents = [],
    adminName,
    staff = [],
}: OwnerAdminDashboardProps) {
    const router = useRouter();
    const [activeTab, setActiveTab] = useState<TabType>('overview');
    const [menuItems, setMenuItems] = useState<MenuItem[]>(initialMenuItems);
    const [incidentsList, setIncidentsList] = useState<DishIncident[]>(initialIncidents);
    const [isPending, startTransition] = useTransition();
    const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    const [showPins, setShowPins] = useState(true);

    // Copied feedback helper
    const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
    const handleCopy = (text: string, id: string) => {
        navigator.clipboard.writeText(text);
        setCopiedUrl(id);
        setTimeout(() => setCopiedUrl(null), 2000);
    };

    // -------------------------------------------------------------------------
    // METRICS / KPI CALCULATIONS
    // -------------------------------------------------------------------------
    const today = new Date().toISOString().split('T')[0];
    const todayPaidPayments = useMemo(() => {
        return payments.filter(
            (p) => p.status === 'PAID' && p.created_at.startsWith(today)
        );
    }, [payments, today]);

    const todayRevenue = useMemo(() => {
        return todayPaidPayments.reduce((sum, p) => sum + Number(p.total_amount), 0);
    }, [todayPaidPayments]);

    const allPaidPayments = useMemo(() => {
        return payments.filter((p) => p.status === 'PAID');
    }, [payments]);

    const totalRevenueAllTime = useMemo(() => {
        return allPaidPayments.reduce((sum, p) => sum + Number(p.total_amount), 0);
    }, [allPaidPayments]);

    const validOrdersCount = useMemo(() => {
        return orders.filter((o) => o.status !== 'CANCELLED').length;
    }, [orders]);

    const averageRating = useMemo(() => {
        if (!reviews.length) return null;
        const total = reviews.reduce((sum, r) => sum + r.rating, 0);
        return (total / reviews.length).toFixed(1);
    }, [reviews]);

    const privateFeedbackCount = useMemo(() => {
        return reviews.filter((r) => r.rating <= 3).length;
    }, [reviews]);

    // -------------------------------------------------------------------------
    // MENU FILTER & EDIT STATES
    // -------------------------------------------------------------------------
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedCategoryFilter, setSelectedCategoryFilter] = useState<string>('ALL');
    const [vegOnlyFilter, setVegOnlyFilter] = useState(false);

    // Inline price editing
    const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
    const [tempPrice, setTempPrice] = useState<string>('');

    // Add Dish Modal
    const [isAddDishModalOpen, setIsAddDishModalOpen] = useState(false);
    const [newDishName, setNewDishName] = useState('');
    const [newDishDesc, setNewDishDesc] = useState('');
    const [newDishPrice, setNewDishPrice] = useState('');
    const [newDishCategory, setNewDishCategory] = useState(categories[0]?.id || '');
    const [newDishStation, setNewDishStation] = useState(stations[0]?.id || '');
    const [newDishIsVeg, setNewDishIsVeg] = useState(true);
    const [newDishSpice, setNewDishSpice] = useState<SpiceLevel>('NONE');
    const [newDishAllergens, setNewDishAllergens] = useState('');
    const [newDishImageUrl, setNewDishImageUrl] = useState('');

    // Close the dish modal with Escape
    useEffect(() => {
        if (!isAddDishModalOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setIsAddDishModalOpen(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isAddDishModalOpen]);

    // -------------------------------------------------------------------------
    // SETTINGS FORM STATE
    // -------------------------------------------------------------------------
    const [settingsForm, setSettingsForm] = useState<UpdateRestaurantSettingsInput>({
        name: restaurant.name,
        primaryColor: restaurant.primary_color || '#EA580C',
        taxPercentage: Number(restaurant.tax_percentage) || 5.0,
        wifiSsid: restaurant.wifi_ssid || '',
        wifiPassword: restaurant.wifi_password || '',
        upiId: restaurant.upi_id || '',
        googleReviewUrl: restaurant.google_review_url || '',
        logoUrl: restaurant.logo_url || '',
        coverImageUrl: restaurant.cover_image_url || '',
        enableHostMode: restaurant.enable_host_mode ?? true,
    });

    // -------------------------------------------------------------------------
    // HANDLERS
    // -------------------------------------------------------------------------
    const showNotice = (type: 'success' | 'error', text: string) => {
        setActionMessage({ type, text });
        setTimeout(() => setActionMessage(null), 4000);
    };

    // Toggle In Stock
    const handleToggleStock = (item: MenuItem) => {
        const nextState = !item.is_available;
        // Optimistic update
        setMenuItems((prev) =>
            prev.map((i) => (i.id === item.id ? { ...i, is_available: nextState } : i))
        );

        startTransition(async () => {
            const res = await toggleMenuItemAvailability(
                restaurant.slug,
                restaurant.id,
                item.id,
                nextState
            );
            if (!res.success) {
                // Revert
                setMenuItems((prev) =>
                    prev.map((i) => (i.id === item.id ? { ...i, is_available: !nextState } : i))
                );
                showNotice('error', res.error || 'Failed to update item availability.');
            } else {
                showNotice('success', `${item.name} marked ${nextState ? 'In Stock' : 'Sold Out'}.`);
            }
        });
    };

    // Save Price
    const handleSavePrice = (item: MenuItem) => {
        const num = parseFloat(tempPrice);
        if (isNaN(num) || num < 0) {
            showNotice('error', 'Please enter a valid price.');
            return;
        }

        const oldPrice = item.base_price;
        setMenuItems((prev) =>
            prev.map((i) => (i.id === item.id ? { ...i, base_price: num } : i))
        );
        setEditingPriceId(null);

        startTransition(async () => {
            const res = await updateMenuItemPrice(
                restaurant.slug,
                restaurant.id,
                item.id,
                num
            );
            if (!res.success) {
                setMenuItems((prev) =>
                    prev.map((i) => (i.id === item.id ? { ...i, base_price: oldPrice } : i))
                );
                showNotice('error', res.error || 'Failed to update price.');
            } else {
                showNotice('success', `Price updated to ₹${num} for ${item.name}.`);
            }
        });
    };

    // Add Dish
    const handleCreateDish = (e: React.FormEvent) => {
        e.preventDefault();
        const priceNum = parseFloat(newDishPrice);
        if (isNaN(priceNum) || priceNum < 0) {
            showNotice('error', 'Please enter a valid base price.');
            return;
        }

        const allergensList = newDishAllergens
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);

        const input: CreateMenuItemInput = {
            name: newDishName,
            description: newDishDesc,
            basePrice: priceNum,
            categoryId: newDishCategory,
            stationId: newDishStation || null,
            isVeg: newDishIsVeg,
            spice: newDishSpice,
            allergens: allergensList,
            imageUrl: newDishImageUrl || null,
        };

        startTransition(async () => {
            const res = await createMenuItem(restaurant.slug, restaurant.id, input);
            if (res.success && res.data?.item) {
                setMenuItems((prev) => [res.data!.item, ...prev]);
                setIsAddDishModalOpen(false);
                setNewDishName('');
                setNewDishDesc('');
                setNewDishPrice('');
                setNewDishImageUrl('');
                setNewDishAllergens('');
                showNotice('success', `Added "${input.name}" to menu.`);
            } else {
                showNotice('error', res.error || 'Failed to create menu item.');
            }
        });
    };

    // Delete Dish
    const handleDeleteDish = (item: MenuItem) => {
        if (!confirm(`Are you sure you want to delete "${item.name}" from your menu?`)) return;

        setMenuItems((prev) => prev.filter((i) => i.id !== item.id));

        startTransition(async () => {
            const res = await deleteMenuItem(restaurant.slug, restaurant.id, item.id);
            if (!res.success) {
                setMenuItems((prev) => [item, ...prev]);
                showNotice('error', res.error || 'Failed to delete dish.');
            } else {
                showNotice('success', `Deleted "${item.name}".`);
            }
        });
    };

    // Save Settings
    const handleSaveSettings = (e: React.FormEvent) => {
        e.preventDefault();
        startTransition(async () => {
            const res = await updateRestaurantSettings(
                restaurant.slug,
                restaurant.id,
                settingsForm
            );
            if (res.success) {
                showNotice('success', 'Restaurant settings saved successfully.');
            } else {
                showNotice('error', res.error || 'Failed to save settings.');
            }
        });
    };

    // Logout
    const handleLogout = () => {
        startTransition(async () => {
            await logoutOwner(restaurant.slug);
            router.refresh();
        });
    };

    // Filtered menu items
    const filteredMenuItems = useMemo(() => {
        return menuItems.filter((item) => {
            if (selectedCategoryFilter !== 'ALL' && item.category_id !== selectedCategoryFilter) {
                return false;
            }
            if (vegOnlyFilter && !item.is_veg) {
                return false;
            }
            if (searchQuery.trim()) {
                const q = searchQuery.toLowerCase();
                const matchName = item.name.toLowerCase().includes(q);
                const matchDesc = item.description?.toLowerCase().includes(q);
                if (!matchName && !matchDesc) return false;
            }
            return true;
        });
    }, [menuItems, selectedCategoryFilter, vegOnlyFilter, searchQuery]);

    // Current origin for QR codes
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://dineos.app';

    // Brand identity (saved color) and live settings preview (unsaved color)
    const brandVars = getBrandCssVars(restaurant.primary_color) as React.CSSProperties;
    const brandColor = sanitizeBrandColor(restaurant.primary_color);
    const brandOn = getReadableForeground(brandColor);
    const previewColor = sanitizeBrandColor(settingsForm.primaryColor);
    const previewOn = getReadableForeground(previewColor);

    const tabCounts: Partial<Record<TabType, number>> = {
        menu: menuItems.length,
        qrs: tables.length,
        incidents: incidentsList.length,
    };

    const handleResolveIncident = (incidentId: string) => {
        startTransition(async () => {
            const res = await resolveDishIncident(restaurant.slug, restaurant.id, incidentId);
            if (res.success) {
                setIncidentsList((prev) =>
                    prev.map((i) =>
                        i.id === incidentId
                            ? { ...i, status: 'RESOLVED', resolved_at: new Date().toISOString() }
                            : i
                    )
                );
                showNotice('success', 'Incident marked resolved.');
            } else {
                showNotice('error', res.error || 'Failed to update incident.');
            }
        });
    };

    const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const idx = TABS.findIndex((t) => t.id === activeTab);
        const next = (idx + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length;
        setActiveTab(TABS[next].id);
        document.getElementById(`owner-tab-${TABS[next].id}`)?.focus();
        e.preventDefault();
    };

    // Natural table order (T1, T2 ... T10) instead of text order (T1, T10, T2)
    const sortedTables = useMemo(
        () => [...tables].sort((a, b) => a.table_code.localeCompare(b.table_code, undefined, { numeric: true })),
        [tables]
    );

    // Staff cards grouped by role so a missing role still shows a placeholder
    const staffByRole = ROLE_ORDER.map((role) => ({
        role,
        users: staff.filter((s) => s.role === role),
    }));

    return (
        <div
            style={brandVars}
            className="min-h-screen bg-background text-foreground selection:bg-brand selection:text-brand-foreground pb-20 print:bg-white print:pb-0"
        >
            {/* Brand accent edge */}
            <div className="h-1 bg-brand print:hidden" aria-hidden="true" />

            {/* Header */}
            <header className="sticky top-0 z-40 bg-background/95 backdrop-blur border-b border-border print:hidden">
                <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                        <div
                            className="w-11 h-11 rounded-lg flex items-center justify-center font-bold text-lg shrink-0 overflow-hidden"
                            style={{ backgroundColor: brandColor, color: brandOn }}
                        >
                            {restaurant.logo_url ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={restaurant.logo_url} alt="" className="w-full h-full object-cover" />
                            ) : (
                                restaurant.name.charAt(0).toUpperCase()
                            )}
                        </div>
                        <div className="min-w-0">
                            <h1 className="font-bold text-lg text-zinc-900 tracking-tight leading-tight truncate">
                                {restaurant.name}
                            </h1>
                            <p className="text-xs text-zinc-600 truncate">
                                Owner portal · <span className="font-mono">/{restaurant.slug}</span> · signed in as {adminName}
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        <a
                            href={`/r/${restaurant.slug}/t/T1`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`min-h-11 hidden md:inline-flex items-center gap-2 px-3.5 rounded-lg bg-white hover:bg-zinc-50 text-sm font-medium text-zinc-800 border border-zinc-300 transition ${FOCUS}`}
                        >
                            <Smartphone className="w-4 h-4" aria-hidden="true" />
                            <span>Preview menu</span>
                        </a>

                        <a
                            href={`/staff/${restaurant.slug}/floor`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`min-h-11 hidden md:inline-flex items-center gap-2 px-3.5 rounded-lg bg-white hover:bg-zinc-50 text-sm font-medium text-zinc-800 border border-zinc-300 transition ${FOCUS}`}
                        >
                            <ChefHat className="w-4 h-4" aria-hidden="true" />
                            <span>Floor map</span>
                        </a>

                        <button
                            type="button"
                            onClick={handleLogout}
                            disabled={isPending}
                            className={`min-h-11 inline-flex items-center gap-2 px-3.5 rounded-lg bg-white hover:bg-zinc-50 text-sm font-medium text-zinc-800 border border-zinc-300 transition cursor-pointer disabled:opacity-60 ${FOCUS}`}
                        >
                            <LogOut className="w-4 h-4" aria-hidden="true" />
                            <span>Lock</span>
                        </button>
                    </div>
                </div>

                {/* Tab bar */}
                <div
                    role="tablist"
                    aria-label="Owner admin sections"
                    onKeyDown={handleTabKeyDown}
                    className="max-w-7xl mx-auto px-2 sm:px-6 lg:px-8 flex items-stretch gap-1 overflow-x-auto scrollbar-none"
                >
                    {TABS.map((tab) => {
                        const Icon = tab.icon;
                        const selected = activeTab === tab.id;
                        const count = tabCounts[tab.id];
                        return (
                            <button
                                key={tab.id}
                                id={`owner-tab-${tab.id}`}
                                type="button"
                                role="tab"
                                aria-selected={selected}
                                aria-controls={`owner-panel-${tab.id}`}
                                tabIndex={selected ? 0 : -1}
                                onClick={() => setActiveTab(tab.id)}
                                className={`min-h-12 relative inline-flex items-center gap-2 px-3.5 sm:px-4 text-sm whitespace-nowrap transition cursor-pointer border-b-[3px] ${FOCUS} ${
                                    selected
                                        ? 'border-brand font-semibold text-zinc-900'
                                        : 'border-transparent font-medium text-zinc-600 hover:text-zinc-900 hover:border-zinc-300'
                                }`}
                            >
                                <Icon className="w-4 h-4" aria-hidden="true" />
                                <span>{tab.label}</span>
                                {count !== undefined && (
                                    <span className="px-1.5 min-w-6 text-center rounded-md text-xs font-mono tabular-nums bg-zinc-100 text-zinc-700">
                                        {count}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            </header>

            {/* Notification Toast */}
            {actionMessage && (
                <div
                    role="status"
                    aria-live="polite"
                    className="fixed bottom-4 inset-x-4 sm:inset-x-auto sm:right-6 sm:max-w-sm z-50 animate-slideUp print:hidden"
                >
                    <div
                        className={`px-4 py-3 rounded-lg shadow-lg border flex items-center gap-2.5 text-sm font-medium ${
                            actionMessage.type === 'success'
                                ? 'bg-emerald-50 text-emerald-900 border-emerald-300'
                                : 'bg-red-50 text-red-900 border-red-300'
                        }`}
                    >
                        {actionMessage.type === 'success' ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                        ) : (
                            <AlertCircle className="w-4 h-4 text-red-700 shrink-0" aria-hidden="true" />
                        )}
                        <span>{actionMessage.text}</span>
                    </div>
                </div>
            )}

            {/* Main Content Area */}
            <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 print:pt-0">
                {/* -------------------------------------------------------------
                    TAB 1: OVERVIEW
                   ------------------------------------------------------------- */}
                {activeTab === 'overview' && (
                    <div
                        role="tabpanel"
                        id="owner-panel-overview"
                        aria-labelledby="owner-tab-overview"
                        className="space-y-6"
                    >
                        <dl className="grid grid-cols-2 lg:grid-cols-4 rounded-xl border border-border bg-card overflow-hidden divide-border divide-y lg:divide-y-0 lg:divide-x [&>*:nth-child(odd)]:max-lg:border-r [&>*:nth-child(odd)]:max-lg:border-border">
                            <div className="px-4 py-4 lg:px-5">
                                <dt className="text-xs font-medium text-zinc-600">Today&apos;s revenue</dt>
                                <dd className="mt-1.5 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-zinc-900">
                                    ₹{todayRevenue.toLocaleString('en-IN')}
                                </dd>
                                <p className="mt-0.5 text-xs text-zinc-600">
                                    {todayPaidPayments.length} paid bills settled today
                                </p>
                            </div>
                            <div className="px-4 py-4 lg:px-5">
                                <dt className="text-xs font-medium text-zinc-600">Total settled revenue</dt>
                                <dd className="mt-1.5 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-zinc-900">
                                    ₹{totalRevenueAllTime.toLocaleString('en-IN')}
                                </dd>
                                <p className="mt-0.5 text-xs text-zinc-600">
                                    Across {allPaidPayments.length} paid payments
                                </p>
                            </div>
                            <div className="px-4 py-4 lg:px-5">
                                <dt className="text-xs font-medium text-zinc-600">Total orders</dt>
                                <dd className="mt-1.5 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-zinc-900">
                                    {validOrdersCount}
                                </dd>
                                <p className="mt-0.5 text-xs text-zinc-600">Active and completed kitchen orders</p>
                            </div>
                            <div className="px-4 py-4 lg:px-5">
                                <dt className="text-xs font-medium text-zinc-600">Guest satisfaction</dt>
                                <dd className="mt-1.5 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-zinc-900 flex items-center gap-1.5">
                                    {averageRating ? (
                                        <>
                                            <span>{averageRating}</span>
                                            <Star className="w-5 h-5 fill-amber-500 text-amber-500" aria-label="out of 5 stars" />
                                        </>
                                    ) : (
                                        <span className="text-lg font-sans font-medium text-zinc-600">No ratings</span>
                                    )}
                                </dd>
                                <p className="mt-0.5 text-xs text-zinc-600">
                                    {reviews.length === 0 ? (
                                        'Ratings appear after guests pay'
                                    ) : privateFeedbackCount > 0 ? (
                                        <span className="text-red-800 font-medium">
                                            {privateFeedbackCount} private feedback {privateFeedbackCount === 1 ? 'item' : 'items'}
                                        </span>
                                    ) : (
                                        `${reviews.length} ${reviews.length === 1 ? 'review' : 'reviews'}, all 4 stars or higher`
                                    )}
                                </p>
                            </div>
                        </dl>

                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                            {/* Payments Ledger */}
                            <section className="p-5 rounded-xl bg-card border border-border space-y-4" aria-labelledby="ledger-heading">
                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                        <Receipt className="w-4 h-4 text-zinc-700" aria-hidden="true" />
                                        <h2 id="ledger-heading" className="font-semibold text-base text-zinc-900">
                                            Recent payments
                                        </h2>
                                    </div>
                                    <span className="text-xs text-zinc-600 font-mono tabular-nums">
                                        {payments.length} transactions
                                    </span>
                                </div>

                                {payments.length === 0 ? (
                                    <div className="p-8 text-center border border-dashed border-zinc-300 rounded-lg text-zinc-600 text-sm">
                                        No payments yet. They appear here as diners settle their bills.
                                    </div>
                                ) : (
                                    <div className="overflow-x-auto">
                                        <table className="w-full text-left text-sm">
                                            <thead>
                                                <tr className="border-b border-border text-zinc-600 text-xs">
                                                    <th scope="col" className="py-2 font-medium">Time</th>
                                                    <th scope="col" className="py-2 font-medium">Guest</th>
                                                    <th scope="col" className="py-2 font-medium">Method</th>
                                                    <th scope="col" className="py-2 font-medium">Status</th>
                                                    <th scope="col" className="py-2 font-medium text-right">Amount</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-border">
                                                {payments.slice(0, 10).map((p) => (
                                                    <tr key={p.id} className="hover:bg-zinc-50 transition">
                                                        <td className="py-3 pr-3 font-mono tabular-nums text-zinc-600 whitespace-nowrap">
                                                            {new Date(p.created_at).toLocaleTimeString('en-IN', {
                                                                hour: '2-digit',
                                                                minute: '2-digit',
                                                            })}
                                                        </td>
                                                        <td className="py-3 pr-3 font-medium text-zinc-900">
                                                            {p.paid_by_name || 'Guest'}
                                                        </td>
                                                        <td className="py-3 pr-3">
                                                            <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-zinc-100 text-zinc-700">
                                                                {p.method}
                                                            </span>
                                                        </td>
                                                        <td className="py-3 pr-3">
                                                            <span
                                                                className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                                                                    p.status === 'PAID'
                                                                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                                                        : 'bg-amber-50 text-amber-900 border border-amber-200'
                                                                }`}
                                                            >
                                                                {p.status}
                                                            </span>
                                                        </td>
                                                        <td className="py-3 text-right font-mono tabular-nums font-semibold text-zinc-900 whitespace-nowrap">
                                                            ₹{Number(p.total_amount).toLocaleString('en-IN')}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </section>

                            {/* Private Feedback & Google Review Funnel Inbox */}
                            <section className="p-5 rounded-xl bg-card border border-border space-y-4" aria-labelledby="feedback-heading">
                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                        <MessageSquare className="w-4 h-4 text-zinc-700" aria-hidden="true" />
                                        <h2 id="feedback-heading" className="font-semibold text-base text-zinc-900">
                                            Guest feedback and reviews
                                        </h2>
                                    </div>
                                    <span className="text-xs text-zinc-600 font-mono tabular-nums">
                                        {reviews.length} entries
                                    </span>
                                </div>

                                {reviews.length === 0 ? (
                                    <div className="p-8 text-center border border-dashed border-zinc-300 rounded-lg text-zinc-600 text-sm">
                                        No reviews yet. Guests who rate 4 or 5 stars go to Google Reviews; 1 to 3 star ratings land here privately.
                                    </div>
                                ) : (
                                    <ul className="space-y-3 max-h-[440px] overflow-y-auto pr-1">
                                        {reviews.map((rev) => {
                                            const isNegative = rev.rating <= 3;
                                            return (
                                                <li
                                                    key={rev.id}
                                                    className={`p-4 rounded-lg border ${
                                                        isNegative ? 'bg-red-50 border-red-200' : 'bg-zinc-50 border-border'
                                                    }`}
                                                >
                                                    <div className="flex items-start justify-between gap-2">
                                                        <div>
                                                            <div className="flex items-center gap-2">
                                                                <span className="font-semibold text-zinc-900 text-sm">
                                                                    {rev.guest_name || 'Anonymous guest'}
                                                                </span>
                                                                <Rating value={rev.rating} />
                                                            </div>
                                                            <span className="text-xs text-zinc-600">
                                                                {new Date(rev.created_at).toLocaleDateString('en-IN', {
                                                                    day: 'numeric',
                                                                    month: 'short',
                                                                    year: 'numeric',
                                                                    hour: '2-digit',
                                                                    minute: '2-digit',
                                                                })}
                                                            </span>
                                                        </div>

                                                        {rev.redirected_to_google ? (
                                                            <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-blue-50 text-blue-800 border border-blue-200 inline-flex items-center gap-1 shrink-0">
                                                                <Globe className="w-3 h-3" aria-hidden="true" />
                                                                <span>Sent to Google</span>
                                                            </span>
                                                        ) : (
                                                            <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-red-100 text-red-800 border border-red-200 inline-flex items-center gap-1 shrink-0">
                                                                <AlertCircle className="w-3 h-3" aria-hidden="true" />
                                                                <span>Private</span>
                                                            </span>
                                                        )}
                                                    </div>

                                                    {rev.comment ? (
                                                        <p className="mt-2 text-sm text-zinc-800">
                                                            &ldquo;{rev.comment}&rdquo;
                                                        </p>
                                                    ) : (
                                                        <p className="mt-1.5 text-xs text-zinc-600">
                                                            No written comment.
                                                        </p>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                            </section>
                        </div>
                    </div>
                )}

                {/* -------------------------------------------------------------
                    TAB 2: MENU MANAGER
                   ------------------------------------------------------------- */}
                {activeTab === 'menu' && (
                    <div
                        role="tabpanel"
                        id="owner-panel-menu"
                        aria-labelledby="owner-tab-menu"
                        className="space-y-5"
                    >
                        <div className="flex flex-col sm:flex-row items-start sm:items-end justify-between gap-3">
                            <div>
                                <h2 className="text-xl font-bold text-zinc-900 tracking-tight">Menu Manager</h2>
                                <p className="text-sm text-zinc-600 mt-0.5">
                                    Flip a dish out of stock in one tap, or tap a price to change it. Guests see changes live.
                                </p>
                            </div>

                            <button
                                type="button"
                                onClick={() => setIsAddDishModalOpen(true)}
                                className={`min-h-11 inline-flex items-center gap-2 px-5 rounded-lg bg-brand hover:opacity-90 text-brand-foreground font-semibold text-sm transition cursor-pointer ${FOCUS}`}
                            >
                                <Plus className="w-4 h-4" aria-hidden="true" />
                                <span>Add dish</span>
                            </button>
                        </div>

                        {/* Search & Filters */}
                        <div className="space-y-3">
                            <div className="flex flex-col sm:flex-row gap-3">
                                <div className="relative flex-1">
                                    <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" aria-hidden="true" />
                                    <input
                                        type="search"
                                        placeholder="Search dishes by name or description"
                                        aria-label="Search dish by name or description"
                                        value={searchQuery}
                                        onChange={(e) => setSearchQuery(e.target.value)}
                                        className={`${INPUT} pl-10`}
                                    />
                                </div>

                                <button
                                    type="button"
                                    onClick={() => setVegOnlyFilter(!vegOnlyFilter)}
                                    aria-pressed={vegOnlyFilter}
                                    className={`min-h-11 px-4 rounded-lg text-sm font-medium border transition inline-flex items-center justify-center gap-2 cursor-pointer ${FOCUS} ${
                                        vegOnlyFilter
                                            ? 'bg-emerald-50 border-emerald-700 text-emerald-900'
                                            : 'bg-white border-zinc-300 text-zinc-700 hover:border-zinc-400'
                                    }`}
                                >
                                    <DietMark isVeg />
                                    <span>Pure veg only</span>
                                </button>
                            </div>

                            {/* Category Filter Pills */}
                            <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none" role="group" aria-label="Filter by category">
                                {[{ id: 'ALL', name: 'All dishes', count: menuItems.length }, ...categories.map((cat) => ({
                                    id: cat.id,
                                    name: cat.name,
                                    count: menuItems.filter((i) => i.category_id === cat.id).length,
                                }))].map((pill) => {
                                    const selected = selectedCategoryFilter === pill.id;
                                    return (
                                        <button
                                            key={pill.id}
                                            type="button"
                                            aria-pressed={selected}
                                            onClick={() => setSelectedCategoryFilter(pill.id)}
                                            className={`min-h-11 px-4 rounded-full text-sm whitespace-nowrap transition cursor-pointer border inline-flex items-center gap-2 ${FOCUS} ${
                                                selected
                                                    ? 'bg-zinc-900 border-zinc-900 text-white font-semibold'
                                                    : 'bg-white border-zinc-300 text-zinc-700 font-medium hover:border-zinc-500'
                                            }`}
                                        >
                                            <span>{pill.name}</span>
                                            <span className={`font-mono tabular-nums text-xs ${selected ? 'text-zinc-300' : 'text-zinc-500'}`}>
                                                {pill.count}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Dish List */}
                        {filteredMenuItems.length === 0 ? (
                            <div className="p-12 text-center border border-dashed border-zinc-300 rounded-xl text-zinc-600 text-sm space-y-1.5">
                                <p className="font-semibold text-zinc-800">No dishes match your filter.</p>
                                <p>Clear the search or pick another category.</p>
                            </div>
                        ) : (
                            <ul className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                                {filteredMenuItems.map((item) => {
                                    const cat = categories.find((c) => c.id === item.category_id);
                                    const station = stations.find((s) => s.id === item.station_id);
                                    const isEditingPrice = editingPriceId === item.id;

                                    return (
                                        <li
                                            key={item.id}
                                            className={`p-4 rounded-xl border flex flex-col gap-3 transition ${
                                                item.is_available ? 'bg-card border-border' : 'bg-zinc-50 border-zinc-300'
                                            }`}
                                        >
                                            <div className="flex items-start gap-3">
                                                <div className="w-16 h-16 rounded-lg bg-zinc-100 border border-border overflow-hidden shrink-0 flex items-center justify-center">
                                                    {item.image_url ? (
                                                        // eslint-disable-next-line @next/next/no-img-element
                                                        <img
                                                            src={item.image_url}
                                                            alt=""
                                                            loading="lazy"
                                                            className={`w-full h-full object-cover ${item.is_available ? '' : 'grayscale opacity-60'}`}
                                                        />
                                                    ) : (
                                                        <UtensilsCrossed className="w-5 h-5 text-zinc-400" aria-hidden="true" />
                                                    )}
                                                </div>

                                                <div className="min-w-0 flex-1 space-y-1">
                                                    <div className="flex items-center gap-2">
                                                        <DietMark isVeg={item.is_veg} />
                                                        <h3
                                                            className={`font-semibold text-sm leading-snug ${
                                                                item.is_available ? 'text-zinc-900' : 'text-zinc-600'
                                                            }`}
                                                        >
                                                            {item.name}
                                                        </h3>
                                                    </div>

                                                    {item.description && (
                                                        <p className="text-xs text-zinc-600 line-clamp-2">{item.description}</p>
                                                    )}

                                                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs">
                                                        {cat && (
                                                            <span className="px-2 py-0.5 rounded-md bg-zinc-100 text-zinc-700">
                                                                {cat.name}
                                                            </span>
                                                        )}
                                                        {station && (
                                                            <span className="px-2 py-0.5 rounded-md bg-blue-50 text-blue-800 border border-blue-200">
                                                                {station.name}
                                                            </span>
                                                        )}
                                                        {item.spice !== 'NONE' && (
                                                            <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-200">
                                                                {item.spice.charAt(0) + item.spice.slice(1).toLowerCase()}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            {/* Bottom controls: price, availability switch, delete */}
                                            <div className="pt-3 border-t border-border flex flex-wrap items-center justify-between gap-2">
                                                {isEditingPrice ? (
                                                    <div className="flex items-center gap-1">
                                                        <span className="text-zinc-600 text-sm font-mono">₹</span>
                                                        <input
                                                            type="number"
                                                            value={tempPrice}
                                                            onChange={(e) => setTempPrice(e.target.value)}
                                                            onKeyDown={(e) => {
                                                                if (e.key === 'Enter') {
                                                                    e.preventDefault();
                                                                    handleSavePrice(item);
                                                                } else if (e.key === 'Escape') {
                                                                    setEditingPriceId(null);
                                                                }
                                                            }}
                                                            aria-label={`New price for ${item.name}`}
                                                            className={`min-h-11 w-24 bg-white border border-zinc-400 rounded-lg px-2.5 text-sm text-zinc-900 font-mono tabular-nums ${FOCUS}`}
                                                            autoFocus
                                                        />
                                                        <button
                                                            type="button"
                                                            onClick={() => handleSavePrice(item)}
                                                            aria-label="Save price"
                                                            className={`min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg bg-brand text-brand-foreground hover:opacity-90 transition cursor-pointer ${FOCUS}`}
                                                        >
                                                            <Check className="w-4 h-4" aria-hidden="true" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setEditingPriceId(null)}
                                                            aria-label="Cancel price edit"
                                                            className={`min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg bg-zinc-100 text-zinc-700 hover:bg-zinc-200 transition cursor-pointer ${FOCUS}`}
                                                        >
                                                            <X className="w-4 h-4" aria-hidden="true" />
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setEditingPriceId(item.id);
                                                            setTempPrice(String(item.base_price));
                                                        }}
                                                        className={`min-h-11 inline-flex items-center gap-2 px-3 rounded-lg hover:bg-zinc-100 text-base font-mono tabular-nums font-semibold text-zinc-900 transition cursor-pointer ${FOCUS}`}
                                                        title="Edit price"
                                                        aria-label={`Edit price for ${item.name}, currently ₹${item.base_price}`}
                                                    >
                                                        <span>₹{Number(item.base_price).toLocaleString('en-IN')}</span>
                                                        <Pencil className="w-3.5 h-3.5 text-zinc-500" aria-hidden="true" />
                                                    </button>
                                                )}

                                                <div className="flex items-center gap-1.5 ml-auto">
                                                    <button
                                                        type="button"
                                                        role="switch"
                                                        aria-checked={item.is_available}
                                                        aria-label={`${item.name} availability`}
                                                        disabled={isPending}
                                                        onClick={() => handleToggleStock(item)}
                                                        className={`min-h-11 inline-flex items-center gap-2.5 pl-2 pr-3 rounded-lg hover:bg-zinc-100 transition cursor-pointer disabled:opacity-60 ${FOCUS}`}
                                                    >
                                                        <span
                                                            className={`relative inline-block w-10 h-6 rounded-full transition-colors ${
                                                                item.is_available ? 'bg-emerald-700' : 'bg-zinc-400'
                                                            }`}
                                                            aria-hidden="true"
                                                        >
                                                            <span
                                                                className={`absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform ${
                                                                    item.is_available ? 'translate-x-4' : 'translate-x-0'
                                                                }`}
                                                            />
                                                        </span>
                                                        <span
                                                            className={`inline-flex items-center gap-1 text-xs font-semibold ${
                                                                item.is_available ? 'text-emerald-800' : 'text-zinc-700'
                                                            }`}
                                                        >
                                                            {item.is_available ? (
                                                                'In stock'
                                                            ) : (
                                                                <>
                                                                    <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                                                                    Sold out
                                                                </>
                                                            )}
                                                        </span>
                                                    </button>

                                                    <button
                                                        type="button"
                                                        disabled={isPending}
                                                        onClick={() => handleDeleteDish(item)}
                                                        className={`min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg text-zinc-500 hover:text-red-700 hover:bg-red-50 transition cursor-pointer disabled:opacity-60 ${FOCUS}`}
                                                        title="Delete dish"
                                                        aria-label={`Delete ${item.name}`}
                                                    >
                                                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                                                    </button>
                                                </div>
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}

                        {/* Add Dish Modal */}
                        {isAddDishModalOpen && (
                            <div
                                role="dialog"
                                aria-modal="true"
                                aria-labelledby="add-dish-title"
                                className="fixed inset-0 z-50 bg-zinc-900/50 flex items-end sm:items-center justify-center sm:p-4 animate-fadeIn"
                                onClick={(e) => {
                                    if (e.target === e.currentTarget) setIsAddDishModalOpen(false);
                                }}
                            >
                                <div className="bg-card border border-border rounded-t-2xl sm:rounded-2xl w-full max-w-lg shadow-2xl max-h-[92vh] flex flex-col">
                                    <div className="flex items-center justify-between px-5 py-4 border-b border-border shrink-0">
                                        <div>
                                            <h3 id="add-dish-title" className="font-bold text-lg text-zinc-900">
                                                Add a dish
                                            </h3>
                                            <p className="text-xs text-zinc-600">It goes live on the guest menu as soon as you save.</p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setIsAddDishModalOpen(false)}
                                            aria-label="Close"
                                            className={`min-w-11 min-h-11 inline-flex items-center justify-center rounded-lg text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 cursor-pointer ${FOCUS}`}
                                        >
                                            <X className="w-5 h-5" aria-hidden="true" />
                                        </button>
                                    </div>

                                    <form onSubmit={handleCreateDish} className="flex flex-col min-h-0">
                                        <div className="px-5 py-4 space-y-4 overflow-y-auto">
                                            <div>
                                                <label htmlFor="oa-1" className={LABEL}>
                                                    Dish name
                                                </label>
                                                <input
                                                    id="oa-1"
                                                    type="text"
                                                    required
                                                    autoFocus
                                                    placeholder="e.g. Paneer Tikka Masala"
                                                    value={newDishName}
                                                    onChange={(e) => setNewDishName(e.target.value)}
                                                    className={INPUT}
                                                />
                                            </div>

                                            <div className="grid grid-cols-2 gap-3">
                                                <div>
                                                    <label htmlFor="oa-2" className={LABEL}>
                                                        Base price (₹)
                                                    </label>
                                                    <input
                                                        id="oa-2"
                                                        type="number"
                                                        required
                                                        min="0"
                                                        step="1"
                                                        placeholder="320"
                                                        value={newDishPrice}
                                                        onChange={(e) => setNewDishPrice(e.target.value)}
                                                        className={`${INPUT} font-mono tabular-nums`}
                                                    />
                                                </div>

                                                <div role="group" aria-labelledby="oa-diet-label">
                                                    <span id="oa-diet-label" className={LABEL}>
                                                        Diet
                                                    </span>
                                                    <div className="grid grid-cols-2 rounded-lg border border-zinc-300 overflow-hidden">
                                                        <button
                                                            type="button"
                                                            aria-pressed={newDishIsVeg}
                                                            onClick={() => setNewDishIsVeg(true)}
                                                            className={`min-h-11 inline-flex items-center justify-center gap-1.5 text-sm font-medium transition cursor-pointer ${FOCUS} ${
                                                                newDishIsVeg ? 'bg-emerald-50 text-emerald-900' : 'bg-white text-zinc-700 hover:bg-zinc-50'
                                                            }`}
                                                        >
                                                            <DietMark isVeg />
                                                            Veg
                                                        </button>
                                                        <button
                                                            type="button"
                                                            aria-pressed={!newDishIsVeg}
                                                            onClick={() => setNewDishIsVeg(false)}
                                                            className={`min-h-11 inline-flex items-center justify-center gap-1.5 text-sm font-medium border-l border-zinc-300 transition cursor-pointer ${FOCUS} ${
                                                                !newDishIsVeg ? 'bg-red-50 text-red-900' : 'bg-white text-zinc-700 hover:bg-zinc-50'
                                                            }`}
                                                        >
                                                            <DietMark isVeg={false} />
                                                            Non-veg
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                <div>
                                                    <label htmlFor="oa-3" className={LABEL}>
                                                        Category
                                                    </label>
                                                    <select
                                                        id="oa-3"
                                                        value={newDishCategory}
                                                        onChange={(e) => setNewDishCategory(e.target.value)}
                                                        className={INPUT}
                                                    >
                                                        {categories.map((c) => (
                                                            <option key={c.id} value={c.id}>
                                                                {c.name}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </div>

                                                <div>
                                                    <label htmlFor="oa-4" className={LABEL}>
                                                        Kitchen station
                                                    </label>
                                                    <select
                                                        id="oa-4"
                                                        value={newDishStation}
                                                        onChange={(e) => setNewDishStation(e.target.value)}
                                                        className={INPUT}
                                                    >
                                                        <option value="">No station (floor only)</option>
                                                        {stations.map((s) => (
                                                            <option key={s.id} value={s.id}>
                                                                {s.name}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </div>
                                            </div>

                                            <div>
                                                <label htmlFor="oa-5" className={LABEL}>
                                                    Spice level
                                                </label>
                                                <select
                                                    id="oa-5"
                                                    value={newDishSpice}
                                                    onChange={(e) => setNewDishSpice(e.target.value as SpiceLevel)}
                                                    className={INPUT}
                                                >
                                                    <option value="NONE">None / sweet</option>
                                                    <option value="MILD">Mild</option>
                                                    <option value="MEDIUM">Medium</option>
                                                    <option value="SPICY">Spicy</option>
                                                </select>
                                            </div>

                                            <div>
                                                <label htmlFor="oa-6" className={LABEL}>
                                                    Description
                                                </label>
                                                <textarea
                                                    id="oa-6"
                                                    rows={2}
                                                    placeholder="Fresh cottage cheese simmered in roasted tomato gravy"
                                                    value={newDishDesc}
                                                    onChange={(e) => setNewDishDesc(e.target.value)}
                                                    className={INPUT}
                                                />
                                            </div>

                                            <div>
                                                <label htmlFor="oa-7" className={LABEL}>
                                                    Allergens <span className="font-normal text-zinc-600">(comma separated)</span>
                                                </label>
                                                <input
                                                    id="oa-7"
                                                    type="text"
                                                    placeholder="Dairy, Nuts, Gluten"
                                                    value={newDishAllergens}
                                                    onChange={(e) => setNewDishAllergens(e.target.value)}
                                                    className={INPUT}
                                                />
                                            </div>

                                            <div>
                                                <label htmlFor="oa-8" className={LABEL}>
                                                    Image URL <span className="font-normal text-zinc-600">(optional)</span>
                                                </label>
                                                <input
                                                    id="oa-8"
                                                    type="url"
                                                    placeholder="https://images.unsplash.com/..."
                                                    value={newDishImageUrl}
                                                    onChange={(e) => setNewDishImageUrl(e.target.value)}
                                                    className={INPUT}
                                                />
                                            </div>
                                        </div>

                                        <div className="px-5 py-4 border-t border-border flex items-center justify-end gap-2 shrink-0">
                                            <button
                                                type="button"
                                                onClick={() => setIsAddDishModalOpen(false)}
                                                className={`min-h-11 px-4 rounded-lg bg-white border border-zinc-300 text-zinc-800 text-sm font-medium hover:bg-zinc-50 transition cursor-pointer ${FOCUS}`}
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                type="submit"
                                                disabled={isPending}
                                                className={`min-h-11 px-6 rounded-lg bg-brand text-brand-foreground text-sm font-semibold hover:opacity-90 transition cursor-pointer disabled:opacity-60 ${FOCUS}`}
                                            >
                                                {isPending ? 'Adding…' : 'Add dish'}
                                            </button>
                                        </div>
                                    </form>
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* -------------------------------------------------------------
                    TAB 3: TABLES & QR PRINT STUDIO
                   ------------------------------------------------------------- */}
                {activeTab === 'qrs' && (
                    <div
                        role="tabpanel"
                        id="owner-panel-qrs"
                        aria-labelledby="owner-tab-qrs"
                        className="space-y-6"
                    >
                        <div className="flex flex-col sm:flex-row items-start sm:items-end justify-between gap-3 print:hidden">
                            <div>
                                <h2 className="text-xl font-bold text-zinc-900 tracking-tight">
                                    Tables &amp; QRs
                                    <span className="ml-2 text-sm font-mono tabular-nums font-medium text-zinc-600">
                                        {tables.length} tables
                                    </span>
                                </h2>
                                <p className="text-sm text-zinc-600 mt-0.5">
                                    High-contrast QR cards, ready for acrylic standees or tent cards. Each opens its own table.
                                </p>
                            </div>

                            <button
                                type="button"
                                onClick={() => window.print()}
                                className={`min-h-12 inline-flex items-center gap-2 px-6 rounded-lg bg-brand hover:opacity-90 text-brand-foreground font-semibold text-sm transition cursor-pointer ${FOCUS}`}
                            >
                                <Printer className="w-4 h-4" aria-hidden="true" />
                                <span>Print All Table QRs</span>
                            </button>
                        </div>

                        {/* Print Only Banner */}
                        <div className="hidden print:block text-center pb-6 border-b border-black">
                            <h1 className="text-3xl font-black uppercase tracking-tight text-black">
                                {restaurant.name}
                            </h1>
                            <p className="text-sm text-gray-700 mt-1">
                                Dine-In Digital Ordering • Scan QR with your smartphone camera
                            </p>
                        </div>

                        {/* Quick Table Test Links Strip */}
                        {sortedTables.length > 0 && (
                            <div className="p-4 rounded-xl bg-card border border-border space-y-3 print:hidden">
                                <div>
                                    <p className="text-sm font-semibold text-zinc-900">
                                        Quick test links{' '}
                                        <span className="font-mono tabular-nums font-medium text-zinc-600">
                                            {sortedTables[0]?.table_code} to {sortedTables[sortedTables.length - 1]?.table_code}
                                        </span>
                                    </p>
                                    <p className="text-xs text-zinc-600 mt-0.5">
                                        Open a table&apos;s guest menu to place a test order, or copy its link.
                                    </p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    {sortedTables.map((t) => {
                                        const pathUrl = `${origin}/r/${restaurant.slug}/t/${t.table_code}`;
                                        const quickCopied = copiedUrl === `quick-${t.id}`;
                                        return (
                                            <div
                                                key={t.id}
                                                className="inline-flex items-center rounded-lg border border-zinc-300 bg-zinc-50 overflow-hidden"
                                            >
                                                <a
                                                    href={pathUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className={`min-h-11 px-3.5 inline-flex items-center gap-1.5 text-sm font-semibold text-zinc-900 hover:bg-zinc-200/70 transition ${FOCUS}`}
                                                >
                                                    <span className="font-mono tabular-nums">{t.table_code}</span>
                                                    <ExternalLink className="w-3.5 h-3.5 text-zinc-600" aria-hidden="true" />
                                                </a>
                                                <button
                                                    type="button"
                                                    onClick={() => handleCopy(pathUrl, `quick-${t.id}`)}
                                                    aria-label={`Copy ${t.table_code} test URL`}
                                                    className={`min-h-11 min-w-11 inline-flex items-center justify-center border-l border-zinc-300 text-zinc-700 hover:bg-zinc-200/70 cursor-pointer ${FOCUS}`}
                                                >
                                                    {quickCopied ? (
                                                        <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                                                    ) : (
                                                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                                                    )}
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}

                        {tables.length === 0 ? (
                            <div className="p-12 text-center border border-dashed border-zinc-300 rounded-xl text-zinc-600 text-sm print:hidden">
                                No tables yet. Tables created for this restaurant will appear here with a printable QR each.
                            </div>
                        ) : (
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5 print:grid-cols-2 print:gap-8">
                                {sortedTables.map((table) => {
                                    const tableUrl = `${origin}/r/${restaurant.slug}/t/${table.table_code}`;
                                    const isCopied = copiedUrl === table.id;

                                    return (
                                        <div
                                            key={table.id}
                                            className="p-5 rounded-xl bg-white border border-zinc-200 flex flex-col items-center text-center shadow-sm print:shadow-none print:border-2 print:border-black print:bg-white print:text-black print:p-8 print:break-inside-avoid"
                                        >
                                            <div
                                                className="px-4 py-1 rounded-lg font-mono font-bold text-2xl tracking-tight tabular-nums print:border print:border-black print:!bg-transparent print:!text-black"
                                                style={{ backgroundColor: brandColor, color: brandOn }}
                                            >
                                                {table.table_code}
                                            </div>
                                            <h3 className="font-semibold text-base text-zinc-900 mt-2 print:text-black">
                                                {table.display_name}
                                            </h3>
                                            <p className="text-xs text-zinc-600 print:text-gray-700 mt-0.5">
                                                Seats {table.capacity} · {restaurant.name}
                                            </p>

                                            <div className="p-3 bg-white rounded-lg border border-zinc-200 my-4 print:border-0">
                                                <QRCodeSVG
                                                    value={tableUrl}
                                                    size={160}
                                                    level="H"
                                                    marginSize={2}
                                                />
                                            </div>

                                            <p className="text-sm text-zinc-800 print:text-black font-medium">
                                                Point your camera to view the menu &amp; order
                                            </p>
                                            <p className="text-[11px] font-mono text-zinc-500 print:text-gray-600 mt-1 break-all">
                                                {tableUrl.replace(/^https?:\/\//, '')}
                                            </p>

                                            {/* Screen only actions */}
                                            <div className="w-full flex items-center gap-2 print:hidden border-t border-zinc-200 pt-3 mt-4">
                                                <button
                                                    type="button"
                                                    onClick={() => handleCopy(tableUrl, table.id)}
                                                    className={`min-h-11 flex-1 px-2 rounded-lg bg-zinc-100 hover:bg-zinc-200 text-sm font-medium text-zinc-800 transition flex items-center justify-center gap-1.5 cursor-pointer ${FOCUS}`}
                                                >
                                                    {isCopied ? (
                                                        <>
                                                            <Check className="w-4 h-4 text-emerald-700" aria-hidden="true" />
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
                                                    href={tableUrl}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className={`min-h-11 flex-1 px-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-sm font-semibold text-white transition ${FOCUS}`}
                                                    title="Open Test in new tab"
                                                    aria-label={`Open Test for ${table.display_name} in new tab`}
                                                >
                                                    <ExternalLink className="w-4 h-4" aria-hidden="true" />
                                                    <span>Open Test</span>
                                                </a>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}

                {/* -------------------------------------------------------------
                    TAB 4: INCIDENTS & REPLACEMENTS AUDIT LOG
                   ------------------------------------------------------------- */}
                {activeTab === 'incidents' && (
                    <div
                        role="tabpanel"
                        id="owner-panel-incidents"
                        aria-labelledby="owner-tab-incidents"
                        className="space-y-6"
                    >
                        <div>
                            <h2 className="text-xl font-bold text-zinc-900 tracking-tight">
                                Incidents &amp; Dish Replacements
                            </h2>
                            <p className="text-sm text-zinc-600 mt-0.5">
                                Permanent audit trail of voided items, kitchen remakes, hygiene alerts, and wastage cost.
                            </p>
                        </div>

                        <dl className="grid grid-cols-2 lg:grid-cols-4 rounded-xl border border-border bg-card overflow-hidden divide-border divide-y lg:divide-y-0 lg:divide-x [&>*:nth-child(odd)]:max-lg:border-r [&>*:nth-child(odd)]:max-lg:border-border">
                            <div className="px-4 py-4 lg:px-5">
                                <dt className="text-xs font-medium text-zinc-600">Total incidents</dt>
                                <dd className="mt-1.5 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-zinc-900">
                                    {incidentsList.length}
                                </dd>
                                <p className="mt-0.5 text-xs text-zinc-600">Logged dish issues &amp; voids</p>
                            </div>
                            <div className="px-4 py-4 lg:px-5">
                                <dt className="text-xs font-medium text-zinc-600">Remakes &amp; replacements</dt>
                                <dd className="mt-1.5 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-zinc-900">
                                    {incidentsList.filter((i) => i.resolution !== 'VOID_ONLY').length}
                                </dd>
                                <p className="mt-0.5 text-xs text-zinc-600">Priority tickets dispatched to KDS</p>
                            </div>
                            <div className="px-4 py-4 lg:px-5">
                                <dt className="text-xs font-medium text-zinc-600">Total wastage cost</dt>
                                <dd className="mt-1.5 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-red-700">
                                    ₹
                                    {incidentsList
                                        .reduce((sum, i) => sum + Number(i.wastage_cost || 0), 0)
                                        .toLocaleString('en-IN')}
                                </dd>
                                <p className="mt-0.5 text-xs text-zinc-600">Faulty item value excluded from bills</p>
                            </div>
                            <div className="px-4 py-4 lg:px-5">
                                <dt className="text-xs font-medium text-zinc-600">Open / in progress</dt>
                                <dd className="mt-1.5 text-2xl sm:text-3xl font-mono font-semibold tabular-nums text-zinc-900">
                                    {incidentsList.filter((i) => i.status !== 'RESOLVED').length}
                                </dd>
                                <p className="mt-0.5 text-xs text-zinc-600">Awaiting kitchen or floor completion</p>
                            </div>
                        </dl>

                        {incidentsList.length === 0 ? (
                            <div className="p-12 text-center border border-dashed border-zinc-300 rounded-xl text-zinc-600 text-sm bg-card space-y-2">
                                <CheckCircle2 className="w-7 h-7 mx-auto text-emerald-700" aria-hidden="true" />
                                <p className="font-semibold text-zinc-900">No incidents logged</p>
                                <p>Any dish remade, replaced or voided on the floor appears here automatically.</p>
                            </div>
                        ) : (
                            <>
                            <ul className="md:hidden space-y-3">
                                {incidentsList.map((inc) => (
                                    <li key={inc.id} className="p-4 rounded-xl bg-card border border-border space-y-3">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="inline-flex items-center gap-2">
                                                <span className="px-2 py-0.5 rounded bg-zinc-900 text-white font-mono text-sm font-bold tabular-nums">
                                                    {inc.table_code}
                                                </span>
                                                <span className="text-xs font-mono tabular-nums text-zinc-600">
                                                    {new Date(inc.created_at).toLocaleString('en-IN', {
                                                        day: '2-digit',
                                                        month: 'short',
                                                        hour: '2-digit',
                                                        minute: '2-digit',
                                                    })}
                                                </span>
                                            </span>
                                            <span className="font-mono tabular-nums font-semibold text-red-700">
                                                ₹{Number(inc.wastage_cost || 0).toLocaleString('en-IN')}
                                            </span>
                                        </div>
                                        <div>
                                            <p className="font-semibold text-zinc-900">
                                                <span className="font-mono tabular-nums">{inc.quantity_affected}×</span> {inc.original_dish}
                                            </p>
                                            <p className="text-sm text-zinc-600 mt-0.5">
                                                {inc.resolution === 'VOID_ONLY'
                                                    ? 'Voided from bill'
                                                    : `${inc.resolution === 'REMAKE' ? 'Remake' : 'Replaced with'}: ${inc.replacement_dish || inc.original_dish}`}
                                            </p>
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="px-2 py-0.5 rounded-md text-xs font-semibold bg-red-50 text-red-800 border border-red-200">
                                                {inc.reason}
                                            </span>
                                            <span className="text-xs text-zinc-600">{inc.reported_by_staff || inc.reported_by}</span>
                                        </div>
                                        {inc.notes && <p className="text-sm text-zinc-700">{inc.notes}</p>}
                                        {inc.status === 'RESOLVED' ? (
                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                                <Check className="w-3 h-3" aria-hidden="true" /> Resolved
                                            </span>
                                        ) : (
                                            <button
                                                type="button"
                                                disabled={isPending}
                                                onClick={() => handleResolveIncident(inc.id)}
                                                className={`min-h-11 w-full px-4 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 text-sm font-bold border border-amber-300 cursor-pointer disabled:opacity-60 ${FOCUS}`}
                                            >
                                                Mark resolved
                                            </button>
                                        )}
                                    </li>
                                ))}
                            </ul>
                            <div className="hidden md:block rounded-xl bg-card border border-border overflow-x-auto">
                                <table className="w-full text-left text-sm">
                                    <thead>
                                        <tr className="border-b border-border text-zinc-600 text-xs bg-zinc-50">
                                            <th scope="col" className="py-3 px-4 font-semibold">Time &amp; Table</th>
                                            <th scope="col" className="py-3 px-4 font-semibold">Dish Change</th>
                                            <th scope="col" className="py-3 px-4 font-semibold">Reason &amp; Notes</th>
                                            <th scope="col" className="py-3 px-4 font-semibold">Staff</th>
                                            <th scope="col" className="py-3 px-4 font-semibold text-right">Wastage</th>
                                            <th scope="col" className="py-3 px-4 font-semibold">Status</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-border">
                                        {incidentsList.map((inc) => (
                                            <tr key={inc.id} className="hover:bg-zinc-50/70">
                                                <td className="py-3.5 px-4 whitespace-nowrap">
                                                    <span className="inline-block px-2 py-0.5 rounded bg-zinc-900 text-white font-mono tabular-nums text-xs font-bold mr-2">
                                                        {inc.table_code}
                                                    </span>
                                                    <span className="text-xs font-mono text-zinc-600">
                                                        {new Date(inc.created_at).toLocaleString('en-IN', {
                                                            day: '2-digit',
                                                            month: 'short',
                                                            hour: '2-digit',
                                                            minute: '2-digit',
                                                        })}
                                                    </span>
                                                </td>
                                                <td className="py-3.5 px-4">
                                                    <div className="font-semibold text-zinc-900">
                                                        {inc.quantity_affected}× {inc.original_dish}
                                                    </div>
                                                    <div className="text-xs text-zinc-600 flex items-center gap-1 mt-0.5">
                                                        <RotateCcw className="w-3 h-3" aria-hidden="true" />
                                                        <span>
                                                            {inc.resolution === 'VOID_ONLY'
                                                                ? 'Voided from bill'
                                                                : `${inc.resolution === 'REMAKE' ? 'Remake' : 'Replaced with'}: ${inc.replacement_dish || inc.original_dish}`}
                                                        </span>
                                                    </div>
                                                </td>
                                                <td className="py-3.5 px-4">
                                                    <span className="inline-block px-2 py-0.5 rounded-md text-xs font-semibold bg-red-50 text-red-800 border border-red-200">
                                                        {inc.reason}
                                                    </span>
                                                    {inc.notes && (
                                                        <p className="text-xs text-zinc-600 mt-1">{inc.notes}</p>
                                                    )}
                                                </td>
                                                <td className="py-3.5 px-4 text-zinc-800 whitespace-nowrap">
                                                    {inc.reported_by_staff || inc.reported_by}
                                                </td>
                                                <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-red-700 whitespace-nowrap">
                                                    ₹{Number(inc.wastage_cost || 0).toLocaleString('en-IN')}
                                                </td>
                                                <td className="py-3.5 px-4 whitespace-nowrap">
                                                    {inc.status === 'RESOLVED' ? (
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                                            <Check className="w-3 h-3" aria-hidden="true" /> Resolved
                                                        </span>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            disabled={isPending}
                                                            onClick={() => handleResolveIncident(inc.id)}
                                                            className={`min-h-11 px-4 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 text-sm font-bold border border-amber-300 cursor-pointer disabled:opacity-60 ${FOCUS}`}
                                                        >
                                                            Mark resolved
                                                        </button>
                                                    )}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            </>
                        )}
                    </div>
                )}

                {/* -------------------------------------------------------------
                    TAB 5: STAFF PINS & SETTINGS
                   ------------------------------------------------------------- */}
                {activeTab === 'settings' && (
                    <div
                        role="tabpanel"
                        id="owner-panel-settings"
                        aria-labelledby="owner-tab-settings"
                        className="space-y-8"
                    >
                        {/* Staff PINs */}
                        <section aria-labelledby="pins-heading" className="space-y-4">
                            <div className="flex flex-col sm:flex-row items-start sm:items-end justify-between gap-3">
                                <div>
                                    <h2 id="pins-heading" className="text-xl font-bold text-zinc-900 tracking-tight">
                                        Staff PINs
                                    </h2>
                                    <p className="text-sm text-zinc-600 mt-0.5">
                                        Each role signs in with a 4-digit PIN on its own screen. No accounts to manage.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setShowPins((v) => !v)}
                                    aria-pressed={showPins}
                                    className={`min-h-11 inline-flex items-center gap-2 px-4 rounded-lg bg-white border border-zinc-300 hover:border-zinc-400 text-sm font-medium text-zinc-800 transition cursor-pointer ${FOCUS}`}
                                >
                                    {showPins ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
                                    <span>{showPins ? 'Hide PINs' : 'Show PINs'}</span>
                                </button>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                {staffByRole.map(({ role, users }) => {
                                    const meta = ROLE_META[role];
                                    return (
                                        <div key={role} className="p-5 rounded-xl bg-card border border-border flex flex-col gap-3">
                                            <div className="flex items-center gap-2">
                                                <KeyRound className="w-4 h-4 text-zinc-700" aria-hidden="true" />
                                                <h3 className="font-semibold text-base text-zinc-900">{meta.label}</h3>
                                            </div>

                                            {users.length === 0 ? (
                                                <p className="text-sm text-zinc-600">No {meta.label.toLowerCase()} PIN is set up yet.</p>
                                            ) : (
                                                users.map((u) => (
                                                    <div key={u.id} className="space-y-1.5">
                                                        <div
                                                            className="flex gap-1.5"
                                                            role="img"
                                                            aria-label={showPins ? `${u.name} PIN ${u.pin.split('').join(' ')}` : `${u.name} PIN hidden`}
                                                        >
                                                            {u.pin.split('').map((digit, i) => (
                                                                <span
                                                                    key={i}
                                                                    className={`size-11 inline-flex items-center justify-center rounded-lg border text-xl font-mono font-semibold tabular-nums ${
                                                                        u.active
                                                                            ? 'bg-zinc-50 border-zinc-300 text-zinc-900'
                                                                            : 'bg-zinc-100 border-zinc-200 text-zinc-500 line-through'
                                                                    }`}
                                                                    aria-hidden="true"
                                                                >
                                                                    {showPins ? digit : '•'}
                                                                </span>
                                                            ))}
                                                        </div>
                                                        <p className="text-xs text-zinc-600">
                                                            {u.name}
                                                            {!u.active && <span className="font-semibold text-red-800"> · Disabled</span>}
                                                        </p>
                                                    </div>
                                                ))
                                            )}

                                            <a
                                                href={meta.path(restaurant.slug)}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className={`mt-auto min-h-11 inline-flex items-center gap-2 text-sm font-medium text-zinc-800 hover:text-zinc-950 underline underline-offset-4 decoration-zinc-400 ${FOCUS}`}
                                            >
                                                <span>{meta.where}</span>
                                                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                                            </a>
                                        </div>
                                    );
                                })}
                            </div>
                        </section>

                        {/* Settings + live brand preview */}
                        <section aria-labelledby="settings-heading" className="space-y-4">
                            <div>
                                <h2 id="settings-heading" className="text-xl font-bold text-zinc-900 tracking-tight">
                                    Branding &amp; restaurant settings
                                </h2>
                                <p className="text-sm text-zinc-600 mt-0.5">
                                    Brand color, GST, guest Wi-Fi, UPI and your Google review link.
                                </p>
                            </div>

                            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
                                <form
                                    onSubmit={handleSaveSettings}
                                    className="p-5 sm:p-6 rounded-xl bg-card border border-border space-y-6"
                                >
                                    <div>
                                        <label htmlFor="oa-9" className={LABEL}>
                                            Restaurant name
                                        </label>
                                        <input
                                            id="oa-9"
                                            type="text"
                                            required
                                            value={settingsForm.name}
                                            onChange={(e) =>
                                                setSettingsForm((prev) => ({ ...prev, name: e.target.value }))
                                            }
                                            className={INPUT}
                                        />
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                        <div>
                                            <label htmlFor="oa-10" className={LABEL}>
                                                Brand color
                                            </label>
                                            <div className="flex items-center gap-2">
                                                <input
                                                    id="oa-10"
                                                    type="color"
                                                    value={previewColor}
                                                    onChange={(e) =>
                                                        setSettingsForm((prev) => ({
                                                            ...prev,
                                                            primaryColor: e.target.value,
                                                        }))
                                                    }
                                                    aria-label="Pick brand color"
                                                    className={`size-11 rounded-lg border border-zinc-300 bg-white cursor-pointer p-0.5 ${FOCUS}`}
                                                />
                                                <input
                                                    type="text"
                                                    aria-label="Brand color hex code"
                                                    spellCheck={false}
                                                    required
                                                    value={settingsForm.primaryColor}
                                                    onChange={(e) =>
                                                        setSettingsForm((prev) => ({
                                                            ...prev,
                                                            primaryColor: e.target.value,
                                                        }))
                                                    }
                                                    className={`${INPUT} flex-1 font-mono uppercase`}
                                                />
                                            </div>
                                        </div>

                                        <div>
                                            <label htmlFor="oa-11" className={LABEL}>
                                                GST / tax (%)
                                            </label>
                                            <input
                                                id="oa-11"
                                                type="number"
                                                step="0.1"
                                                min="0"
                                                max="100"
                                                required
                                                value={settingsForm.taxPercentage}
                                                onChange={(e) =>
                                                    setSettingsForm((prev) => ({
                                                        ...prev,
                                                        taxPercentage: parseFloat(e.target.value) || 0,
                                                    }))
                                                }
                                                className={`${INPUT} font-mono tabular-nums`}
                                            />
                                        </div>
                                    </div>

                                    <div role="group" aria-labelledby="wifi-heading" className="space-y-3 pt-5 border-t border-border">
                                        <p id="wifi-heading" className="flex items-center gap-2 text-sm font-semibold text-zinc-900">
                                            <Wifi className="w-4 h-4" aria-hidden="true" />
                                            Guest Wi-Fi auto-share
                                        </p>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                            <div>
                                                <label htmlFor="oa-12" className={LABEL}>
                                                    Network name (SSID)
                                                </label>
                                                <input
                                                    id="oa-12"
                                                    type="text"
                                                    placeholder="e.g. Garnish_Guest_WiFi"
                                                    value={settingsForm.wifiSsid || ''}
                                                    onChange={(e) =>
                                                        setSettingsForm((prev) => ({ ...prev, wifiSsid: e.target.value }))
                                                    }
                                                    className={INPUT}
                                                />
                                            </div>
                                            <div>
                                                <label htmlFor="oa-13" className={LABEL}>
                                                    Wi-Fi password
                                                </label>
                                                <input
                                                    id="oa-13"
                                                    type="text"
                                                    placeholder="e.g. Welcome@2026"
                                                    value={settingsForm.wifiPassword || ''}
                                                    onChange={(e) =>
                                                        setSettingsForm((prev) => ({
                                                            ...prev,
                                                            wifiPassword: e.target.value,
                                                        }))
                                                    }
                                                    className={`${INPUT} font-mono`}
                                                />
                                            </div>
                                        </div>
                                    </div>

                                    <div className="space-y-4 pt-5 border-t border-border">
                                        <div>
                                            <label htmlFor="oa-14" className={LABEL}>
                                                UPI ID / VPA
                                            </label>
                                            <input
                                                id="oa-14"
                                                type="text"
                                                placeholder="e.g. restaurant@okaxis"
                                                value={settingsForm.upiId || ''}
                                                onChange={(e) =>
                                                    setSettingsForm((prev) => ({ ...prev, upiId: e.target.value }))
                                                }
                                                className={`${INPUT} font-mono`}
                                            />
                                        </div>

                                        <div>
                                            <label htmlFor="oa-15" className={LABEL}>
                                                Google review link
                                            </label>
                                            <input
                                                id="oa-15"
                                                type="url"
                                                placeholder="https://g.page/r/..."
                                                value={settingsForm.googleReviewUrl || ''}
                                                onChange={(e) =>
                                                    setSettingsForm((prev) => ({
                                                        ...prev,
                                                        googleReviewUrl: e.target.value,
                                                    }))
                                                }
                                                className={INPUT}
                                            />
                                            <p className="text-xs text-zinc-600 mt-1.5">
                                                Guests who rate 4 or 5 stars are invited to post their review here.
                                            </p>
                                        </div>
                                    </div>

                                    <div className="pt-5 border-t border-border">
                                        <div className="flex items-center justify-between gap-4 rounded-xl border border-zinc-200 bg-zinc-50/70 p-4">
                                            <div className="min-w-0">
                                                <p id="host-mode-label" className="text-sm font-semibold text-zinc-900">
                                                    Host Mode (Mehmaan Mode)
                                                </p>
                                                <p className="text-xs text-zinc-600 mt-0.5">
                                                    Let a table host hide menu prices from guests and control final checkout (supports multi-phone and pass-around PIN lock).
                                                </p>
                                            </div>
                                            <button
                                                type="button"
                                                role="switch"
                                                aria-labelledby="host-mode-label"
                                                aria-checked={Boolean(settingsForm.enableHostMode)}
                                                onClick={() =>
                                                    setSettingsForm((prev) => ({
                                                        ...prev,
                                                        enableHostMode: !(prev.enableHostMode ?? true),
                                                    }))
                                                }
                                                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${FOCUS} ${
                                                    (settingsForm.enableHostMode ?? true)
                                                        ? 'bg-emerald-600 border-emerald-700'
                                                        : 'bg-zinc-300 border-zinc-400'
                                                }`}
                                            >
                                                <span
                                                    className={`inline-block size-5 transform rounded-full bg-white shadow transition-transform ${
                                                        (settingsForm.enableHostMode ?? true)
                                                            ? 'translate-x-6'
                                                            : 'translate-x-1'
                                                    }`}
                                                />
                                            </button>
                                        </div>
                                    </div>

                                    <button
                                        type="submit"
                                        disabled={isPending}
                                        className={`min-h-12 w-full rounded-lg bg-brand hover:opacity-90 text-brand-foreground font-semibold text-sm transition cursor-pointer disabled:opacity-60 ${FOCUS}`}
                                    >
                                        {isPending ? 'Saving…' : 'Save restaurant settings'}
                                    </button>
                                </form>

                                {/* Live brand preview */}
                                <aside
                                    aria-label="Live brand preview"
                                    className="p-5 rounded-xl bg-card border border-border space-y-4 lg:sticky lg:top-40"
                                >
                                    <p className="text-sm font-semibold text-zinc-900">Live preview</p>
                                    <div className="rounded-lg border border-border overflow-hidden bg-background">
                                        <div className="h-1.5" style={{ backgroundColor: previewColor }} aria-hidden="true" />
                                        <div className="p-4 space-y-4">
                                            <div className="flex items-center gap-3">
                                                <span
                                                    className="w-10 h-10 rounded-lg flex items-center justify-center font-bold shrink-0"
                                                    style={{ backgroundColor: previewColor, color: previewOn }}
                                                >
                                                    {(settingsForm.name || restaurant.name).charAt(0).toUpperCase()}
                                                </span>
                                                <div className="min-w-0">
                                                    <p className="text-sm font-semibold text-zinc-900 truncate">
                                                        {settingsForm.name || restaurant.name}
                                                    </p>
                                                    <p className="text-xs text-zinc-600">Table T4 · 3 seated</p>
                                                </div>
                                            </div>
                                            <span
                                                className="w-full inline-flex items-center justify-center min-h-11 px-5 rounded-full text-sm font-semibold"
                                                style={{ backgroundColor: previewColor, color: previewOn }}
                                            >
                                                Add to Table Cart · ₹320
                                            </span>
                                        </div>
                                    </div>
                                    <p className="text-xs text-zinc-600">
                                        Buttons, tabs and highlights on the guest menu use this color. Text on it switches between
                                        white and near-black to stay readable.
                                    </p>
                                </aside>
                            </div>
                        </section>
                    </div>
                )}
            </main>
        </div>
    );
}
