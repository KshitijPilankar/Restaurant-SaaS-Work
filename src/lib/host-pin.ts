import crypto from 'crypto';
import { TableSession, HostModeType } from '@/types/database';

/**
 * Hashes a 4-digit Host PIN with a random 16-byte salt using scrypt (`salt:hash`).
 */
export function hashHostPin(pin: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(pin, salt, 64).toString('hex');
    return `${salt}:${derived}`;
}

/**
 * Verifies a 4-digit Host PIN against a stored `salt:hash` string in constant time.
 */
export function verifyHostPinHash(pin: string, storedHash: string | null | undefined): boolean {
    if (!pin || !storedHash || !storedHash.includes(':')) return false;
    const [salt, expectedHex] = storedHash.split(':');
    if (!salt || !expectedHex) return false;
    try {
        const derivedBuf = crypto.scryptSync(pin, salt, 64);
        const expectedBuf = Buffer.from(expectedHex, 'hex');
        if (derivedBuf.length !== expectedBuf.length) return false;
        return crypto.timingSafeEqual(derivedBuf, expectedBuf);
    } catch {
        return false;
    }
}

/**
 * Strips `host_pin_hash` before sending any TableSession row to client components,
 * exposing only `has_host_pin: boolean`.
 */
export function sanitizeTableSession(row: Record<string, unknown>): TableSession {
    const { host_pin_hash, ...rest } = row;
    return {
        ...(rest as Omit<TableSession, 'has_host_pin'>),
        host_mode_active: Boolean(rest.host_mode_active),
        host_device_id: (rest.host_device_id as string | null) ?? null,
        has_host_pin: Boolean(host_pin_hash),
        hide_prices_for_host: rest.hide_prices_for_host !== false,
        host_mode_type: (rest.host_mode_type as HostModeType | null) ?? null,
    };
}
