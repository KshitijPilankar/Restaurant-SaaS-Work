import { supabaseAdmin } from '@/lib/supabase/server';
import { isSuperAdminAuthenticated } from '@/app/super-admin/actions';
import { SuperAdminLogin } from '@/components/super-admin/SuperAdminLogin';
import { SuperAdminDashboard, TenantStaffPin, GlobalDishIncident } from '@/components/super-admin/SuperAdminDashboard';
import { Restaurant, StaffUser } from '@/types/database';
import { friendlyDbError } from '@/lib/db-errors';

export default async function SuperAdminPage() {
    const isAuthed = await isSuperAdminAuthenticated();

    if (!isAuthed) {
        return <SuperAdminLogin />;
    }

    let restaurants: Restaurant[] = [];
    const staffPins: Record<string, TenantStaffPin[]> = {};
    let globalIncidents: GlobalDishIncident[] = [];
    let loadError: string | null = null;

    try {
        const { data, error } = await supabaseAdmin
            .from('restaurants')
            .select('*')
            .order('created_at', { ascending: false });

        if (error) {
            console.error('Error fetching restaurants for super-admin:', error);
            loadError = friendlyDbError(error.message, 'Could not load tenants.');
        } else {
            restaurants = (data as Restaurant[]) || [];
        }

        // Staff PINs for every tenant (scoped by restaurant_id) so the directory shows real PINs.
        if (!loadError && restaurants.length > 0) {
            const { data: staff, error: staffError } = await supabaseAdmin
                .from('staff_users')
                .select('id, restaurant_id, role, pin_code, is_active')
                .in(
                    'restaurant_id',
                    restaurants.map((r) => r.id)
                );

            if (staffError) {
                console.error('Error fetching staff PINs for super-admin:', staffError);
            } else {
                for (const row of (staff || []) as Pick<
                    StaffUser,
                    'id' | 'restaurant_id' | 'role' | 'pin_code' | 'is_active'
                >[]) {
                    (staffPins[row.restaurant_id] ||= []).push({
                        id: row.id,
                        role: row.role,
                        pin: row.pin_code,
                        active: row.is_active,
                    });
                }
            }

            try {
                const { data: incData } = await supabaseAdmin
                    .from('dish_incidents')
                    .select('*, restaurants(name, slug)')
                    .order('created_at', { ascending: false })
                    .limit(100);
                if (incData) {
                    globalIncidents = incData as GlobalDishIncident[];
                }
            } catch {
                globalIncidents = [];
            }
        }
    } catch (err) {
        console.error('Super-admin data load failed:', err);
        loadError = friendlyDbError(err, 'Could not load tenants.');
    }

    return (
        <SuperAdminDashboard
            initialRestaurants={restaurants}
            staffPins={staffPins}
            globalIncidents={globalIncidents}
            loadError={loadError}
        />
    );
}
