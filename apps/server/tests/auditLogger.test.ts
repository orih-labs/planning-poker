import { afterEach, describe, expect, it, vi } from 'vitest';

import { auditLog, formatAuditRecord } from '../src/auditLogger.js';
import { boot, roomIdOf, send, shutdownHandlers } from './support/socketHarness.js';

describe('formatAuditRecord', () => {
    it('keeps the shape of a record identical whether or not identifiers arrive', () => {
        const withIds = formatAuditRecord({
            action: 'user.kicked',
            outcome: 'denied',
            roomId: 'ROOM01',
            userId: 'user_2',
        });
        const withoutIds = formatAuditRecord({ action: 'user.kicked', outcome: 'denied' });

        expect(Object.keys(withIds).sort()).toEqual(Object.keys(withoutIds).sort());
        expect(withIds.roomId).toBe('ROO');
        expect(withoutIds.roomId).toBeNull();
        expect(withoutIds.userId).toBeNull();
    });

    it('stamps the record with the server clock', () => {
        const record = formatAuditRecord({ action: 'room.created', outcome: 'allowed' });

        expect(record.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        expect(Number.isNaN(Date.parse(record.at))).toBe(false);
    });

    it('carries the action and outcome through untouched', () => {
        const record = formatAuditRecord({
            action: 'message.throttled',
            outcome: 'denied',
            roomId: 'ROOM01',
        });

        expect(record.action).toBe('message.throttled');
        expect(record.outcome).toBe('denied');
    });

    it('holds no participant data beyond the identifiers', () => {
        const record = formatAuditRecord({
            action: 'user.kicked',
            outcome: 'allowed',
            roomId: 'ROOM01',
            userId: 'user_2',
        });

        // The record is flat, so anything beyond the five documented fields would
        // be visible here.
        expect(Object.keys(record).sort()).toEqual(['action', 'at', 'outcome', 'roomId', 'userId']);
    });

    it('redacts the room code to a prefix shared by every entry for that room', () => {
        const created = formatAuditRecord({
            action: 'room.created',
            outcome: 'allowed',
            roomId: 'VATQWVR6',
        });
        const promoted = formatAuditRecord({
            action: 'user.promoted',
            outcome: 'allowed',
            roomId: 'VATQWVR6',
        });

        expect(created.roomId).toBe('VAT');
        expect(promoted.roomId).toBe(created.roomId);
        expect(
            formatAuditRecord({ action: 'room.created', outcome: 'allowed', roomId: ' vatqwvr6 ' })
                .roomId
        ).toBe('VAT');
        expect(JSON.stringify(created)).not.toContain('VATQWVR6');
    });
});

describe('auditLog', () => {
    it('writes exactly one line of JSON per record', () => {
        const written: string[] = [];
        const spy = vi.spyOn(console, 'info').mockImplementation((line: string) => {
            written.push(String(line));
        });

        try {
            auditLog({ action: 'room.created', outcome: 'allowed', roomId: 'ROOM01' });
            auditLog({
                action: 'user.kicked',
                outcome: 'allowed',
                roomId: 'ROOM01',
                userId: 'user_2',
            });
        } finally {
            spy.mockRestore();
        }

        expect(written).toHaveLength(2);
        written.forEach((line) => expect(line).not.toContain('\n'));
        expect(JSON.parse(written[0])).toMatchObject({
            action: 'room.created',
            outcome: 'allowed',
            roomId: 'ROO',
        });
    });
});

describe('auditLog on room creation', () => {
    afterEach(() => {
        shutdownHandlers();
    });

    it('does not write the full room code to the audit line', () => {
        const written: string[] = [];
        const spy = vi
            .spyOn(console, 'info')
            .mockImplementation((line: string) => written.push(String(line)));

        try {
            const { connect } = boot();
            const host = connect();
            send(host, 'CREATE_ROOM', { name: 'Alice' });
            const roomId = roomIdOf(host);

            const created = written
                .map((line) => JSON.parse(line))
                .find((record) => record.action === 'room.created');

            expect(created.roomId).toBe(roomId.slice(0, 3));
            expect(written.join('\n')).not.toContain(roomId);
        } finally {
            spy.mockRestore();
        }
    });
});
