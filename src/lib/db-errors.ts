/**
 * Human-readable database error messages.
 *
 * When the Supabase project is paused or the network is down, supabase-js surfaces a raw
 * `TypeError: fetch failed` (or a Cloudflare HTML error page). Operators should see a clear,
 * actionable sentence instead.
 */

export const DB_UNREACHABLE_MESSAGE = 'Database unreachable — check if Supabase project is paused';

const UNREACHABLE_PATTERNS = [
    /fetch failed/i,
    /failed to fetch/i,
    /networkerror/i,
    /network request failed/i,
    /ENOTFOUND/i,
    /ECONNREFUSED/i,
    /ECONNRESET/i,
    /ETIMEDOUT/i,
    /EAI_AGAIN/i,
    /UND_ERR_/i,
    /getaddrinfo/i,
    /socket hang up/i,
    /<!DOCTYPE html/i,
    /<html/i,
];

/** True when the message (or thrown value) looks like a connectivity failure, not a query error. */
export function isDbUnreachable(input: unknown): boolean {
    if (!input) return false;
    const text =
        typeof input === 'string'
            ? input
            : input instanceof Error
              ? `${input.name}: ${input.message} ${String((input as { cause?: unknown }).cause ?? '')}`
              : typeof input === 'object' && 'message' in input
                ? String((input as { message: unknown }).message)
                : String(input);
    return UNREACHABLE_PATTERNS.some((re) => re.test(text));
}

/**
 * Returns a message safe to show in the UI: the friendly unreachable sentence for connectivity
 * failures, otherwise the original message (or the fallback when there is none).
 */
export function friendlyDbError(input: unknown, fallback = 'Something went wrong. Please try again.'): string {
    if (isDbUnreachable(input)) return DB_UNREACHABLE_MESSAGE;
    if (typeof input === 'string' && input.trim()) return input;
    if (input instanceof Error && input.message) return input.message;
    if (input && typeof input === 'object' && 'message' in input) {
        const msg = String((input as { message: unknown }).message);
        if (msg.trim()) return msg;
    }
    return fallback;
}
