import { describe, expect, it } from 'vitest';

import {
    MAX_RECONNECT_ATTEMPTS,
    RECONNECT_BASE_DELAY_MS,
    RECONNECT_MAX_DELAY_MS,
    reconnectDelay,
} from './reconnect-backoff';

describe('reconnectDelay', () => {
    it('waits inside an exponential window', () => {
        expect(reconnectDelay(0, () => 0.5)).toBe(RECONNECT_BASE_DELAY_MS / 2);
        expect(reconnectDelay(1, () => 0.5)).toBe(RECONNECT_BASE_DELAY_MS);
        expect(reconnectDelay(2, () => 0.5)).toBe(RECONNECT_BASE_DELAY_MS * 2);
    });

    it('caps the window at the ceiling', () => {
        expect(reconnectDelay(10, () => 0.999)).toBeLessThanOrEqual(RECONNECT_MAX_DELAY_MS);
        expect(reconnectDelay(50, () => 0.999)).toBe(Math.floor(RECONNECT_MAX_DELAY_MS * 0.999));
    });

    it('jitters so clients that dropped together wait different delays', () => {
        const values = [0.1, 0.5, 0.9].map((value) => reconnectDelay(1, () => value));
        expect(new Set(values).size).toBe(values.length);
    });

    it('never returns a zero delay', () => {
        expect(reconnectDelay(0, () => 0)).toBe(1);
    });

    it('keeps the retry budget finite', () => {
        expect(MAX_RECONNECT_ATTEMPTS).toBe(10);
    });
});
