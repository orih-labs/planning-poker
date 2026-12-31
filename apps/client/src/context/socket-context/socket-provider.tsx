import {
    DeckType,
    ErrorCode,
    ErrorPayload,
    EstimateValue,
    JoinRoomPayload,
    RoomState,
    RoomStatePayload,
    RoomStatusPayload,
    ROOM_SWITCHED_CLOSE_CODE,
    SESSION_REPLACED_CLOSE_CODE,
    SessionPayload,
    WSMessageType,
} from '@planitpoker/shared';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ERROR_KEYS, TranslationKey } from '../../i18n/dictionary';
import { Translate } from '../../i18n/i18n-context';
import { useTranslation } from '../../i18n/use-translation';
import { forgetActiveRoom, readActiveRoom, rememberActiveRoom } from '../../utils/active-room';
import { chunkStoriesForImport, ImportableStory } from '../../utils/bulk-import';
import { MAX_RECONNECT_ATTEMPTS, reconnectDelay } from '../../utils/reconnect-backoff';
import {
    forgetSessionSeat,
    forgetSessionToken,
    readSessionSeat,
    readSessionToken,
    rememberSessionSeat,
    writeSessionToken,
} from '../../utils/session-seat';
import { resolveSocketUrl } from '../../utils/socket-url';
import {
    ConnectionStatus,
    SocketContext,
    SocketContextValue,
    StoredRoomStatus,
} from './socket-context';

/** What one dial of the socket should do besides opening it. */
type ConnectOptions = {
    /** Count this dial against the reconnect budget. */
    countAttempt?: boolean;
    /** Clear the waking deadline and show the in-progress status. */
    resetWaking?: boolean;
};

/**
 * How long the lobby waits for a stored-room check before falling back to the
 * join path.
 *
 * The check is an optimization, not a source of truth: if the server does not
 * answer, the switch dialog and the room-not-found fallback still work.
 */
const CHECK_ROOM_TIMEOUT_MS = 3000;

/**
 * How long a connection may stay unopened before the UI calls it a cold start.
 *
 * A free-tier backend can take tens of seconds to wake, so the form must say
 * so instead of looking frozen.
 */
const WAKE_GRACE_MS = 4000;

/** Prefix of the local storage keys binding a browser to a room's participant. */
const ROOM_TOKEN_STORAGE_PREFIX = 'planit_room_token:';

/** Narrows an untyped entry payload to a join request before it can be replayed. */
const isJoinRoomPayload = (payload: unknown): payload is JoinRoomPayload =>
    typeof payload === 'object' &&
    payload !== null &&
    typeof (payload as { name?: unknown }).name === 'string' &&
    typeof (payload as { roomId?: unknown }).roomId === 'string';

/**
 * Local storage key holding the participant token for one room.
 *
 * Unlike session storage, this survives a new tab and a re-opened invite link,
 * so the same browser rejoins its existing participant instead of minting one.
 */
const roomTokenKey = (roomId: string): string => `${ROOM_TOKEN_STORAGE_PREFIX}${roomId}`;

/**
 * Stores the token for a room in both storages.
 *
 * The write is idempotent, so it happens unconditionally whenever the token and
 * the room are known. Comparing the stored value first would only add a local
 * string comparison of a credential, which tells an attacker nothing on the
 * client, while leaving the token visible to static analysis as a compared
 * secret; writing straight through keeps it opaque there.
 *
 * @param roomId Room the token belongs to.
 * @param token Participant token to persist.
 */
const persistRoomToken = (roomId: string, token: string): void => {
    writeSessionToken(token);
    localStorage.setItem(roomTokenKey(roomId), token);
};

/**
 * True while dropping the shared room records for `roomId` cannot cost another
 * tab its session: the stored room token is absent, or still names `token`.
 *
 * `planit_room_token:<roomId>` and the active-room record are shared by every
 * tab of the browser, so a tab giving up a token it no longer holds must leave
 * them alone when they name someone else's: another tab may have reclaimed the
 * seat and written its own token, and wiping that record would cost it the
 * session and make a later manual join here mint a second participant. With no
 * stored token at all, no tab holds the room, so the records are safe to drop.
 *
 * @param roomId Room whose shared record is being checked.
 * @param token Token this tab gave up, or `null` when it held none.
 * @returns True when no tab's live token would be lost by clearing the record.
 */
const sharedRoomRecordIsSafeToDrop = (roomId: string, token: null | string): boolean => {
    const stored = localStorage.getItem(roomTokenKey(roomId));
    return stored === null || stored === token;
};

/**
 * Token of the room this browser still holds, used to end that session when a
 * different room opens. The server verifies it, so switching never relies on a
 * client-supplied identity.
 *
 * @param targetRoomId - Room being opened, excluded because it is not a switch.
 * @returns The stored token of another room, or `null` when there is none.
 */
const previousRoomTokenFor = (targetRoomId: string): string | null => {
    const activeRoom = readActiveRoom();
    if (!activeRoom || activeRoom === targetRoomId) {
        return null;
    }
    return localStorage.getItem(roomTokenKey(activeRoom));
};

/** A join the server has not answered with a `ROOM_STATE` yet. */
type PendingJoinRequest = {
    /** A `SESSION` for this join arrived on the socket that sent it. */
    answered: boolean;
    payload: JoinRoomPayload;
};

/**
 * True when a join that a socket drop left unanswered can be sent again
 * without minting a duplicate participant: its own `SESSION` arrived, or it
 * was already a `restore` (the same token binds to the same seat, so a replay
 * cannot add a roster row).
 *
 * Any other join is left alone and the next open takes the ordinary path: the
 * server may already have seated it, and sending it again would add a
 * duplicate roster row.
 *
 * @param pendingJoin - The join the drop left unanswered.
 * @param sessionToken - Session token the client holds now.
 * @returns True when the join may be replayed on the next open.
 */
