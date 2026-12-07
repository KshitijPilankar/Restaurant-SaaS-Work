import React from 'react';
import { notFound } from 'next/navigation';
import { supabaseAdmin } from '@/lib/supabase/server';
import {
    Restaurant,
    RestaurantTable,
    Order,
    OrderItem,
    ServiceRequest,
    TableSession,
    MenuItem,
    DishIncident,
    Payment,
} from '@/types/database';
import { getStaffSession } from '@/app/staff/[slug]/actions';
import { StaffPinGate } from '@/components/staff/StaffPinGate';
import { FloorDashboard } from '@/components/staff/FloorDashboard';
import { sanitizeTableSession } from '@/lib/host-pin';

interface FloorPageProps {
    params: Promise<{ slug: string }>;
}

interface OrderWithItems extends Order {
    order_items?: OrderItem[];
}

export default async function FloorPage({ params }: FloorPageProps) {
    const { slug } = await params;

    // 1. Fetch Restaurant
    const { data: restaurant, error: restErr } = await supabaseAdmin
        .from('restaurants')
        .select('*')
        .eq('slug', slug)
        .maybeSingle();

    if (restErr || !restaurant) {
        notFound();
    }

    const rest = restaurant as Restaurant;

    // 2. Check Staff Session Cookie
    const staffSession = await getStaffSession(slug);
    if (!staffSession || staffSession.restaurantId !== rest.id) {
        return (
            <StaffPinGate
                slug={slug}
                restaurantName={rest.name}
                targetRole="WAITER"
                surfaceTitle="Floor Waiter Map"
            />
        );
    }

    // 3. Fetch Operational Data in Parallel
    const [tablesRes, ordersRes, requestsRes, sessionsRes, menuRes, paymentsRes] = await Promise.all([
        supabaseAdmin
            .from('tables')
            .select('*')
            .eq('restaurant_id', rest.id)
            .order('table_code', { ascending: true }),
        supabaseAdmin
            .from('orders')
            .select('*, order_items!order_items_order_id_fkey(*)')
            .eq('restaurant_id', rest.id)
            .in('status', ['PENDING_APPROVAL', 'IN_KITCHEN', 'ON_HOLD', 'READY', 'SERVED'])
            .order('created_at', { ascending: false })
            .limit(150),
        supabaseAdmin
            .from('service_requests')
            .select('*')
            .eq('restaurant_id', rest.id)
            .eq('status', 'OPEN')
            .order('created_at', { ascending: false }),
        supabaseAdmin
            .from('table_sessions')
            .select('*')
            .eq('restaurant_id', rest.id)
            .eq('is_active', true),
        supabaseAdmin
            .from('menu_items')
            .select('*')
            .eq('restaurant_id', rest.id)
            .eq('is_available', true)
            .order('name', { ascending: true }),
        supabaseAdmin
            .from('payments')
            .select('*')
            .eq('restaurant_id', rest.id)
            .order('created_at', { ascending: false })
            .limit(50),
    ]);

    if (ordersRes.error) {
        console.error('Failed to load orders:', ordersRes.error);
    }

    let initialIncidents: DishIncident[] = [];
    try {
        const { data: incData } = await supabaseAdmin
            .from('dish_incidents')
            .select('*')
            .eq('restaurant_id', rest.id)
            .order('created_at', { ascending: false })
            .limit(50);
        if (incData) initialIncidents = incData as DishIncident[];
    } catch {
        initialIncidents = [];
    }

    const initialTables = (tablesRes.data as RestaurantTable[]) || [];
    const initialSessions = ((sessionsRes.data as Record<string, unknown>[]) || []).map(sanitizeTableSession);
    const activeSessionIds = new Set(initialSessions.map((s) => s.id));

    // Keep all non-served orders + SERVED orders belonging to active table sessions
    const initialOrders = ((ordersRes.data as OrderWithItems[]) || []).filter(
        (o) => o.status !== 'SERVED' || activeSessionIds.has(o.session_id)
    );
    const initialRequests = (requestsRes.data as ServiceRequest[]) || [];
    const menuItems = (menuRes.data as MenuItem[]) || [];
    const initialPayments = ((paymentsRes.data as Payment[]) || []).filter((p) =>
        activeSessionIds.has(p.session_id)
    );

    return (
        <FloorDashboard
            restaurant={rest}
            initialTables={initialTables}
            initialOrders={initialOrders}
            initialRequests={initialRequests}
            initialSessions={initialSessions}
            menuItems={menuItems}
            initialIncidents={initialIncidents}
            initialPayments={initialPayments}
            staffName={staffSession.name}
            staffRole={staffSession.role}
        />
    );
}
