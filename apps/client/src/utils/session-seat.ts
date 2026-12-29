import {
    Avatar,
    AvatarColor,
    MAX_AVATAR_LENGTH,
    MAX_COLOR_LENGTH,
    MAX_NAME_LENGTH,
} from '@planitpoker/shared';

/** Session storage key holding the token that survives a page reload. */
const SESSION_TOKEN_STORAGE_KEY = 'planit_session_token';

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

/**
 * Storage access that tolerates a browser blocking site data.
 *
 * `sessionStorage` throws when storage is disabled or its quota is exhausted.
 * A tab that cannot remember its seat still plays: it only loses the reload
 * restore, so every failure degrades to "nothing stored".
 */
const readKey = (key: string): null | string => {
    try {
        return sessionStorage.getItem(key);
    } catch {
        return null;
    }
};

const writeKey = (key: string, value: string): void => {
    try {
        sessionStorage.setItem(key, value);
    } catch {
        // Storage unavailable: the value stays in memory for this page only.
    }
};

const eraseKey = (key: string): void => {
    try {
        sessionStorage.removeItem(key);
    } catch {
        // Nothing can have been stored, so there is nothing to drop.
    }
};

/** Guards a stored string against the limits the server accepts on join. */
const isStoredText = (value: unknown, maxLength?: number): value is string =>
    typeof value === 'string' &&
    value.trim().length > 0 &&
    (maxLength === undefined || value.length <= maxLength);

/** The server matches a room by its upper-cased code, so seats keep that form. */
const normalizeRoomCode = (value: unknown): unknown =>
    typeof value === 'string' ? value.trim().toUpperCase() : value;

/** Guards the parsed record against a value the server would reject. */
const isSessionSeat = (value: unknown): value is SessionSeat => {
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    const record = value as Record<string, unknown>;
    return (
        isStoredText(record.avatar, MAX_AVATAR_LENGTH) &&
        isStoredText(record.color, MAX_COLOR_LENGTH) &&
        isStoredText(record.name, MAX_NAME_LENGTH) &&
        isStoredText(record.roomId, MAX_NAME_LENGTH) &&
        isStoredText(record.userId)
    );
};

/** Reads the token this tab holds, or `null` when none was written. */
export const readSessionToken = (): null | string => readKey(SESSION_TOKEN_STORAGE_KEY);

/** Stores the token this tab holds, so a reload can send it back. */
export const writeSessionToken = (token: string): void =>
    writeKey(SESSION_TOKEN_STORAGE_KEY, token);

/** Drops the token this tab holds. */
export const forgetSessionToken = (): void => eraseKey(SESSION_TOKEN_STORAGE_KEY);

/** Reads the stored seat, or `null` when none was written or it is unusable. */
export const readSessionSeat = (): null | SessionSeat => {
    const raw = readKey(SESSION_SEAT_STORAGE_KEY);
    if (!raw) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed === 'object' && parsed !== null) {
            // Normalize before validating, so a code of stray whitespace and
            // case cannot pass the guard and then collapse to nothing.
            const candidate = {
                ...(parsed as Record<string, unknown>),
                roomId: normalizeRoomCode((parsed as Record<string, unknown>).roomId),
            };
            if (isSessionSeat(candidate)) {
                return candidate;
            }
        }
    } catch {
        // Unreadable JSON is dropped by the erase below, like an invalid shape.
    }
    // A record the server would refuse is dropped instead of re-read on every
    // dial, so the tab cannot stay pointed at a seat it can never restore.
    forgetSessionSeat();
    return null;
};

/** Records the seat this tab holds, so a reload can restore it. */
export const rememberSessionSeat = (seat: SessionSeat): void =>
    writeKey(
        SESSION_SEAT_STORAGE_KEY,
        JSON.stringify({ ...seat, roomId: normalizeRoomCode(seat.roomId) })
    );

/** Drops the stored seat so the next visit opens on the lobby. */
export const forgetSessionSeat = (): void => eraseKey(SESSION_SEAT_STORAGE_KEY);