const pendingJoinIsReplayable = (
    pendingJoin: PendingJoinRequest,
    sessionToken: null | string
): sessionToken is string =>
    sessionToken !== null && (pendingJoin.answered || pendingJoin.payload.restore === true);

/**
 * Status the shell starts in, from the records this tab holds.
 *
 * A seat stored together with its token means this tab reloaded while it was in
 * a room, so the shell waits for the server to hand the seat back instead of
 * drawing the lobby first.
 */
const initialStoredRoomStatus = (): StoredRoomStatus => {
    if (readSessionToken() && readSessionSeat()) {
        return 'restoring';
    }
    return readActiveRoom() ? 'checking' : 'none';
};

/** Errors that mean the room or session the client holds is gone, not merely unreachable. */
const SESSION_LOST_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
    'BANNED',
    'NO_SESSION',
    'ROOM_NOT_FOUND',
]);

/**
 * A server notice as received, kept untranslated.
 *
 * Storing the code instead of the rendered text is what lets an open notice
 * follow a language change; the provider translates it while building the
 * context value.
 */
interface ErrorNotice {
    code?: ErrorCode;
    /** Dictionary key for a notice the client raises itself. */
    key?: TranslationKey;
    /** English message the server sent, used when the code is unknown here. */
    message?: string;
}

/** Renders a notice in the active language, or `null` when there is none. */
const translateNotice = (notice: ErrorNotice | null, t: Translate): string | null => {
    if (!notice) {
        return null;
    }
    const key = notice.code
        ? (ERROR_KEYS as Partial<Record<string, TranslationKey>>)[notice.code]
        : notice.key;
    if (key) {
        return t(key);
    }
    // A code this build does not know: the server's own message is more useful
    // than the generic one, so it wins over the fallback.
    return notice.message ?? t('error.generic');
};

