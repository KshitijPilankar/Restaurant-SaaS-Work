-- Unified Host Mode (Mehmaan Mode - Option A & Pass-Around)
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS enable_host_mode boolean NOT NULL DEFAULT true;

ALTER TABLE public.table_sessions
  ADD COLUMN IF NOT EXISTS host_mode_active boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS host_device_id text NULL,
  ADD COLUMN IF NOT EXISTS host_pin_hash text NULL,
  ADD COLUMN IF NOT EXISTS hide_prices_for_host boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS host_mode_type text NULL CHECK (host_mode_type IN ('multi_phone', 'pass_around'));

CREATE INDEX IF NOT EXISTS idx_table_sessions_host_mode
  ON public.table_sessions (id, host_mode_active);

-- Ensure table_sessions is in supabase_realtime publication for live HOST_MODE_UPDATED sync
DO $$
BEGIN
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.table_sessions;
    EXCEPTION
        WHEN duplicate_object THEN NULL;
    END;
END $$;

-- Ensure table_sessions is in supabase_realtime publication for live HOST_MODE_UPDATED sync
DO $$
BEGIN
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.table_sessions;
    EXCEPTION
        WHEN duplicate_object THEN NULL;
    END;
END $$;
