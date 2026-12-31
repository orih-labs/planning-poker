import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { ConnectionStatus, SocketContext } from '../../context/socket-context/socket-context';
import { I18nProvider } from '../../i18n/i18n-provider';
import { createMockSocketValue } from '../../tests/socket-context.mock';
import { ConnectionBanner } from './connection-banner';

const renderBanner = (connectionStatus: ConnectionStatus) =>
    render(
        <SocketContext value={createMockSocketValue({ connectionStatus })}>
            <I18nProvider>
                <ConnectionBanner />
            </I18nProvider>
        </SocketContext>
    );

describe('ConnectionBanner', () => {
    it('keeps the polite live region mounted and announces the connected state', () => {
        const { rerender } = renderBanner('connecting');
        expect(screen.getByRole('status')).toHaveTextContent('Connecting to the server');

        rerender(
            <SocketContext value={createMockSocketValue({ connectionStatus: 'connected' })}>
                <I18nProvider>
                    <ConnectionBanner />
                </I18nProvider>
            </SocketContext>
        );

        // The region survives the visible warning; the connected message is
        // what the screen reader receives when the socket opens.
        expect(screen.getByRole('status')).toHaveTextContent('Connected to the server');
        expect(screen.queryByText('Connecting to the server')).toBeNull();
    });

    it('offers a reload and a manual retry once retries are exhausted', () => {
        renderBanner('failed');

        expect(screen.getByRole('status')).toHaveTextContent(
            'Unable to reconnect. Reload the page to try again.'
        );
        expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Retry now' })).toBeInTheDocument();
    });

    it('keeps the failed state in the polite region only', () => {
        renderBanner('failed');

        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByRole('status')).toHaveTextContent(
            'Unable to reconnect. Reload the page to try again.'
        );
    });

    it.each(['connecting', 'offline', 'reconnecting', 'waking'] as const)(
        'keeps the alert role for the %s state',
        (connectionStatus) => {
            renderBanner(connectionStatus);

            expect(screen.getByRole('alert')).toBeInTheDocument();
        }
    );

    it('retries through the socket action and reloads the page', () => {
        const retryConnection = vi.fn();
        const reload = vi.fn();
        const originalLocation = window.location;
        Object.defineProperty(window, 'location', {
            configurable: true,
            value: { ...originalLocation, reload },
        });
        try {
            render(
                <SocketContext
                    value={createMockSocketValue({ connectionStatus: 'failed', retryConnection })}
                >
                    <I18nProvider>
                        <ConnectionBanner />
                    </I18nProvider>
                </SocketContext>
            );

            fireEvent.click(screen.getByRole('button', { name: 'Retry now' }));
            fireEvent.click(screen.getByRole('button', { name: 'Reload' }));

            expect(retryConnection).toHaveBeenCalledTimes(1);
            expect(reload).toHaveBeenCalledTimes(1);
        } finally {
            Object.defineProperty(window, 'location', {
                configurable: true,
                value: originalLocation,
            });
        }
    });
});
