-- Adds `payments` to the Supabase Realtime publication so the Floor Map can receive
-- cash-pending / paid events live. Idempotent; safe to run more than once.
-- (The app also polls and refreshes on table/order events, so the floor works without it.)
DO $$
BEGIN
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.payments;
    EXCEPTION
        WHEN duplicate_object THEN NULL;
    END;
END $$;
