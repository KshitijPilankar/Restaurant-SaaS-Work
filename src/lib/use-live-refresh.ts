'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';

interface LiveRefreshOptions {
    restaurantId: string;
    /** Postgres tables whose changes should re-fetch the server-rendered page props. */
    tables: string[];
    /** Safety-net poll while the tab is visible (ms). Covers a dropped Realtime socket. */
    pollMs?: number;
}

/**
 * Keeps a server-rendered surface in step with the database without a manual reload:
 *  - any Realtime change on the listed tables (scoped by restaurant_id) -> debounced router.refresh()
 *  - tab becomes visible again -> router.refresh()
 *  - slow poll while visible -> router.refresh()
 * Components resync their local state from the refreshed props.
 */
export function useLiveRefresh({ restaurantId, tables, pollMs = 20000 }: LiveRefreshOptions): void {
    const router = useRouter();
    const timerRef = useRef<number | null>(null);
    const tablesKey = tables.join(',');

    useEffect(() => {
        const schedule = () => {
            if (timerRef.current !== null) window.clearTimeout(timerRef.current);
            timerRef.current = window.setTimeout(() => {
                timerRef.current = null;
                router.refresh();
            }, 350);
        };

        const supabase = createClient();
        let channel = supabase.channel(`live-refresh:${restaurantId}:${tablesKey}:${Math.random().toString(36).slice(2, 8)}`);
        for (const table of tablesKey.split(',')) {
            channel = channel.on(
                'postgres_changes',
                { event: '*', schema: 'public', table, filter: `restaurant_id=eq.${restaurantId}` },
                schedule
            );
        }
        channel.subscribe();

        const onVisible = () => {
            if (document.visibilityState === 'visible') schedule();
        };
        document.addEventListener('visibilitychange', onVisible);
        const poll = window.setInterval(() => {
            if (document.visibilityState === 'visible') router.refresh();
        }, pollMs);

        return () => {
            if (timerRef.current !== null) window.clearTimeout(timerRef.current);
            window.clearInterval(poll);
            document.removeEventListener('visibilitychange', onVisible);
            supabase.removeChannel(channel);
        };
    }, [restaurantId, tablesKey, pollMs, router]);
}