export const SocketProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { t } = useTranslation();
    const [roomState, setRoomState] = useState<null | RoomState>(null);
    const [currentUserId, setCurrentUserId] = useState<null | string>(null);
    const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(() =>
        typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'connecting'
    );
    const [pendingEntry, setPendingEntry] = useState<null | 'create' | 'join'>(null);
    const [storedRoomStatus, setStoredRoomStatus] =
        useState<StoredRoomStatus>(initialStoredRoomStatus);
    const [errorNotice, setErrorNotice] = useState<ErrorNotice | null>(null);
    const [isKicked, setIsKicked] = useState(false);
    const socketRef = useRef<null | WebSocket>(null);
    const reconnectAttemptRef = useRef(0);
    const sessionTokenRef = useRef<null | string>(null);
    const roomStateRef = useRef<null | RoomState>(null);
    const currentUserIdRef = useRef<null | string>(null);
    const pendingEntryRef = useRef<null | {
        kind: 'create' | 'join';
        payload: unknown;
        type: WSMessageType;
    }>(null);
    const entryInFlightRef = useRef<null | 'create' | 'join'>(null);
    /** Join the server has not answered with a `ROOM_STATE` yet. */
    const pendingJoinRef = useRef<PendingJoinRequest | null>(null);
    const wasConnectedRef = useRef(false);
    const browserOfflineRef = useRef(false);
    const connectRef = useRef<null | ((options?: ConnectOptions) => void)>(null);
    /**
     * Room of the most recent join attempt.
     *
     * A `ROOM_NOT_FOUND` for the stored active room means that session is
     * gone; the same code for a different room is a mistyped lobby code and
     * must not cost the browser the session it still holds.
     */
    const lastJoinRoomIdRef = useRef<null | string>(null);
    const checkedRoomIdRef = useRef<null | string>(null);
    const checkRoomTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    /** True between sending the automatic seat restore and the server's answer. */
    const restoreInFlightRef = useRef(false);
    /** Token sent with that restore, kept past a `SESSION` that replaces it. */
    const restoreTokenRef = useRef<null | string>(null);
    /**
     * True between leaving a room and the next accepted create or join.
     *
     * The socket stays bound to the room the user left, so broadcasts keep
     * arriving; none of them may write the seat or the active room back.
     */
    const leftRoomRef = useRef(false);

    useEffect(() => {
        sessionTokenRef.current = readSessionToken();
    }, []);

    const clearCheckRoomTimeout = useCallback(() => {
        if (checkRoomTimeoutRef.current) {
            clearTimeout(checkRoomTimeoutRef.current);
            checkRoomTimeoutRef.current = null;
        }
    }, []);

    /**
     * Drops the room binding from memory so no reconnect can re-enter it.
     *
     * Storage is left to the caller: whether a token survives depends on why
     * the room is being released.
     */
    const releaseRoom = useCallback(() => {
        roomStateRef.current = null;
        currentUserIdRef.current = null;
        setRoomState(null);
        setCurrentUserId(null);
    }, []);

    /**
     * Drops every stored binding for one room: this tab's session token, its
     * seat, and the shared room records. A confirmed missing room has no seat
     * to preserve; otherwise keep shared records that name a newer token.
     */
    const clearStoredSeat = useCallback(
        (
            roomId: string | undefined,
            token: null | string,
            policy: 'keep-active-room' | 'match-token' | 'room-gone' = 'match-token'
        ) => {
            sessionTokenRef.current = null;
            forgetSessionToken();
            forgetSessionSeat();
            if (roomId && (policy === 'room-gone' || sharedRoomRecordIsSafeToDrop(roomId, token))) {
                localStorage.removeItem(roomTokenKey(roomId));
                if (policy !== 'keep-active-room') {
                    forgetActiveRoom(roomId);
                }
            }
        },
        []
    );

    /**
     * Drops the token this tab holds for the room it is in, in both storages.
     *
     * Reads the room from the ref, so it must run before `releaseRoom`. The
     * active-room record is deliberately left alone: its only caller is the
     * switch-away close, where the room that took over owns that record.
     */
    const forgetStoredToken = useCallback(() => {
        // A tab restoring its seat has no room in memory yet; the stored seat
        // names the room whose records have to go.
        const roomId = roomStateRef.current?.id ?? readSessionSeat()?.roomId;
        clearStoredSeat(roomId, sessionTokenRef.current, 'keep-active-room');
    }, [clearStoredSeat]);

    /**
     * Drops everything that would make the next dial ask for this seat again.
     *
     * Used when the server refuses the stored seat or answers with another
     * participant. The seat and this tab's token go; the shared room records
     * are dropped only while they still name this tab's token, so a failed
     * restore cannot cost another tab its session.
     */
    const refuseSeatRestore = useCallback(
        (roomId: string | undefined, token: null | string) => {
            restoreInFlightRef.current = false;
            restoreTokenRef.current = null;
            clearStoredSeat(roomId, token);
            releaseRoom();
            lastJoinRoomIdRef.current = null;
            checkedRoomIdRef.current = null;
            clearCheckRoomTimeout();
            setStoredRoomStatus('none');
        },
        [clearCheckRoomTimeout, clearStoredSeat, releaseRoom]
    );

    const forgetSession = useCallback(() => {
        const roomId = roomStateRef.current?.id ?? readSessionSeat()?.roomId;
        // Without a session there is nothing to replay: a pending join would
        // re-enter a room this tab no longer holds a seat in.
        pendingJoinRef.current = null;
        refuseSeatRestore(roomId, sessionTokenRef.current);
    }, [refuseSeatRestore]);

    const transmit = useCallback((type: WSMessageType, payload: unknown) => {
        socketRef.current?.send(JSON.stringify({ payload, type }));
    }, []);

    /** Clears the in-flight marker, keeping a still-queued entry for the next open. */
    const resolveEntry = useCallback(() => {
        entryInFlightRef.current = null;
        if (!pendingEntryRef.current) {
            setPendingEntry(null);
        }
    }, []);

    /** Drops both the queued and the in-flight entry once it has been answered. */
    const clearEntry = useCallback(() => {
        pendingEntryRef.current = null;
        entryInFlightRef.current = null;
        setPendingEntry(null);
    }, []);

    /** Sends the queued create/join exactly once, as soon as the socket is open. */
    const flushPendingEntry = useCallback(() => {
        const entry = pendingEntryRef.current;
        if (!entry || socketRef.current?.readyState !== WebSocket.OPEN) {
            return;
        }
        pendingEntryRef.current = null;
        entryInFlightRef.current = entry.kind;
        transmit(entry.type, entry.payload);
    }, [transmit]);

    /** Marks the transport offline without hiding a terminal failure. */
    const reportOffline = useCallback(() => {
        setConnectionStatus((current) => (current === 'failed' ? current : 'offline'));
    }, []);

    /** Keeps the wake notice, terminal failure and retry available until the outage ends. */
    const reportDialing = useCallback(() => {
        const dialing = wasConnectedRef.current ? 'reconnecting' : 'connecting';
        setConnectionStatus((current) =>
            current === 'waking' || current === 'failed' ? current : dialing
        );
    }, []);

    /**
     * Queues a create/join until the transport opens.
     *
     * A second click while the first request is queued or in flight is ignored,
     * so a double tap cannot create two rooms or two participants.
     */
    const enqueueEntry = useCallback(
        (
            kind: 'create' | 'join',
            type: WSMessageType,
            payload: unknown,
            attemptedRoomId: null | string
        ) => {
            // Once a request is in flight, any further entry must wait for its
            // answer; a queued request may still be replaced by the latest one.
            if (entryInFlightRef.current !== null) {
                return;
            }
            if (pendingEntryRef.current?.kind === kind) {
                return;
            }
            // Only an accepted request may move the room the next
            // `ROOM_NOT_FOUND` is compared against.
            lastJoinRoomIdRef.current = attemptedRoomId;
            pendingEntryRef.current = { kind, payload, type };
            pendingJoinRef.current =
                kind === 'join' && isJoinRoomPayload(payload) ? { answered: false, payload } : null;
            setPendingEntry(kind);
            if (socketRef.current?.readyState === WebSocket.OPEN) {
                flushPendingEntry();
                return;
            }
            if (browserOfflineRef.current || navigator.onLine === false) {
                reportOffline();
            } else {
                reportDialing();
            }
            connectRef.current?.();
        },
        [flushPendingEntry, reportDialing, reportOffline]
    );

    const send = useCallback(
        (type: WSMessageType, payload: unknown) => {
            if (socketRef.current?.readyState === WebSocket.OPEN) {
                transmit(type, payload);
            } else {
                setErrorNotice({ key: 'error.offline' });
            }
        },
        [transmit]
    );

    /** Applies the answer to the stored-room preflight. */
    const applyRoomStatus = useCallback(
        (payload: RoomStatusPayload) => {
            if (roomStateRef.current !== null) {
                return;
            }
            if (payload.roomId !== checkedRoomIdRef.current) {
                // A late answer for a room that is no longer being checked.
                return;
            }
            checkedRoomIdRef.current = null;
            clearCheckRoomTimeout();
            if (payload.exists) {
                setStoredRoomStatus('exists');
                return;
            }
            // The stored room is gone: drop the record and every token bound to
            // it, so the lobby no longer offers a session that cannot rejoin.
            clearStoredSeat(payload.roomId, null, 'room-gone');
            lastJoinRoomIdRef.current = null;
            setStoredRoomStatus('gone');
        },
        [clearCheckRoomTimeout, clearStoredSeat]
    );

    /**
     * Asks the server whether the room the browser remembers still exists.
     *
     * The check is a preflight, not a source of truth: if it times out the
     * client keeps the session and falls back to the normal switch/join path,
     * whose `ROOM_NOT_FOUND` handling clears a room that disappeared meanwhile.
     */
    const requestRoomStatus = useCallback(() => {
        const activeRoomId = readActiveRoom();
        if (!activeRoomId || roomStateRef.current !== null) {
            setStoredRoomStatus('none');
            return;
        }
        setStoredRoomStatus('checking');
        checkedRoomIdRef.current = activeRoomId;
        clearCheckRoomTimeout();
        checkRoomTimeoutRef.current = setTimeout(() => {
            if (checkedRoomIdRef.current !== activeRoomId) {
                return;
            }
            checkedRoomIdRef.current = null;
            setStoredRoomStatus('exists');
        }, CHECK_ROOM_TIMEOUT_MS);
        send('CHECK_ROOM', { roomId: activeRoomId });
    }, [clearCheckRoomTimeout, send]);

    /** Status the shell falls back to while it waits for a dropped transport. */
    const statusAfterDrop = useCallback((): StoredRoomStatus => {
        if (roomStateRef.current !== null) {
            return 'none';
        }
        if (sessionTokenRef.current !== null && readSessionSeat()) {
            return 'restoring';
        }
        return readActiveRoom() ? 'checking' : 'none';
    }, []);

    /** Applies a `ROOM_STATE` broadcast: refs, rendered state, token, entry notice and self id. */
    const applyRoomState = useCallback(
        (payload: RoomStatePayload) => {
            const isEnteringRoom = roomStateRef.current === null;
            // A create or join is still waiting for this answer: that makes it
            // a deliberate entry, which ends the state a leave left behind.
            const answersEntry = entryInFlightRef.current !== null;
            const restoreInFlight = restoreInFlightRef.current;
            restoreInFlightRef.current = false;
            // A reloaded tab only re-enters as the seat it asked back for. An
            // answer that names another participant — or none at all — means
            // the stored token no longer proves that seat (revoked or unknown),
            // so the restore failed: drop the stored session instead of
            // adopting the fresh identity the server handed out, and let the
            // tab fall back to the lobby. The socket is closed so the server
            // releases that seat too. A user who joined by hand keeps the
            // identity the server issued, because no restore was in flight.
            const seat = restoreInFlight ? readSessionSeat() : null;
            // Read once: the refusal below clears the ref, and the seat it
            // proves is the token this answer was asked with.
            const restoreToken = restoreTokenRef.current;
            // A different room means the user joined by hand while the restore
            // was in flight; the answer is for that join, not for the seat.
            const isForeignSeat =
                seat !== null &&
                payload.roomState.id === seat.roomId &&
                payload.currentUserId !== seat.userId;
            if (isForeignSeat) {
                refuseSeatRestore(seat.roomId, restoreToken);
                setErrorNotice({ key: 'session.stale' });
                socketRef.current?.close();
                return;
            }
            restoreTokenRef.current = null;
            if (answersEntry) {
                leftRoomRef.current = false;
            }
            roomStateRef.current = payload.roomState;
            setRoomState(payload.roomState);
            if (sessionTokenRef.current) {
                persistRoomToken(payload.roomState.id, sessionTokenRef.current);
            }
            if (!leftRoomRef.current) {
                rememberActiveRoom(payload.roomState.id);
            }
            if (isEnteringRoom) {
                // A notice raised on the lobby (a stale room code, a
                // rate limit) must not follow the user into the room
                // they just entered; notices raised inside a room stay.
                setErrorNotice(null);
            }
            if (payload.currentUserId) {
                currentUserIdRef.current = payload.currentUserId;
                setCurrentUserId(payload.currentUserId);
            }
            // The seat this tab holds is what a reload restores from, so it is
            // recorded whenever the server confirms the participant is present.
            const self = payload.roomState.participants.find(
                (participant) => participant.id === currentUserIdRef.current
            );
            if (!leftRoomRef.current && self && sessionTokenRef.current) {
                rememberSessionSeat({
                    avatar: self.avatar,
                    color: self.color,
                    name: self.name,
                    roomId: payload.roomState.id,
                    userId: self.id,
                });
            }
            // A room state means the queued create/join was accepted, and it
            // answers the pending join when it names that room; a state for
            // another room leaves the pending join armed for its own answer.
            if (pendingJoinRef.current?.payload.roomId === payload.roomState.id) {
                pendingJoinRef.current = null;
            }
            lastJoinRoomIdRef.current = null;
            checkedRoomIdRef.current = null;
            clearCheckRoomTimeout();
            setStoredRoomStatus('none');
            clearEntry();
        },
        [clearCheckRoomTimeout, clearEntry, refuseSeatRestore]
    );

    /** Applies a `SESSION` message: the issued token and the participant it was bound to. */
    const applySession = useCallback((payload: SessionPayload) => {
        sessionTokenRef.current = payload.sessionToken;
        writeSessionToken(payload.sessionToken);
        // The token names the room it was issued for, so the pending join is
        // proven only by a `SESSION` for its own room: an automatic rejoin's
        // session, or a refused join (which gets an `ERROR`, never a `SESSION`),
        // cannot arm a replay.
        const pendingJoin = pendingJoinRef.current;
        if (pendingJoin !== null && pendingJoin.payload.roomId === payload.roomId) {
            pendingJoin.answered = true;
        }
        // The room token record is written by the `ROOM_STATE` that names its
        // room, so a session arriving mid-switch never lands under the room
        // still on screen.
        if (payload.userId) {
            currentUserIdRef.current = payload.userId;
            setCurrentUserId(payload.userId);
        }
    }, []);

    /** Surfaces an `ERROR` notice and drops the session when its code means the session is gone. */
    const applyServerError = useCallback(
        (payload: ErrorPayload) => {
            // A refused join is dead: it must not arm a replay on the next drop.
            if (entryInFlightRef.current === 'join') {
                pendingJoinRef.current = null;
            }
            // The server answered the entry request, so its spinner must stop
            // even when the answer is a rejection the user has to correct.
            clearEntry();
            setErrorNotice({
                code: payload.code,
                message: payload.message,
            });
            const { code } = payload;
            const attemptedRoomId = lastJoinRoomIdRef.current;
            const restoreInFlight = restoreInFlightRef.current;
            restoreInFlightRef.current = false;
            /** A reloaded tab whose automatic seat restore the server refused. */
            const restoringSeat = restoreInFlight ? readSessionSeat() : null;
            // The stored active room is only a convenience, not a claim. When
            // the server says that exact room is gone, drop the record and its
            // token so the lobby stops offering a session that cannot rejoin.
            // A `ROOM_NOT_FOUND` for a different code is a mistyped lobby code
            // and must keep the session the browser still holds.
            const isStaleActiveRoom =
                code === 'ROOM_NOT_FOUND' &&
                roomStateRef.current === null &&
                attemptedRoomId !== null &&
                attemptedRoomId === readActiveRoom();
            if (isStaleActiveRoom) {
                clearStoredSeat(attemptedRoomId, null, 'room-gone');
                lastJoinRoomIdRef.current = null;
                checkedRoomIdRef.current = null;
                clearCheckRoomTimeout();
                setStoredRoomStatus('gone');
                setErrorNotice({ key: 'session.stale' });
            }
            // `ROOM_NOT_FOUND` only means the session is gone when the client still holds
            // that room: a mistyped lobby code must not drop the token of the room the
            // user left. `BANNED` and `NO_SESSION` always end the session.
            const isSessionLost =
                code !== undefined &&
                SESSION_LOST_CODES.has(code) &&
                (code !== 'ROOM_NOT_FOUND' || roomStateRef.current !== null);
            if (isSessionLost) {
                forgetSession();
                return;
            }
            // Any other refusal of an automatic restore — a locked room, a rate
            // limit — cannot be retried by another reload either: the stored
            // seat and its tokens go with it so the next dial opens on the
            // lobby instead of asking again for a seat the server just refused.
            if (restoringSeat && !isStaleActiveRoom) {
                refuseSeatRestore(restoringSeat.roomId, restoreTokenRef.current);
            }
        },
        [clearCheckRoomTimeout, clearEntry, clearStoredSeat, forgetSession, refuseSeatRestore]
    );

    useEffect(() => {
        let isMounted = true;
        let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
        let wakingTimeout: ReturnType<typeof setTimeout> | 'elapsed' | null = null;

        const clearWakingTimeout = () => {
            if (wakingTimeout !== null && wakingTimeout !== 'elapsed') {
                clearTimeout(wakingTimeout);
            }
            wakingTimeout = null;
        };

        const scheduleWaking = () => {
            // The deadline belongs to the outage, not to an individual dial:
            // resetting it on every failed reconnect would keep the banner in
            // `connecting` forever when dials fail faster than the grace period.
            if (wakingTimeout !== null) {
                return;
            }
            wakingTimeout = setTimeout(() => {
                wakingTimeout = 'elapsed';
                if (!isMounted) {
                    return;
                }
                setConnectionStatus((current) =>
                    current === 'connected' || current === 'offline' || current === 'failed'
                        ? current
                        : 'waking'
                );
            }, WAKE_GRACE_MS);
        };

        const connect = ({ countAttempt = false, resetWaking = false }: ConnectOptions = {}) => {
            if (reconnectTimeout) {
                clearTimeout(reconnectTimeout);
                reconnectTimeout = null;
            }
            if (!isMounted) {
                return;
            }
            if (browserOfflineRef.current || navigator.onLine === false) {
                return;
            }
            if (
                socketRef.current &&
                (socketRef.current.readyState === WebSocket.OPEN ||
                    socketRef.current.readyState === WebSocket.CONNECTING)
            ) {
                return;
            }
            if (resetWaking) {
                clearWakingTimeout();
                setConnectionStatus(wasConnectedRef.current ? 'reconnecting' : 'connecting');
            }
            if (countAttempt) {
                reconnectAttemptRef.current += 1;
            }

            const wsUrl = resolveSocketUrl({
                configuredUrl: import.meta.env.VITE_WS_URL,
                isDev: import.meta.env.DEV,
                location: window.location,
            });

            const ws = new WebSocket(wsUrl);
            socketRef.current = ws;
            scheduleWaking();

            ws.onopen = () => {
                if (!isMounted || socketRef.current !== ws) {
                    return;
                }
                clearWakingTimeout();
                reconnectAttemptRef.current = 0;
                wasConnectedRef.current = true;
                setConnectionStatus('connected');
                setErrorNotice(null);

                // A fresh dial answers one thing only, so the restore flag
                // starts clear and is raised again only below.
                restoreInFlightRef.current = false;
                // The action the user took while the socket was opening runs
                // now, exactly once.
                flushPendingEntry();
                // A reload can race a request the user entered by hand: when
                // that request is already in flight, this open answers it and
                // must not ask for the stored seat as well.
                if (entryInFlightRef.current !== null) {
                    setStoredRoomStatus('none');
                    return;
                }

                const room = roomStateRef.current;
                const userId = currentUserIdRef.current;
                const token = sessionTokenRef.current;
                // A join the server had not answered with a `ROOM_STATE` before
                // the drop is replayed only when the server can bind it to a
                // seat; otherwise the ordinary path below runs. The status is
                // still `checking` or `restoring` after the drop, so the replay
                // clears it the way a queued entry does: the room check is not
                // what this open is waiting for.
                const pendingJoin = pendingJoinRef.current;
                if (pendingJoin && pendingJoinIsReplayable(pendingJoin, token)) {
                    lastJoinRoomIdRef.current = pendingJoin.payload.roomId;
                    // The replay is the join the user is still waiting for, so
                    // it carries the same in-flight marker and spinner an
                    // untouched request would: the duplicate-entry guard stays
                    // armed and its answer still counts as a deliberate entry.
                    entryInFlightRef.current = 'join';
                    setPendingEntry('join');
                    setStoredRoomStatus('none');
                    // The replay carries `restore`, so a second drop before
                    // its answer replays the same token for the same seat.
                    const replay: JoinRoomPayload = {
                        ...pendingJoin.payload,
                        // A replayed join resumes a seat this tab already held:
                        // a token that no longer proves it must be refused
                        // rather than seating a second participant.
                        restore: true,
                        sessionToken: token,
                        userId: userId ?? pendingJoin.payload.userId,
                    };
                    pendingJoinRef.current = { answered: false, payload: replay };
                    send('JOIN_ROOM', replay);
                    return;
                }
                // The join is answered, abandoned or unprovable: the ordinary
                // path takes over, so it must not stay armed for a later open.
                pendingJoinRef.current = null;
                const self = room?.participants.find((participant) => participant.id === userId);
                if (room && token && userId && self) {
                    lastJoinRoomIdRef.current = room.id;
                    send('JOIN_ROOM', {
                        avatar: self.avatar,
                        color: self.color,
                        name: self.name,
                        roomId: room.id,
                        sessionToken: token,
                        userId,
                    });
                    return;
                }
                // A reloaded tab has no room in memory, only the seat it stored.
                // Asking for it back is the join the reconnect path already makes.
                if (token) {
                    const seat = readSessionSeat();
                    if (seat) {
                        lastJoinRoomIdRef.current = seat.roomId;
                        restoreInFlightRef.current = true;
                        restoreTokenRef.current = token;
                        setStoredRoomStatus('restoring');
                        send('JOIN_ROOM', {
                            avatar: seat.avatar,
                            color: seat.color,
                            name: seat.name,
                            restore: true,
                            roomId: seat.roomId,
                            sessionToken: token,
                            userId: seat.userId,
                        });
                        return;
                    }
                }
                // A fresh lobby page asks whether the room it remembers still
                // exists before offering to re-enter it.
                requestRoomStatus();
            };

            ws.onmessage = (event) => {
                if (!isMounted || socketRef.current !== ws) {
                    return;
                }
                try {
                    const { payload, type } = JSON.parse(event.data);
                    if (type === 'ROOM_STATE') {
                        applyRoomState(payload);
                    } else if (type === 'SESSION') {
                        applySession(payload);
                    } else if (type === 'ROOM_STATUS') {
                        applyRoomStatus(payload);
                    } else if (type === 'KICKED') {
                        forgetSession();
                        setIsKicked(true);
                    } else if (type === 'ERROR') {
                        applyServerError(payload);
                    }
                } catch (err) {
                    console.error('Failed to parse WS payload:', err);
                }
            };

            ws.onclose = (event) => {
                if (!isMounted || socketRef.current !== ws) {
                    return;
                }
                resolveEntry();
                clearCheckRoomTimeout();
                checkedRoomIdRef.current = null;
                if (event.code === SESSION_REPLACED_CLOSE_CODE) {
                    // Another tab of this browser took the participant over. Hand
                    // the room over, keep the stored token for the tab that owns
                    // it, and stay put instead of fighting for the socket.
                    clearWakingTimeout();
                    setConnectionStatus('offline');
                    // The seat now belongs to the tab that took it over, so a
                    // reload here must not ask for it back.
                    restoreInFlightRef.current = false;
                    forgetSessionSeat();
                    releaseRoom();
                    setStoredRoomStatus('none');
                    setErrorNotice({ key: 'session.replaced' });
                    // The seat, and the join that asked for it, are gone: a
                    // later dial must not replay it.
                    pendingJoinRef.current = null;
                    return;
                }
                if (event.code === ROOM_SWITCHED_CLOSE_CODE) {
                    // The same browser confirmed a switch to another room, so the
                    // server removed this participant: the token this tab holds is
                    // dead and must not be replayed. The room that took over owns
                    // `planit_active_room`, so that record stays untouched.
                    clearWakingTimeout();
                    setConnectionStatus('offline');
                    restoreInFlightRef.current = false;
                    forgetStoredToken();
                    releaseRoom();
                    setStoredRoomStatus('none');
                    setErrorNotice({ key: 'session.moved' });
                    // The tab that took over owns the room now; this one has
                    // nothing left to join.
                    pendingJoinRef.current = null;
                    return;
                }
                if (browserOfflineRef.current) {
                    // The online event owns the next dial; reconnecting in the
                    // background while the browser is offline only spins. The
                    // terminal close codes above still ran their cleanup first.
                    clearWakingTimeout();
                    reportOffline();
                    return;
                }
                const attempt = reconnectAttemptRef.current;
                if (attempt >= MAX_RECONNECT_ATTEMPTS) {
                    clearWakingTimeout();
                    setConnectionStatus('failed');
                    return;
                }
                // The attempt counts when it dials, not when it is scheduled, so
                // an offline gap does not consume the budget.
                reportDialing();
                // Re-check the remembered room after the reconnect, so a room
                // that disappeared while the socket was down is not offered.
                setStoredRoomStatus(statusAfterDrop());
                // Keep the deadline from the first failed dial: a reconnect
                // attempt that fails quickly must not push `waking` out again.
                scheduleWaking();
                reconnectTimeout = setTimeout(
                    () => connect({ countAttempt: true }),
                    reconnectDelay(attempt)
                );
            };

            ws.onerror = (err) => {
                if (!isMounted || socketRef.current !== ws) {
                    return;
                }
                console.error('WebSocket connection error:', err);
                if (browserOfflineRef.current) {
                    reportOffline();
                    return;
                }
                reportDialing();
                scheduleWaking();
            };
        };

        connectRef.current = connect;

        const handleOffline = () => {
            browserOfflineRef.current = true;
            clearWakingTimeout();
            if (isMounted) {
                // A terminal failure stays until the user retries or reloads.
                reportOffline();
            }
        };

        const handleOnline = () => {
            browserOfflineRef.current = false;
            if (!isMounted) {
                return;
            }
            if (socketRef.current?.readyState === WebSocket.OPEN) {
                setConnectionStatus('connected');
                return;
            }
            // A dial still opening can finish on its own, so the spent budget
            // only fails a transport that is not already dialing.
            if (
                socketRef.current?.readyState !== WebSocket.CONNECTING &&
                reconnectAttemptRef.current >= MAX_RECONNECT_ATTEMPTS
            ) {
                setConnectionStatus('failed');
                return;
            }
            reportDialing();
            scheduleWaking();
            connect({ countAttempt: true });
        };

        window.addEventListener('offline', handleOffline);
        window.addEventListener('online', handleOnline);
        connect();

        return () => {
            isMounted = false;
            connectRef.current = null;
            window.removeEventListener('offline', handleOffline);
            window.removeEventListener('online', handleOnline);
            if (reconnectTimeout) {
                clearTimeout(reconnectTimeout);
            }
            clearWakingTimeout();
            clearCheckRoomTimeout();
            if (socketRef.current) {
                socketRef.current.close();
            }
        };
    }, [
        applyRoomState,
        applyRoomStatus,
        applyServerError,
        applySession,
        clearCheckRoomTimeout,
        flushPendingEntry,
        forgetSession,
        forgetStoredToken,
        releaseRoom,
        reportDialing,
        reportOffline,
        requestRoomStatus,
        resolveEntry,
        send,
        statusAfterDrop,
    ]);

    const createRoom = useCallback(
        (
            name: string,
            avatar: string,
            color: string,
            title?: string,
            deckType: DeckType = 'fibonacci',
            customDeck?: (number | string)[]
        ) => {
            enqueueEntry(
                'create',
                'CREATE_ROOM',
                {
                    avatar,
                    color,
                    customDeck,
                    deckType,
                    name,
                    previousRoomToken: previousRoomTokenFor(''),
                    title,
                },
                null
            );
        },
        [enqueueEntry]
    );

    const joinRoom = useCallback(
        (roomId: string, name: string, avatar: string, color: string) => {
            // Room codes are case-insensitive for the user but canonical on the
            // server. Normalizing once keeps the stored-token lookup aligned with
            // the key written when the room was entered; otherwise a lowercase
            // code misses the token and mints a second participant.
            const normalizedRoomId = roomId.trim().toUpperCase();

            enqueueEntry(
                'join',
                'JOIN_ROOM',
                {
                    avatar,
                    color,
                    name,
                    previousRoomToken: previousRoomTokenFor(normalizedRoomId),
                    roomId: normalizedRoomId,
                    sessionToken:
                        sessionTokenRef.current ??
                        localStorage.getItem(roomTokenKey(normalizedRoomId)),
                    userId: currentUserId,
                },
                normalizedRoomId
            );
        },
        [currentUserId, enqueueEntry]
    );

    const updateRoomTitle = useCallback(
        (title: string) => {
            send('UPDATE_ROOM_TITLE', { title });
        },
        [send]
    );

    const toggleLockRoom = useCallback(() => {
        send('TOGGLE_LOCK_ROOM', {});
    }, [send]);

    const toggleAutoReveal = useCallback(() => {
        send('TOGGLE_AUTO_REVEAL', {});
    }, [send]);

    const startTimer = useCallback(
        (duration = 60) => {
            send('START_TIMER', { duration });
        },
        [send]
    );

    const pauseTimer = useCallback(() => {
        send('PAUSE_TIMER', {});
    }, [send]);

    const resetTimer = useCallback(() => {
        send('RESET_TIMER', {});
    }, [send]);

    const submitVote = useCallback(
        (vote: number | string) => {
            send('VOTE', { vote });
        },
        [send]
    );

    const revealVotes = useCallback(() => {
        send('REVEAL_VOTES', {});
    }, [send]);

    const resetVotes = useCallback(() => {
        send('RESET_VOTES', {});
    }, [send]);

    const toggleSpectator = useCallback(() => {
        send('TOGGLE_SPECTATOR', {});
    }, [send]);

    const toggleUserRole = useCallback(
        (targetUserId: string) => {
            send('TOGGLE_USER_ROLE', { targetUserId });
        },
        [send]
    );

    const kickParticipant = useCallback(
        (targetUserId: string) => {
            send('KICK_PARTICIPANT', { targetUserId });
        },
        [send]
    );

    const promoteCoAdmin = useCallback(
        (targetUserId: string) => {
            send('PROMOTE_COADMIN', { targetUserId });
        },
        [send]
    );

    const transferAdmin = useCallback(
        (targetUserId: string) => {
            send('TRANSFER_ADMIN', { targetUserId });
        },
        [send]
    );

    const addStory = useCallback(
        (title: string, description?: string) => {
            send('ADD_STORY', { description, title });
        },
        [send]
    );

    const bulkAddStories = useCallback(
        (stories: ImportableStory[]) => {
            // A full import is several times larger than one WebSocket frame
            // accepts, so it travels as a sequence of frame-sized messages.
            chunkStoriesForImport(stories).forEach((batch) => {
                send('BULK_ADD_STORIES', { stories: batch });
            });
        },
        [send]
    );

    const setCurrentStory = useCallback(
        (storyIndex: number) => {
            send('SET_CURRENT_STORY', { storyIndex });
        },
        [send]
    );

    const updateStoryEstimate = useCallback(
        (storyId: string, estimate: EstimateValue) => {
            send('UPDATE_STORY_ESTIMATE', { estimate, storyId });
        },
        [send]
    );

    const deleteStory = useCallback(
        (storyId: string) => {
            send('DELETE_STORY', { storyId });
        },
        [send]
    );

    const changeDeck = useCallback(
        (deckType: DeckType, customDeck?: (number | string)[]) => {
            send('CHANGE_DECK', { customDeck, deckType });
        },
        [send]
    );

    const endSession = useCallback(() => {
        send('END_SESSION', {});
    }, [send]);

    const leaveRoom = useCallback(() => {
        // Leaving is client-side only: no LEAVE message exists, so the server
        // keeps this participant bound to the socket and only the session token
        // can rebind it. The token therefore survives, while the room refs are
        // cleared so `onopen` cannot re-enter the room on its own. The browser
        // itself is free again, so the active-room record is dropped.
        const roomId = roomStateRef.current?.id ?? readSessionSeat()?.roomId;
        if (roomId) {
            forgetActiveRoom(roomId);
        }
        // A reload after leaving must land on the lobby, not restore the seat.
        leftRoomRef.current = true;
        pendingJoinRef.current = null;
        restoreInFlightRef.current = false;
        restoreTokenRef.current = null;
        forgetSessionSeat();
        releaseRoom();
        checkedRoomIdRef.current = null;
        clearCheckRoomTimeout();
        setStoredRoomStatus('none');
        window.location.hash = '';
    }, [clearCheckRoomTimeout, releaseRoom]);

    const clearError = useCallback(() => setErrorNotice(null), []);
    const clearKickedMessage = useCallback(() => setIsKicked(false), []);

    /**
     * Abandons the current dial and starts a fresh one.
     *
     * A WebSocket that stays in `CONNECTING` on a sleeping backend can sit
     * there for a long time; the retry gives the user a way out without a
     * reload. The stale socket's handlers are ignored by the identity guard in
     * the connection effect.
     */
    const retryConnection = useCallback(() => {
        if (
            browserOfflineRef.current ||
            (typeof navigator !== 'undefined' && navigator.onLine === false)
        ) {
            // A terminal failure stays until the browser is back online and the
            // user retries, so the Reload button does not vanish behind it.
            reportOffline();
            return;
        }
        const socket = socketRef.current;
        if (socket?.readyState === WebSocket.OPEN) {
            return;
        }
        // A request already handed to this socket may have reached the server.
        // Re-sending it automatically could create a second room, so the retry
        // only releases the abandoned marker and spinner; the user can submit
        // a fresh request once the replacement socket is connected.
        resolveEntry();
        clearCheckRoomTimeout();
        checkedRoomIdRef.current = null;
        reconnectAttemptRef.current = 0;
        socketRef.current = null;
        try {
            socket?.close();
        } catch {
            // Closing a socket that is still connecting can throw; the fresh
            // dial below is what matters.
        }
        // connect() clears the wake deadline and reports the dialing state.
        connectRef.current?.({ resetWaking: true });
    }, [clearCheckRoomTimeout, reportOffline, resolveEntry]);

    /** Asks the server to drop every participant who is no longer connected. */
    const clearOfflineParticipants = useCallback(() => {
        send('CLEAR_OFFLINE_PARTICIPANTS', {});
    }, [send]);

    // Translation happens while the context value is built, not in the socket
    // handler: a notice already on screen follows a language change instead of
    // freezing in the language it arrived in.
    const contextValue = useMemo<SocketContextValue>(() => {
        const host = roomState?.hostId === currentUserId;
        const currentParticipant = roomState?.participants.find((p) => p.id === currentUserId);
        const error = translateNotice(errorNotice, t);
        const isConnected = connectionStatus === 'connected';
        const kickedMessage = isKicked ? t('notice.kicked') : null;

        return {
            addStory,
            bulkAddStories,
            changeDeck,
            clearError,
            clearKickedMessage,
            clearOfflineParticipants,
            connectionStatus,
            createRoom,
            currentUserId,
            deleteStory,
            endSession,
            error,
            isAdmin: host || !!currentParticipant?.isAdmin,
            isConnected,
            isHost: host,
            joinRoom,
            kickedMessage,
            kickParticipant,
            leaveRoom,
            pauseTimer,
            pendingEntry,
            promoteCoAdmin,
            resetTimer,
            resetVotes,
            retryConnection,
            revealVotes,
            roomState,
            setCurrentStory,
            startTimer,
            storedRoomStatus,
            submitVote,
            toggleAutoReveal,
            toggleLockRoom,
            toggleSpectator,
            toggleUserRole,
            transferAdmin,
            updateRoomTitle,
            updateStoryEstimate,
        };
    }, [
        addStory,
        bulkAddStories,
        changeDeck,
        clearError,
        clearKickedMessage,
        clearOfflineParticipants,
        connectionStatus,
        createRoom,
        currentUserId,
        deleteStory,
        endSession,
        errorNotice,
        isKicked,
        joinRoom,
        kickParticipant,
        leaveRoom,
        pauseTimer,
        pendingEntry,
        promoteCoAdmin,
        resetTimer,
        resetVotes,
        retryConnection,
        revealVotes,
        roomState,
        setCurrentStory,
        startTimer,
        storedRoomStatus,
        submitVote,
        t,
        toggleAutoReveal,
        toggleLockRoom,
        toggleSpectator,
        toggleUserRole,
        transferAdmin,
        updateRoomTitle,
        updateStoryEstimate,
    ]);

    return <SocketContext value={contextValue}>{children}</SocketContext>;
};
