import { Avatar, AvatarColor } from '@planitpoker/shared';

/**
 * Session storage key holding the seat this tab held before a reload.
 *
 * Unlike the active-room record, which is shared by every tab of the browser,
 * this one is per tab: only the tab that was in the room restores its seat.
 */
export const SESSION_SEAT_STORAGE_KEY = 'planit_session_seat';

/** Everything a reloaded tab needs to ask the server for its seat back. */
export interface SessionSeat {
    avatar: Avatar;
    color: AvatarColor;
    name: string;
    roomId: string;
    userId: string;
}

/** Guards the parsed record against a value this build cannot send. */
const isSessionSeat = (value: unknown): value is SessionSeat => {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return ['avatar', 'color', 'name', 'roomId', 'userId'].every(
        (field) => typeof record[field] === 'string'
    );
};

/** Reads the stored seat, or `null` when none was written or it is unusable. */
export const readSessionSeat = (): null | SessionSeat => {
    const raw = sessionStorage.getItem(SESSION_SEAT_STORAGE_KEY);
    if (!raw) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!isSessionSeat(parsed) || !parsed.roomId || !parsed.userId || !parsed.name) {
            return null;
        }
        return parsed;
    } catch {
        return null;
    }
};

/** Records the seat this tab holds, so a reload can restore it. */
export const rememberSessionSeat = (seat: SessionSeat): void => {
    sessionStorage.setItem(SESSION_SEAT_STORAGE_KEY, JSON.stringify(seat));
};

/** Drops the stored seat so the next visit opens on the lobby. */
export const forgetSessionSeat = (): void => {
    sessionStorage.removeItem(SESSION_SEAT_STORAGE_KEY);
};
