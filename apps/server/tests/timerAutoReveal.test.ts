import { afterEach, describe, expect, it, vi } from 'vitest';

import { boot, lastMessage, roomIdOf, send, shutdownHandlers } from './support/socketHarness.js';

afterEach(() => {
    shutdownHandlers();
    vi.useRealTimers();
});

describe('Countdown auto-reveal over the socket', () => {
    it('broadcasts the revealed state to every client when the timer runs out', () => {
        vi.useFakeTimers();
        const { connect } = boot();
        const host = connect();
        send(host, 'CREATE_ROOM', { name: 'Alice' });
        const roomId = roomIdOf(host);
        send(host, 'ADD_STORY', { title: 'Story 1' });
        // The creator joins as a spectator; the round needs a voter who does not
        // complete the room on their own.
        send(host, 'TOGGLE_SPECTATOR', {});
        send(host, 'TOGGLE_AUTO_REVEAL', {});

        const bob = connect({ clientId: '22222222-2222-4222-8222-222222222222' });
        send(bob, 'JOIN_ROOM', { name: 'Bob', roomId });
        send(host, 'VOTE', { vote: 5 });

        send(host, 'START_TIMER', { duration: 5 });
        expect(lastMessage(bob, 'ROOM_STATE')?.payload.roomState?.votesRevealed).toBe(false);

        vi.advanceTimersByTime(5_000);

        expect(lastMessage(host, 'ROOM_STATE')?.payload.roomState?.votesRevealed).toBe(true);
        expect(lastMessage(bob, 'ROOM_STATE')?.payload.roomState?.votesRevealed).toBe(true);
    });
});
