import { MAX_AVATAR_LENGTH, MAX_COLOR_LENGTH, MAX_NAME_LENGTH } from '@planitpoker/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import {
    SESSION_SEAT_STORAGE_KEY,
    readSessionSeat,
    rememberSessionSeat,
    type SessionSeat,
} from './session-seat';

const seat: SessionSeat = {
    avatar: 'avatar-1',
    color: '#1890ff',
    name: 'Ana',
    roomId: 'ROOM01',
    userId: 'u1',
};

describe('session seat storage', () => {
    beforeEach(() => {
        sessionStorage.clear();
    });

    it('round-trips a valid seat and accepts a custom color', () => {
        rememberSessionSeat({ ...seat, color: 'rebeccapurple' });

        expect(readSessionSeat()).toEqual({ ...seat, color: 'rebeccapurple' });
    });

    it('rejects values the server would refuse on join', () => {
        const over = (length: number) => 'x'.repeat(length + 1);
        const invalid: Record<string, unknown>[] = [
            { ...seat, avatar: over(MAX_AVATAR_LENGTH) },
            { ...seat, color: over(MAX_COLOR_LENGTH) },
            { ...seat, name: over(MAX_NAME_LENGTH) },
            { ...seat, roomId: over(MAX_NAME_LENGTH) },
            { ...seat, userId: '   ' },
        ];
        for (const value of invalid) {
            sessionStorage.setItem(SESSION_SEAT_STORAGE_KEY, JSON.stringify(value));
            expect(readSessionSeat()).toBeNull();
            expect(sessionStorage.getItem(SESSION_SEAT_STORAGE_KEY)).toBeNull();
        }
    });

    it('normalizes the stored room code to the form the server matches', () => {
        rememberSessionSeat({ ...seat, roomId: '  room01 ' });

        expect(readSessionSeat()?.roomId).toBe('ROOM01');
        expect(JSON.parse(sessionStorage.getItem(SESSION_SEAT_STORAGE_KEY) ?? '{}').roomId).toBe(
            'ROOM01'
        );
    });

    it('keeps only the seat fields when the record carries extras', () => {
        sessionStorage.setItem(
            SESSION_SEAT_STORAGE_KEY,
            JSON.stringify({ ...seat, injected: 'x' })
        );

        expect(Object.keys(readSessionSeat() ?? {}).sort()).toEqual([
            'avatar',
            'color',
            'name',
            'roomId',
            'userId',
        ]);
    });

    it('drops a stored room code that is only whitespace', () => {
        sessionStorage.setItem(
            SESSION_SEAT_STORAGE_KEY,
            JSON.stringify({ ...seat, roomId: '   ' })
        );

        expect(readSessionSeat()).toBeNull();
        expect(sessionStorage.getItem(SESSION_SEAT_STORAGE_KEY)).toBeNull();
    });

    it('keeps a user id longer than the name limit because the server has no cap', () => {
        const userId = 'u'.repeat(MAX_NAME_LENGTH + 100);
        rememberSessionSeat({ ...seat, userId });

        expect(readSessionSeat()?.userId).toBe(userId);
    });
});
