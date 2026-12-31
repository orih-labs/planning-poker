import { Participant, RoomState } from '@planitpoker/shared';
import { act, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n/i18n-provider';
import {
    MAX_RECONNECT_ATTEMPTS,
    RECONNECT_MAX_DELAY_MS,
    reconnectDelay,
} from '../../utils/reconnect-backoff';
import { SocketProvider } from './socket-provider';
import { useSocket } from './use-socket';

/** Minimal stand-in for the browser WebSocket, driven by the test. */
class FakeWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    static instances: FakeWebSocket[] = [];

    readonly url: string;
    readyState = FakeWebSocket.CONNECTING;
    sent: string[] = [];
    onclose: ((event: { code: number }) => void) | null = null;
    onerror: ((error: unknown) => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onopen: (() => void) | null = null;

    constructor(url: string) {
        this.url = url;
        FakeWebSocket.instances.push(this);
    }

    close(): void {
        this.readyState = FakeWebSocket.CLOSED;
    }

    /** Simulates the transport dropping: the browser fires `close`. */
    drop(): void {
        this.dropWithCode(1006);
    }

    /** Simulates the server closing the socket with a specific close code. */
    dropWithCode(code: number): void {
        this.readyState = FakeWebSocket.CLOSED;
        this.onclose?.({ code });
    }

    /** Simulates the server accepting the connection. */
    open(): void {
        this.readyState = FakeWebSocket.OPEN;
        this.onopen?.();
    }

    receive(payload: unknown): void {
        this.onmessage?.({ data: JSON.stringify(payload) });
    }

    send(data: string): void {
        this.sent.push(data);
    }
}

const participant: Participant = {
    avatar: '🦊',
    color: '#000000',
    hasVoted: false,
    id: 'u1',
    isAdmin: false,
    isHost: true,
    isOnline: true,
    isSpectator: false,
    name: 'Ana',
    vote: null,
};

const room: RoomState = {
    activeDeck: [1, 2, 3, 5, 8],
    autoReveal: false,
    createdAt: Date.now(),
    currentStoryIndex: 0,
    deckType: 'fibonacci',
    endedAt: null,
    hostId: 'u1',
    id: 'ROOM01',
    isEnded: false,
    isLocked: false,
    participants: [participant],
    stories: [],
    timer: null,
    title: 'Sprint 10',
    votesRevealed: false,
};

/** Renders the connection state the provider exposes. */
const Probe = () => {
    const {
        connectionStatus,
        createRoom,
        currentUserId,
        error,
        joinRoom,
        leaveRoom,
        pendingEntry,
        retryConnection,
        roomState,
        storedRoomStatus,
    } = useSocket();
    return (
        <>
            <span>{roomState ? 'room' : 'lobby'}</span>
            <span>{error ?? ''}</span>
            <span data-testid="connection">{connectionStatus}</span>
            <span data-testid="pending">{pendingEntry ?? 'none'}</span>
            <span data-testid="stored-room">{storedRoomStatus}</span>
            <span data-testid="room-id">{roomState?.id ?? ''}</span>
            <span data-testid="user-id">{currentUserId ?? ''}</span>
            <button onClick={leaveRoom} type="button">
                leave
            </button>
            <button onClick={() => createRoom('Ana', 'avatar-1', '#1890ff')} type="button">
                create
            </button>
            <button onClick={retryConnection} type="button">
                retry
            </button>
            <button onClick={() => joinRoom('ROOM01', 'Ana', 'avatar-1', '#1890ff')} type="button">
                join
            </button>
            <button onClick={() => joinRoom('room01', 'Ana', 'avatar-1', '#1890ff')} type="button">
                join-lowercase
            </button>
            <button onClick={() => joinRoom('ROOM02', 'Ana', 'avatar-1', '#1890ff')} type="button">
                join-other
            </button>
        </>
    );
};

const renderProbe = () =>
    render(
        <I18nProvider>
            <SocketProvider>
                <Probe />
            </SocketProvider>
        </I18nProvider>
    );

/** Opens the first socket and puts the client inside a room with a token. */
const enterRoom = (): FakeWebSocket => {
    const socket = FakeWebSocket.instances[0];
    act(() => {
        socket.open();
    });
    act(() => {
        socket.receive({
            payload: { roomId: 'ROOM01', sessionToken: 'tok', userId: 'u1' },
            type: 'SESSION',
        });
    });
    act(() => {
        socket.receive({
            payload: { currentUserId: 'u1', roomState: room },
            type: 'ROOM_STATE',
        });
    });
    return socket;
};

const storedSeat = {
    avatar: '🦊',
    color: '#000000',
    name: 'Ana',
    roomId: 'ROOM01',
    userId: 'u1',
};

/** Leaves the storages a reloaded tab finds, then mounts the provider. */
const seedStoredSeat = (): void => {
    localStorage.setItem('planit_active_room', 'ROOM01');
    localStorage.setItem('planit_room_token:ROOM01', 'tok');
    sessionStorage.setItem('planit_session_token', 'tok');
    sessionStorage.setItem('planit_session_seat', JSON.stringify(storedSeat));
    renderProbe();
};

const openSocket = (): FakeWebSocket => {
    const socket = FakeWebSocket.instances[0];
    act(() => {
        socket.open();
    });
    return socket;
};

describe('SocketProvider reconnection', () => {
    let randomSpy: { mockReturnValue: (value: number) => void };

    beforeEach(() => {
        vi.useFakeTimers();
        // Worst-case jitter keeps the timing assertions deterministic.
        randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0);
        FakeWebSocket.instances = [];
        vi.stubGlobal('WebSocket', FakeWebSocket);
        sessionStorage.clear();
        localStorage.clear();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    const connect = (socket: FakeWebSocket): void => {
        act(() => {
            socket.open();
        });
    };

    const exhaustReconnectBudget = (): void => {
        randomSpy.mockReturnValue(1);
        renderProbe();
        connect(FakeWebSocket.instances[0]);

        for (let attempt = 0; attempt < MAX_RECONNECT_ATTEMPTS; attempt += 1) {
            act(() => {
                FakeWebSocket.instances[attempt].drop();
            });
            act(() => {
                vi.advanceTimersByTime(reconnectDelay(attempt));
            });
        }
    };

    const dropLastDial = (): void => {
        act(() => {
            FakeWebSocket.instances[MAX_RECONNECT_ATTEMPTS].drop();
        });
    };

    const browserEvent = (type: 'offline' | 'online'): void => {
        act(() => {
            window.dispatchEvent(new Event(type));
        });
    };

    const clickButton = (name: string): void => {
        act(() => {
            screen.getByRole('button', { name }).click();
        });
    };

    /** Drops the open socket, waits out the backoff and returns the next dial. */
    const redial = (): FakeWebSocket => {
        act(() => {
            FakeWebSocket.instances[FakeWebSocket.instances.length - 1].drop();
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });
        const socket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
        act(() => {
            socket.open();
        });
        return socket;
    };

    const expectConnection = (status: string): void => {
        expect(screen.getByTestId('connection')).toHaveTextContent(status);
    };

    it('sends nothing on a first connection, before a room exists', () => {
        renderProbe();

        act(() => {
            FakeWebSocket.instances[0].open();
        });

        expect(FakeWebSocket.instances[0].sent).toEqual([]);
    });

    it('rejoins with the stored session after the transport drops', () => {
        renderProbe();
        const first = enterRoom();

        act(() => {
            first.drop();
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });

        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });

        expect(JSON.parse(second.sent[0])).toEqual({
            payload: {
                avatar: '🦊',
                color: '#000000',
                name: 'Ana',
                roomId: 'ROOM01',
                sessionToken: 'tok',
                userId: 'u1',
            },
            type: 'JOIN_ROOM',
        });
    });

    it('asks the server for the stored seat on connect after a reload', () => {
        seedStoredSeat();
        expect(screen.getByTestId('stored-room')).toHaveTextContent('restoring');

        const socket = openSocket();

        expect(JSON.parse(socket.sent[0])).toEqual({
            payload: {
                avatar: '🦊',
                color: '#000000',
                name: 'Ana',
                restore: true,
                roomId: 'ROOM01',
                sessionToken: 'tok',
                userId: 'u1',
            },
            type: 'JOIN_ROOM',
        });
    });

    it('waits no longer than a lobby when the stored seat fails its validator', () => {
        localStorage.setItem('planit_active_room', 'ROOM01');
        localStorage.setItem('planit_room_token:ROOM01', 'tok');
        sessionStorage.setItem('planit_session_token', 'tok');
        sessionStorage.setItem(
            'planit_session_seat',
            JSON.stringify({ ...storedSeat, name: 'x'.repeat(200) })
        );
        renderProbe();

        expect(screen.getByTestId('stored-room')).not.toHaveTextContent('restoring');
        expect(sessionStorage.getItem('planit_session_seat')).toBeNull();

        const socket = openSocket();

        expect(JSON.parse(socket.sent[0]).type).toBe('CHECK_ROOM');
    });

    it('records the seat once the room is entered', () => {
        renderProbe();
        enterRoom();

        expect(JSON.parse(sessionStorage.getItem('planit_session_seat') ?? '{}')).toEqual({
            avatar: '🦊',
            color: '#000000',
            name: 'Ana',
            roomId: 'ROOM01',
            userId: 'u1',
        });
    });

    const rejectSocket = (socket: FakeWebSocket, code: string, message: string): void => {
        act(() => {
            socket.receive({ payload: { code, message }, type: 'ERROR' });
        });
    };

    const expectEmptySession = (): void => {
        expect(screen.getByText('lobby')).toBeInTheDocument();
        expect(screen.getByTestId('stored-room')).toHaveTextContent('none');
        expect(sessionStorage.getItem('planit_session_token')).toBeNull();
        expect(sessionStorage.getItem('planit_session_seat')).toBeNull();
    };

    it('drops the stored seat when the restored seat is rejected', () => {
        seedStoredSeat();
        const socket = openSocket();

        rejectSocket(socket, 'NO_SESSION', 'Session expired.');

        expectEmptySession();
        expect(localStorage.getItem('planit_active_room')).toBeNull();
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBeNull();
    });

    it('keeps a newer shared room token when a stale restore token is rejected', () => {
        seedStoredSeat();
        // Another tab reclaimed the seat after this tab stored `tok`, so its
        // newer token is what the shared records now hold.
        localStorage.setItem('planit_room_token:ROOM01', 'tok-newer');
        const socket = openSocket();

        rejectSocket(socket, 'NO_SESSION', 'Session expired.');

        expectEmptySession();
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok-newer');
        expect(localStorage.getItem('planit_active_room')).toBe('ROOM01');
    });

    it('refuses the seat when the server answers with another participant', () => {
        seedStoredSeat();
        const socket = openSocket();
        act(() => {
            socket.receive({
                payload: { roomId: 'ROOM01', sessionToken: 'tok2', userId: 'u2' },
                type: 'SESSION',
            });
        });
        act(() => {
            socket.receive({
                payload: {
                    currentUserId: 'u2',
                    roomState: { ...room, participants: [{ ...participant, id: 'u2' }] },
                },
                type: 'ROOM_STATE',
            });
        });

        expect(screen.getByText('lobby')).toBeInTheDocument();
        expect(screen.getByTestId('stored-room')).toHaveTextContent('none');
        expect(sessionStorage.getItem('planit_session_seat')).toBeNull();
        expect(sessionStorage.getItem('planit_session_token')).toBeNull();
        expect(localStorage.getItem('planit_active_room')).toBeNull();
    });

    it('accepts a manual join answered while a restore was still pending', () => {
        seedStoredSeat();
        const socket = openSocket();
        act(() => {
            screen.getByRole('button', { name: 'join-other' }).click();
        });
        act(() => {
            socket.receive({
                payload: {
                    currentUserId: 'u9',
                    roomState: {
                        ...room,
                        id: 'ROOM02',
                        participants: [{ ...participant, id: 'u9' }],
                    },
                },
                type: 'ROOM_STATE',
            });
        });

        expect(screen.getByTestId('room-id')).toHaveTextContent('ROOM02');
        expect(screen.getByTestId('user-id')).toHaveTextContent('u9');
        expect(JSON.parse(sessionStorage.getItem('planit_session_seat') ?? '{}').roomId).toBe(
            'ROOM02'
        );
    });

    it('drops the stored seat when the room refuses the restore', () => {
        seedStoredSeat();
        const socket = openSocket();

        rejectSocket(socket, 'ROOM_LOCKED', 'Room locked.');

        expectEmptySession();
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBeNull();
    });

    it('accepts the next explicit join after a refused restore', () => {
        seedStoredSeat();
        const socket = openSocket();
        rejectSocket(socket, 'ROOM_LOCKED', 'Room locked.');

        act(() => {
            screen.getByRole('button', { name: 'join-other' }).click();
        });
        act(() => {
            socket.receive({
                payload: { currentUserId: 'u9', roomState: { ...room, id: 'ROOM02' } },
                type: 'ROOM_STATE',
            });
        });

        expect(screen.getByTestId('room-id')).toHaveTextContent('ROOM02');
        expect(screen.getByTestId('user-id')).toHaveTextContent('u9');
    });

    it('answers a queued join on reconnect instead of the stored seat', () => {
        seedStoredSeat();
        const first = openSocket();
        act(() => {
            first.drop();
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });
        const second = FakeWebSocket.instances[1];

        act(() => {
            screen.getByRole('button', { name: 'join-other' }).click();
        });
        act(() => {
            second.open();
        });

        const joins = second.sent
            .map((raw: string): { payload: { roomId: string }; type: string } => JSON.parse(raw))
            .filter((message) => message.type === 'JOIN_ROOM');
        expect(joins).toHaveLength(1);
        expect(joins[0].payload.roomId).toBe('ROOM02');
    });

    it('forgets the seat when the user leaves, so a reload opens the lobby', () => {
        renderProbe();
        enterRoom();

        act(() => {
            screen.getByRole('button', { name: 'leave' }).click();
        });

        expect(sessionStorage.getItem('planit_session_seat')).toBeNull();
    });

    it('does not re-store the seat on a broadcast after leaving', () => {
        renderProbe();
        const socket = enterRoom();

        act(() => {
            screen.getByRole('button', { name: 'leave' }).click();
        });
        // The socket is still bound to the room it left, so broadcasts keep
        // arriving; none of them may hand the seat back to a reload.
        act(() => {
            socket.receive({
                payload: { currentUserId: 'u1', roomState: room },
                type: 'ROOM_STATE',
            });
        });

        expect(sessionStorage.getItem('planit_session_seat')).toBeNull();
        expect(localStorage.getItem('planit_active_room')).toBeNull();
    });

    it('stores the seat again once a join is accepted after leaving', () => {
        renderProbe();
        const socket = enterRoom();

        act(() => {
            screen.getByRole('button', { name: 'leave' }).click();
        });
        act(() => {
            screen.getByRole('button', { name: 'join' }).click();
        });
        act(() => {
            socket.receive({
                payload: { currentUserId: 'u1', roomState: room },
                type: 'ROOM_STATE',
            });
        });

        expect(JSON.parse(sessionStorage.getItem('planit_session_seat') ?? '{}')).toEqual({
            avatar: '🦊',
            color: '#000000',
            name: 'Ana',
            roomId: 'ROOM01',
            userId: 'u1',
        });
        expect(localStorage.getItem('planit_active_room')).toBe('ROOM01');
    });

    it('reuses the stored room token from a fresh tab', () => {
        // A second tab of the same browser has an empty session storage but the
        // room token local storage kept, so it must rebind the same participant.
        localStorage.setItem('planit_room_token:ROOM01', 'tok-room');
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            socket.open();
        });

        act(() => {
            screen.getByRole('button', { name: 'join' }).click();
        });

        expect(JSON.parse(socket.sent[0])).toEqual({
            payload: {
                avatar: 'avatar-1',
                color: '#1890ff',
                name: 'Ana',
                previousRoomToken: null,
                roomId: 'ROOM01',
                sessionToken: 'tok-room',
                userId: null,
            },
            type: 'JOIN_ROOM',
        });
    });

    it('persists the token under the room key once the room is entered', () => {
        renderProbe();
        enterRoom();

        expect(sessionStorage.getItem('planit_session_token')).toBe('tok');
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok');
    });

    it('keeps another room token intact until the room state names the new room', () => {
        renderProbe();
        const socket = enterRoom();
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok');

        clickButton('join-other');
        act(() => {
            socket.receive({
                payload: { roomId: 'ROOM02', sessionToken: 'tok-b', userId: 'u2' },
                type: 'SESSION',
            });
        });
        // The session names its room but writes no room record, so the token of
        // the room on screen stays intact until the room state arrives.
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok');
        expect(localStorage.getItem('planit_room_token:ROOM02')).toBeNull();

        const roomB: RoomState = {
            ...room,
            hostId: 'u2',
            id: 'ROOM02',
            participants: [{ ...participant, id: 'u2' }],
        };
        act(() => {
            socket.receive({
                payload: { currentUserId: 'u2', roomState: roomB },
                type: 'ROOM_STATE',
            });
        });

        expect(screen.getByTestId('room-id')).toHaveTextContent('ROOM02');
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok');
        expect(localStorage.getItem('planit_room_token:ROOM02')).toBe('tok-b');
    });

    it('replays a join that was still unanswered when the socket dropped', () => {
        renderProbe();
        const first = enterRoom();

        clickButton('join-other');
        act(() => {
            first.receive({
                payload: { roomId: 'ROOM02', sessionToken: 'tok-b', userId: 'u2' },
                type: 'SESSION',
            });
            first.drop();
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });
        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });

        expect(JSON.parse(second.sent[0])).toMatchObject({
            payload: { roomId: 'ROOM02', sessionToken: 'tok-b', userId: 'u2' },
            type: 'JOIN_ROOM',
        });
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok');
        // The replay is still the entry the user is waiting for, so the
        // duplicate-entry guard stays armed and its answer still counts as a
        // deliberate entry into the room.
        expect(screen.getByTestId('pending')).toHaveTextContent('join');
        clickButton('create');
        expect(second.sent).toHaveLength(1);

        act(() => {
            second.receive({
                payload: {
                    currentUserId: 'u2',
                    roomState: {
                        ...room,
                        hostId: 'u2',
                        id: 'ROOM02',
                        participants: [{ ...participant, id: 'u2' }],
                    },
                },
                type: 'ROOM_STATE',
            });
        });

        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok');
        expect(localStorage.getItem('planit_room_token:ROOM02')).toBe('tok-b');
        expect(localStorage.getItem('planit_active_room')).toBe('ROOM02');
    });

    it('does not arm the pending join while an automatic rejoin is unanswered', () => {
        renderProbe();
        enterRoom();

        const second = redial();
        // The dial re-enters ROOM01 on its own; the user then asks for ROOM02.
        clickButton('join-other');
        act(() => {
            second.receive({
                payload: { roomId: 'ROOM01', sessionToken: 'tok-auto', userId: 'u1' },
                type: 'SESSION',
            });
        });
        const third = redial();

        const replayed = third.sent
            .map((raw) => JSON.parse(raw) as { payload: { roomId?: string }; type: string })
            .filter(
                (message) => message.type === 'JOIN_ROOM' && message.payload.roomId === 'ROOM02'
            );
        expect(replayed).toEqual([]);
    });

    it('replays a pending switch once its own session answers after the automatic rejoin', () => {
        renderProbe();
        enterRoom();

        const second = redial();
        // The dial re-enters ROOM01 on its own; the user then asks for ROOM02.
        clickButton('join-other');
        act(() => {
            // The session answers the automatic rejoin, not the switch.
            second.receive({
                payload: { roomId: 'ROOM01', sessionToken: 'tok-auto', userId: 'u1' },
                type: 'SESSION',
            });
            // The switch's own session arrives before the drop.
            second.receive({
                payload: { roomId: 'ROOM02', sessionToken: 'tok-b', userId: 'u2' },
                type: 'SESSION',
            });
        });
        const third = redial();

        const replayed = third.sent
            .map(
                (raw) =>
                    JSON.parse(raw) as {
                        payload: { restore?: boolean; roomId?: string; sessionToken?: string };
                        type: string;
                    }
            )
            .filter(
                (message) => message.type === 'JOIN_ROOM' && message.payload.roomId === 'ROOM02'
            );
        expect(replayed).toHaveLength(1);
        expect(replayed[0].payload.restore).toBe(true);
        expect(replayed[0].payload.sessionToken).toBe('tok-b');

        // A second drop before the replay is answered keeps the restore armed:
        // the same token binds to the same seat, so replaying it is safe.
        const fourth = redial();
        const replayedAgain = fourth.sent
            .map(
                (raw) =>
                    JSON.parse(raw) as {
                        payload: { restore?: boolean; roomId?: string; sessionToken?: string };
                        type: string;
                    }
            )
            .filter(
                (message) => message.type === 'JOIN_ROOM' && message.payload.roomId === 'ROOM02'
            );
        expect(replayedAgain).toHaveLength(1);
        expect(replayedAgain[0].payload.restore).toBe(true);
        expect(replayedAgain[0].payload.sessionToken).toBe('tok-b');
    });

    it('does not replay an abandoned join after a takeover close', () => {
        renderProbe();
        const socket = enterRoom();

        clickButton('join-other');
        act(() => {
            socket.dropWithCode(4001);
        });
        act(() => {
            window.dispatchEvent(new Event('online'));
        });
        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });

        expect(second.sent.filter((frame) => JSON.parse(frame).type === 'JOIN_ROOM')).toEqual([]);
    });

    it('clears the stored-room check while a replayed join is in flight', () => {
        // A lobby that still remembers an older room starts on `checking`.
        localStorage.setItem('planit_active_room', 'ROOM01');
        renderProbe();
        const first = openSocket();

        act(() => {
            screen.getByRole('button', { name: 'join-other' }).click();
            first.receive({
                payload: { roomId: 'ROOM02', sessionToken: 'tok-b', userId: 'u2' },
                type: 'SESSION',
            });
            first.drop();
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });
        expect(screen.getByTestId('stored-room')).toHaveTextContent('checking');

        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });

        // The replay answers the join, not the room check: a refusal of the
        // join must not leave the lobby stuck in the check state.
        expect(second.sent.map((frame) => JSON.parse(frame).type)).toEqual(['JOIN_ROOM']);
        expect(screen.getByTestId('stored-room')).toHaveTextContent('none');
        expect(screen.getByTestId('pending')).toHaveTextContent('join');
    });

    it('does not replay an unproven lobby join the server may already have seated', () => {
        renderProbe();
        const first = FakeWebSocket.instances[0];
        act(() => {
            first.open();
        });

        clickButton('join');
        act(() => {
            first.drop();
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });
        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });

        expect(second.sent.filter((frame) => JSON.parse(frame).type === 'JOIN_ROOM')).toEqual([]);

        // A later SESSION mints a fresh token; the discarded join must not
        // become provable through it and fire on a later open.
        act(() => {
            second.receive({
                payload: { roomId: 'ROOM01', sessionToken: 'tok-2', userId: 'u2' },
                type: 'SESSION',
            });
            second.drop();
        });
        act(() => {
            vi.advanceTimersByTime(30000);
        });
        const third = FakeWebSocket.instances[2];
        act(() => {
            third.open();
        });

        expect(third.sent.filter((frame) => JSON.parse(frame).type === 'JOIN_ROOM')).toEqual([]);
    });

    it('normalizes a lowercase room code before looking up the stored token', () => {
        // The server canonicalizes room ids to uppercase, so the token written
        // when this browser first joined is keyed under `ROOM01`. A lowercase
        // code typed elsewhere must still find it instead of minting a stranger.
        localStorage.setItem('planit_room_token:ROOM01', 'tok-room');
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            socket.open();
        });

        act(() => {
            screen.getByRole('button', { name: 'join-lowercase' }).click();
        });

        expect(JSON.parse(socket.sent[0])).toMatchObject({
            payload: { roomId: 'ROOM01', sessionToken: 'tok-room' },
            type: 'JOIN_ROOM',
        });
    });

    it('stops reconnecting and shows a notice when another tab takes over', () => {
        renderProbe();
        const first = enterRoom();

        act(() => {
            first.dropWithCode(4001);
        });
        act(() => {
            vi.advanceTimersByTime(5000);
        });

        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(screen.getByText('lobby')).toBeInTheDocument();
        expect(
            screen.getByText('This room was opened in another tab. This tab stopped updating.')
        ).toBeInTheDocument();
        // The surviving tab owns the token, so this tab must not delete it.
        expect(sessionStorage.getItem('planit_session_token')).toBe('tok');
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok');
    });

    it('stops reconnecting and drops the room token when the browser switches rooms', () => {
        renderProbe();
        const first = enterRoom();

        act(() => {
            first.dropWithCode(4002);
        });
        act(() => {
            vi.advanceTimersByTime(5000);
        });

        expect(FakeWebSocket.instances).toHaveLength(1);
        expect(screen.getByText('lobby')).toBeInTheDocument();
        expect(
            screen.getByText(
                'This session ended because the room was opened somewhere else in this browser.'
            )
        ).toBeInTheDocument();
        // The server removed this participant, so the token cannot be replayed.
        expect(sessionStorage.getItem('planit_session_token')).toBeNull();
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBeNull();
        // The room that took over owns the record; this tab must not clear it.
        expect(localStorage.getItem('planit_active_room')).toBe('ROOM01');
    });

    it('remembers the active room once the room is entered', () => {
        renderProbe();
        enterRoom();

        expect(localStorage.getItem('planit_active_room')).toBe('ROOM01');
    });

    it('forgets the active room when the user leaves', () => {
        renderProbe();
        enterRoom();

        act(() => {
            screen.getByRole('button', { name: 'leave' }).click();
        });

        expect(localStorage.getItem('planit_active_room')).toBeNull();
    });

    it('forgets the active room when the user is kicked', () => {
        renderProbe();
        const socket = enterRoom();

        act(() => {
            socket.receive({ payload: {}, type: 'KICKED' });
        });

        expect(localStorage.getItem('planit_active_room')).toBeNull();
    });

    it('clears both storages when the user is kicked', () => {
        renderProbe();
        const socket = enterRoom();

        act(() => {
            socket.receive({ payload: {}, type: 'KICKED' });
        });

        expect(screen.getByText('lobby')).toBeInTheDocument();
        expect(sessionStorage.getItem('planit_session_token')).toBeNull();
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBeNull();
    });

    it('keeps the room token in both storages when the user leaves', () => {
        renderProbe();
        enterRoom();

        act(() => {
            screen.getByRole('button', { name: 'leave' }).click();
        });

        expect(screen.getByText('lobby')).toBeInTheDocument();
        expect(sessionStorage.getItem('planit_session_token')).toBe('tok');
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok');
    });

    it('resets a session the server rejects and shows the translated notice', () => {
        renderProbe();
        const first = enterRoom();

        act(() => {
            first.drop();
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });

        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });
        expect(screen.getByText('room')).toBeInTheDocument();

        act(() => {
            second.receive({
                payload: { code: 'ROOM_NOT_FOUND', message: 'Room not found.' },
                type: 'ERROR',
            });
        });

        expect(screen.getByText('lobby')).toBeInTheDocument();
        expect(screen.getByText('Room not found. Please check the room code.')).toBeInTheDocument();
        expect(sessionStorage.getItem('planit_session_token')).toBeNull();
    });

    it.each(['BANNED', 'NO_SESSION'] as const)(
        'clears the stored session when the server answers %s',
        (code) => {
            renderProbe();
            const socket = enterRoom();

            act(() => {
                socket.receive({ payload: { code, message: 'rejected' }, type: 'ERROR' });
            });

            expect(screen.getByText('lobby')).toBeInTheDocument();
            expect(sessionStorage.getItem('planit_session_token')).toBeNull();
        }
    );

    it('keeps the stored session when a lobby join is rejected as not found', () => {
        // The user left a room but kept its token; a mistyped code on the lobby
        // must not cost them the participant that only that token can rebind.
        sessionStorage.setItem('planit_session_token', 'tok');
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            socket.open();
        });

        act(() => {
            socket.receive({
                payload: { code: 'ROOM_NOT_FOUND', message: 'Room not found.' },
                type: 'ERROR',
            });
        });

        expect(screen.getByText('lobby')).toBeInTheDocument();
        expect(sessionStorage.getItem('planit_session_token')).toBe('tok');
    });

    it('checks the stored room on connect and drops it when the server says it is gone', () => {
        // The browser still records a room the server lost (an idle sweep or a
        // restart). The preflight must drop that record instead of showing the
        // switch dialog forever.
        localStorage.setItem('planit_active_room', 'ROOM01');
        localStorage.setItem('planit_room_token:ROOM01', 'tok-room');
        sessionStorage.setItem('planit_session_token', 'tok-room');
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            socket.open();
        });

        expect(JSON.parse(socket.sent[0])).toEqual({
            payload: { roomId: 'ROOM01' },
            type: 'CHECK_ROOM',
        });

        act(() => {
            socket.receive({
                payload: { exists: false, roomId: 'ROOM01' },
                type: 'ROOM_STATUS',
            });
        });

        expect(localStorage.getItem('planit_active_room')).toBeNull();
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBeNull();
        expect(sessionStorage.getItem('planit_session_token')).toBeNull();
        expect(screen.getByTestId('stored-room')).toHaveTextContent('gone');
    });

    it('drops the shared room records when preflight finds the room gone in a fresh tab', () => {
        localStorage.setItem('planit_active_room', 'ROOM01');
        localStorage.setItem('planit_room_token:ROOM01', 'tok-room');
        renderProbe();
        const socket = openSocket();

        act(() => {
            socket.receive({
                payload: { exists: false, roomId: 'ROOM01' },
                type: 'ROOM_STATUS',
            });
        });

        expect(localStorage.getItem('planit_active_room')).toBeNull();
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBeNull();
        expect(screen.getByTestId('stored-room')).toHaveTextContent('gone');
    });

    it('keeps the stored room when the preflight says it exists', () => {
        localStorage.setItem('planit_active_room', 'ROOM01');
        localStorage.setItem('planit_room_token:ROOM01', 'tok-room');
        sessionStorage.setItem('planit_session_token', 'tok-room');
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            socket.open();
        });

        act(() => {
            socket.receive({
                payload: { exists: true, roomId: 'ROOM01' },
                type: 'ROOM_STATUS',
            });
        });

        expect(localStorage.getItem('planit_active_room')).toBe('ROOM01');
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok-room');
        expect(sessionStorage.getItem('planit_session_token')).toBe('tok-room');
        expect(screen.getByTestId('stored-room')).toHaveTextContent('exists');
    });

    it('drops the shared room records when a fresh tab joins a room that disappeared', () => {
        // The room can disappear between the check and the join; the join
        // rejection is the fallback that still clears the record.
        localStorage.setItem('planit_active_room', 'ROOM01');
        localStorage.setItem('planit_room_token:ROOM01', 'tok-room');
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            socket.open();
        });
        act(() => {
            socket.receive({
                payload: { exists: true, roomId: 'ROOM01' },
                type: 'ROOM_STATUS',
            });
        });
        act(() => {
            screen.getByRole('button', { name: 'join' }).click();
        });

        act(() => {
            socket.receive({
                payload: { code: 'ROOM_NOT_FOUND', message: 'Room not found.' },
                type: 'ERROR',
            });
        });

        expect(localStorage.getItem('planit_active_room')).toBeNull();
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBeNull();
        expect(sessionStorage.getItem('planit_session_token')).toBeNull();
        expect(
            screen.getByText('That session no longer exists. Start a new one.')
        ).toBeInTheDocument();
        expect(screen.getByTestId('stored-room')).toHaveTextContent('gone');
    });

    it('falls back to the session when the preflight times out', () => {
        localStorage.setItem('planit_active_room', 'ROOM01');
        localStorage.setItem('planit_room_token:ROOM01', 'tok-room');
        renderProbe();
        act(() => {
            FakeWebSocket.instances[0].open();
        });

        act(() => {
            vi.advanceTimersByTime(3000);
        });

        expect(localStorage.getItem('planit_active_room')).toBe('ROOM01');
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok-room');
        expect(screen.getByTestId('stored-room')).toHaveTextContent('exists');
    });

    it('keeps the active room when a different code is not found', () => {
        // A mistyped lobby code must not cost the browser the session it still
        // holds, so the active record and both tokens survive.
        localStorage.setItem('planit_active_room', 'ROOM01');
        localStorage.setItem('planit_room_token:ROOM01', 'tok-room');
        sessionStorage.setItem('planit_session_token', 'tok-room');
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            socket.open();
        });
        act(() => {
            socket.receive({
                payload: { exists: true, roomId: 'ROOM01' },
                type: 'ROOM_STATUS',
            });
        });
        act(() => {
            screen.getByRole('button', { name: 'join-other' }).click();
        });

        act(() => {
            socket.receive({
                payload: { code: 'ROOM_NOT_FOUND', message: 'Room not found.' },
                type: 'ERROR',
            });
        });

        expect(localStorage.getItem('planit_active_room')).toBe('ROOM01');
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok-room');
        expect(sessionStorage.getItem('planit_session_token')).toBe('tok-room');
        expect(screen.getByText('Room not found. Please check the room code.')).toBeInTheDocument();
    });

    it('keeps the credential when the user leaves, so nothing rejoins on its own', () => {
        renderProbe();
        const first = enterRoom();

        act(() => {
            screen.getByRole('button', { name: 'leave' }).click();
        });
        expect(screen.getByText('lobby')).toBeInTheDocument();
        // The server keeps the participant and only this token can rebind it, so
        // dropping it here would mint a duplicate on the next manual join.
        expect(sessionStorage.getItem('planit_session_token')).toBe('tok');

        act(() => {
            first.drop();
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });

        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });

        expect(second.sent).toEqual([]);
    });

    it('proves the room it is leaving when another room opens', () => {
        renderProbe();
        const socket = enterRoom();

        // Another tab of this browser is the one holding room 2; joining room 1
        // from here has to hand the server room 2's token so it can end it.
        localStorage.setItem('planit_active_room', 'ROOM02');
        localStorage.setItem('planit_room_token:ROOM02', 'tok-room2');

        act(() => {
            screen.getByRole('button', { name: 'join' }).click();
        });

        const frame = JSON.parse(socket.sent[0]);
        expect(frame.payload).toMatchObject({
            previousRoomToken: 'tok-room2',
            roomId: 'ROOM01',
        });
    });

    it('rejoins with the kept token and no user id after leaving', () => {
        renderProbe();
        const socket = enterRoom();

        act(() => {
            screen.getByRole('button', { name: 'leave' }).click();
        });
        act(() => {
            screen.getByRole('button', { name: 'join' }).click();
        });

        expect(socket.sent).toHaveLength(1);
        const frame = JSON.parse(socket.sent[0]);
        expect(frame.type).toBe('JOIN_ROOM');
        expect(frame.payload).toEqual({
            avatar: 'avatar-1',
            color: '#1890ff',
            name: 'Ana',
            previousRoomToken: null,
            roomId: 'ROOM01',
            sessionToken: 'tok',
            userId: null,
        });
    });

    it('drops a notice raised on the lobby once the room is entered', () => {
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            socket.open();
        });

        act(() => {
            socket.receive({
                payload: { code: 'ROOM_NOT_FOUND', message: 'Room not found.' },
                type: 'ERROR',
            });
        });
        expect(screen.getByText('Room not found. Please check the room code.')).toBeInTheDocument();

        act(() => {
            socket.receive({
                payload: { currentUserId: 'u1', roomState: room },
                type: 'ROOM_STATE',
            });
        });

        expect(screen.getByText('room')).toBeInTheDocument();
        expect(screen.queryByText('Room not found. Please check the room code.')).toBeNull();
    });

    it('queues a create while connecting and sends it once when the socket opens', () => {
        renderProbe();
        const socket = FakeWebSocket.instances[0];

        act(() => {
            screen.getByRole('button', { name: 'create' }).click();
        });

        expect(socket.sent).toHaveLength(0);
        expect(screen.getByTestId('pending')).toHaveTextContent('create');

        // A double click while the request is queued must not enqueue another.
        act(() => {
            screen.getByRole('button', { name: 'create' }).click();
        });
        act(() => {
            socket.open();
        });

        const frames = socket.sent.map((frame) => JSON.parse(frame));
        expect(frames).toHaveLength(1);
        expect(frames[0].type).toBe('CREATE_ROOM');

        // The spinner stays until the server confirms the room.
        expect(screen.getByTestId('pending')).toHaveTextContent('create');
        act(() => {
            socket.receive({
                payload: { currentUserId: 'u1', roomState: room },
                type: 'ROOM_STATE',
            });
        });
        expect(screen.getByTestId('pending')).toHaveTextContent('none');
    });

    it('ignores a second create after the first one is in flight', () => {
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            socket.open();
        });

        act(() => {
            screen.getByRole('button', { name: 'create' }).click();
        });
        act(() => {
            screen.getByRole('button', { name: 'create' }).click();
        });

        expect(socket.sent).toHaveLength(1);
    });

    it('keeps a queued create across a drop before it is sent', () => {
        renderProbe();
        act(() => {
            screen.getByRole('button', { name: 'create' }).click();
        });
        const first = FakeWebSocket.instances[0];

        act(() => {
            first.drop();
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });

        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });

        expect(second.sent).toHaveLength(1);
        expect(JSON.parse(second.sent[0]).type).toBe('CREATE_ROOM');
    });

    it('clears the pending entry when the server rejects the queued action', () => {
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            screen.getByRole('button', { name: 'create' }).click();
        });
        act(() => {
            socket.open();
        });

        act(() => {
            socket.receive({
                payload: { code: 'ROOM_LIMIT_REACHED', message: 'limit' },
                type: 'ERROR',
            });
        });

        expect(screen.getByTestId('pending')).toHaveTextContent('none');
        expect(screen.getByText('The server is at capacity. Try again later.')).toBeInTheDocument();
    });

    it('reports a slow connection as a cold start and clears it once open', () => {
        renderProbe();
        expect(screen.getByTestId('connection')).toHaveTextContent('connecting');

        act(() => {
            vi.advanceTimersByTime(4000);
        });
        expect(screen.getByTestId('connection')).toHaveTextContent('waking');

        act(() => {
            FakeWebSocket.instances[0].open();
        });
        expect(screen.getByTestId('connection')).toHaveTextContent('connected');
    });

    it('retries a socket that is stuck connecting', () => {
        renderProbe();
        const first = FakeWebSocket.instances[0];
        act(() => {
            vi.advanceTimersByTime(4000);
        });
        expect(screen.getByTestId('connection')).toHaveTextContent('waking');

        act(() => {
            screen.getByRole('button', { name: 'retry' }).click();
        });

        expect(FakeWebSocket.instances).toHaveLength(2);
        expect(first.readyState).toBe(FakeWebSocket.CLOSED);
        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });
        expect(screen.getByTestId('connection')).toHaveTextContent('connected');
    });

    it('reports reconnecting after a drop and connected after the retry opens', () => {
        renderProbe();
        const first = enterRoom();
        act(() => {
            first.drop();
        });
        expect(screen.getByTestId('connection')).toHaveTextContent('reconnecting');

        act(() => {
            vi.advanceTimersByTime(2000);
        });
        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });
        expect(screen.getByTestId('connection')).toHaveTextContent('connected');
    });

    it('stops retrying after the attempt cap and lets the user retry', () => {
        exhaustReconnectBudget();
        expect(FakeWebSocket.instances).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);

        dropLastDial();
        expectConnection('failed');

        act(() => {
            vi.advanceTimersByTime(RECONNECT_MAX_DELAY_MS * 2);
        });
        browserEvent('offline');
        expectConnection('failed');
        browserEvent('online');
        expect(FakeWebSocket.instances).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);
        expectConnection('failed');

        clickButton('retry');
        expect(FakeWebSocket.instances).toHaveLength(2 + MAX_RECONNECT_ATTEMPTS);
        expectConnection('reconnecting');

        connect(FakeWebSocket.instances[MAX_RECONNECT_ATTEMPTS + 1]);
        expectConnection('connected');
    });

    it('keeps the failed state when Retry is clicked while offline', () => {
        exhaustReconnectBudget();
        dropLastDial();
        browserEvent('offline');
        clickButton('retry');

        // The reload action stays reachable until the browser is back online.
        expectConnection('failed');
        expect(FakeWebSocket.instances).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);
    });

    it('promotes an exhausted budget to failed when the browser comes back online', () => {
        exhaustReconnectBudget();
        // The last dial is still opening when the browser goes offline.
        act(() => {
            window.dispatchEvent(new Event('offline'));
        });
        dropLastDial();
        expectConnection('offline');
        browserEvent('online');

        expectConnection('failed');
        expect(FakeWebSocket.instances).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);
    });

    it('keeps dialing when online finds the last attempt still connecting', () => {
        exhaustReconnectBudget();
        // The tenth dial is still opening when the browser goes offline and back.
        browserEvent('offline');
        browserEvent('online');

        expectConnection('reconnecting');
        expect(FakeWebSocket.instances).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);

        connect(FakeWebSocket.instances[MAX_RECONNECT_ATTEMPTS]);
        expectConnection('connected');
    });

    it('keeps a failed status when online finds the retry dial still connecting', () => {
        exhaustReconnectBudget();
        dropLastDial();
        expectConnection('failed');

        clickButton('join');
        expect(FakeWebSocket.instances).toHaveLength(2 + MAX_RECONNECT_ATTEMPTS);

        browserEvent('offline');
        browserEvent('online');

        expectConnection('failed');
        expect(FakeWebSocket.instances).toHaveLength(2 + MAX_RECONNECT_ATTEMPTS);
    });

    it('keeps the failed banner while a user entry starts a dial', () => {
        exhaustReconnectBudget();
        dropLastDial();
        expectConnection('failed');

        clickButton('join');
        expectConnection('failed');
        expect(FakeWebSocket.instances).toHaveLength(2 + MAX_RECONNECT_ATTEMPTS);

        connect(FakeWebSocket.instances[MAX_RECONNECT_ATTEMPTS + 1]);
        expectConnection('connected');
    });

    it('does not spend an attempt on a reconnect timer that fires while offline', () => {
        randomSpy.mockReturnValue(1);
        renderProbe();
        act(() => {
            FakeWebSocket.instances[0].open();
        });
        act(() => {
            FakeWebSocket.instances[0].drop();
            window.dispatchEvent(new Event('offline'));
        });
        act(() => {
            vi.advanceTimersByTime(RECONNECT_MAX_DELAY_MS * 2);
        });
        expect(FakeWebSocket.instances).toHaveLength(1);

        act(() => {
            window.dispatchEvent(new Event('online'));
        });
        expect(FakeWebSocket.instances).toHaveLength(2);

        for (let attempt = 1; attempt < MAX_RECONNECT_ATTEMPTS; attempt += 1) {
            act(() => {
                FakeWebSocket.instances[attempt].drop();
            });
            act(() => {
                vi.advanceTimersByTime(reconnectDelay(attempt));
            });
        }
        expect(FakeWebSocket.instances).toHaveLength(1 + MAX_RECONNECT_ATTEMPTS);
    });

    it('keeps a manual retry offline while the browser reports offline', () => {
        renderProbe();
        act(() => {
            window.dispatchEvent(new Event('offline'));
        });
        act(() => {
            screen.getByRole('button', { name: 'retry' }).click();
        });

        expect(screen.getByTestId('connection')).toHaveTextContent('offline');
        expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('resets the retry counter after a successful connection', () => {
        randomSpy.mockReturnValue(1);
        renderProbe();

        act(() => {
            FakeWebSocket.instances[0].drop();
        });
        act(() => {
            vi.advanceTimersByTime(reconnectDelay(0));
        });
        act(() => {
            FakeWebSocket.instances[1].open();
        });
        act(() => {
            FakeWebSocket.instances[1].drop();
        });
        act(() => {
            vi.advanceTimersByTime(reconnectDelay(0));
        });

        expect(FakeWebSocket.instances).toHaveLength(3);
    });

    it('dials immediately when the browser comes back online', () => {
        randomSpy.mockReturnValue(1);
        renderProbe();

        act(() => {
            FakeWebSocket.instances[0].drop();
        });
        expect(FakeWebSocket.instances).toHaveLength(1);

        act(() => {
            window.dispatchEvent(new Event('online'));
        });
        expect(FakeWebSocket.instances).toHaveLength(2);
    });

    it('reconnects a restored seat through the jittered backoff', () => {
        randomSpy.mockReturnValue(0.5);
        seedStoredSeat();
        const socket = openSocket();
        act(() => {
            socket.receive({
                payload: { currentUserId: 'u1', roomState: room },
                type: 'ROOM_STATE',
            });
        });

        act(() => {
            socket.drop();
        });
        act(() => {
            vi.advanceTimersByTime(reconnectDelay(0) - 1);
        });
        expect(FakeWebSocket.instances).toHaveLength(1);

        act(() => {
            vi.advanceTimersByTime(1);
        });
        const second = FakeWebSocket.instances[1];
        expect(second).toBeDefined();
        act(() => {
            second.open();
        });
        expect(JSON.parse(second.sent[0])).toEqual({
            payload: {
                avatar: '🦊',
                color: '#000000',
                name: 'Ana',
                roomId: 'ROOM01',
                sessionToken: 'tok',
                userId: 'u1',
            },
            type: 'JOIN_ROOM',
        });
    });

    it('keeps asking for the stored seat when the restore drops mid-flight', () => {
        randomSpy.mockReturnValue(0.5);
        seedStoredSeat();
        const socket = openSocket();

        act(() => {
            socket.drop();
        });
        expect(screen.getByTestId('stored-room')).toHaveTextContent('restoring');

        act(() => {
            vi.advanceTimersByTime(reconnectDelay(0));
        });
        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });
        expect(JSON.parse(second.sent[0])).toEqual({
            payload: {
                avatar: '🦊',
                color: '#000000',
                name: 'Ana',
                restore: true,
                roomId: 'ROOM01',
                sessionToken: 'tok',
                userId: 'u1',
            },
            type: 'JOIN_ROOM',
        });
    });

    it('keeps the wake deadline across failed reconnect attempts', () => {
        renderProbe();

        act(() => {
            vi.advanceTimersByTime(1000);
        });
        act(() => {
            FakeWebSocket.instances[0].drop();
        });
        act(() => {
            vi.advanceTimersByTime(2000);
        });
        act(() => {
            FakeWebSocket.instances[1].drop();
        });
        act(() => {
            vi.advanceTimersByTime(1000);
        });

        // Four seconds after the first dial, even though a second dial failed
        // in between; a reset deadline would still be in `connecting`.
        expect(screen.getByTestId('connection')).toHaveTextContent('waking');

        act(() => {
            vi.advanceTimersByTime(1000);
        });
        act(() => {
            FakeWebSocket.instances[2].drop();
        });
        expect(screen.getByTestId('connection')).toHaveTextContent('waking');
    });

    it('releases an abandoned in-flight entry when retry replaces the socket', () => {
        renderProbe();
        const first = FakeWebSocket.instances[0];
        act(() => {
            first.open();
        });
        act(() => {
            screen.getByRole('button', { name: 'create' }).click();
        });
        expect(first.sent).toHaveLength(1);

        // The socket is left closed without a close event, so the retry replaces
        // it and the old identity guard would never resolve the entry.
        first.readyState = FakeWebSocket.CLOSED;
        act(() => {
            screen.getByRole('button', { name: 'retry' }).click();
        });
        expect(screen.getByTestId('pending')).toHaveTextContent('none');

        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });
        act(() => {
            screen.getByRole('button', { name: 'create' }).click();
        });

        expect(
            second.sent.filter((frame) => JSON.parse(frame).type === 'CREATE_ROOM')
        ).toHaveLength(1);
    });

    it('still handles a takeover close when the browser is offline', () => {
        renderProbe();
        const socket = enterRoom();

        act(() => {
            window.dispatchEvent(new Event('offline'));
        });
        act(() => {
            socket.dropWithCode(4001);
        });

        expect(screen.getByText('lobby')).toBeInTheDocument();
        expect(
            screen.getByText('This room was opened in another tab. This tab stopped updating.')
        ).toBeInTheDocument();
    });

    it('restarts the wake grace period when online finds a dial still connecting', () => {
        renderProbe();

        act(() => {
            window.dispatchEvent(new Event('offline'));
        });
        act(() => {
            window.dispatchEvent(new Event('online'));
        });
        act(() => {
            vi.advanceTimersByTime(4000);
        });

        // The socket never left CONNECTING; the online event must give it a
        // fresh deadline instead of leaving the lobby without a retry.
        expect(screen.getByTestId('connection')).toHaveTextContent('waking');
    });

    it('drops the pending join with the session, so a later not-found keeps the shared room', () => {
        renderProbe();
        const socket = enterRoom();
        // Another tab reclaimed the seat, so the shared records now name its token.
        localStorage.setItem('planit_room_token:ROOM01', 'tok-newer');

        act(() => {
            screen.getByRole('button', { name: 'join' }).click();
        });
        act(() => {
            socket.receive({ payload: {}, type: 'KICKED' });
        });
        act(() => {
            socket.receive({
                payload: { code: 'ROOM_NOT_FOUND', message: 'Room not found.' },
                type: 'ERROR',
            });
        });

        expect(localStorage.getItem('planit_active_room')).toBe('ROOM01');
        expect(localStorage.getItem('planit_room_token:ROOM01')).toBe('tok-newer');
        expect(screen.getByTestId('stored-room')).toHaveTextContent('none');
        expect(
            screen.queryByText('That session no longer exists. Start a new one.')
        ).not.toBeInTheDocument();
    });

    it('keeps asking for the stored seat after the browser drops mid-restore', () => {
        seedStoredSeat();
        const first = openSocket();

        act(() => {
            window.dispatchEvent(new Event('offline'));
        });
        act(() => {
            first.drop();
        });

        expect(screen.getByTestId('stored-room')).toHaveTextContent('restoring');

        act(() => {
            window.dispatchEvent(new Event('online'));
        });
        const second = FakeWebSocket.instances[1];
        act(() => {
            second.open();
        });

        expect(JSON.parse(second.sent[0])).toEqual({
            payload: expect.objectContaining({ restore: true, roomId: 'ROOM01' }),
            type: 'JOIN_ROOM',
        });
    });

    it('does not track a join rejected by the in-flight guard', () => {
        localStorage.setItem('planit_active_room', 'ROOM01');
        localStorage.setItem('planit_room_token:ROOM01', 'tok-room');
        sessionStorage.setItem('planit_session_token', 'tok-room');
        renderProbe();
        const socket = FakeWebSocket.instances[0];
        act(() => {
            socket.open();
        });
        act(() => {
            socket.receive({
                payload: { exists: true, roomId: 'ROOM01' },
                type: 'ROOM_STATUS',
            });
        });
        act(() => {
            screen.getByRole('button', { name: 'join' }).click();
        });
        // The second join is rejected while the first is in flight; it must not
        // replace the room the eventual ROOM_NOT_FOUND is compared against.
        act(() => {
            screen.getByRole('button', { name: 'join-other' }).click();
        });
        act(() => {
            socket.receive({
                payload: { code: 'ROOM_NOT_FOUND', message: 'Room not found.' },
                type: 'ERROR',
            });
        });

        expect(localStorage.getItem('planit_active_room')).toBeNull();
        expect(
            screen.getByText('That session no longer exists. Start a new one.')
        ).toBeInTheDocument();
    });
});
