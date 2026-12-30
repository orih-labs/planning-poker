import { expect, test, type Page } from '@playwright/test';

import { createRoom, joinRoom } from './support/room-session';

const readSeat = (page: Page) =>
    page.evaluate(() => JSON.parse(sessionStorage.getItem('planit_session_seat') ?? 'null'));

test.describe('Reload restores the seat', () => {
    test('a reloaded tab rejoins the room as the participant it stored', async ({ browser }) => {
        const { adminContext, adminPage, roomCode } = await createRoom(browser, 'Admin');
        const { voterContext, voterPage } = await joinRoom(browser, roomCode, 'Voter 1');
        try {
            const seat = await readSeat(voterPage);
            expect(seat?.userId).toBeTruthy();

            // The lobby must never render while the seat is being claimed.
            await voterPage.addInitScript(() => {
                const flags = window as unknown as { sawLobby?: boolean };
                flags.sawLobby = false;
                const watch = () => {
                    if (document.body?.innerText.includes('Create or Join a Room')) {
                        flags.sawLobby = true;
                    }
                };
                new MutationObserver(watch).observe(document, { childList: true, subtree: true });
                watch();
            });
            await voterPage.reload();

            await expect(
                voterPage.getByRole('button', { name: 'Select estimate 5', exact: true })
            ).toBeVisible({ timeout: 10000 });
            await expect(adminPage.locator('li').filter({ hasText: 'Voter 1' })).toHaveCount(1);
            expect(await readSeat(voterPage)).toEqual(seat);
            expect(
                await voterPage.evaluate(
                    () => (window as unknown as { sawLobby?: boolean }).sawLobby
                )
            ).toBe(false);
        } finally {
            await voterContext.close();
            await adminContext.close();
        }
    });

    test('a token the server no longer honours clears the seat and shows the lobby', async ({
        browser,
    }) => {
        const { adminContext, roomCode } = await createRoom(browser, 'Admin');
        const { voterContext, voterPage } = await joinRoom(browser, roomCode, 'Voter 1');
        try {
            await voterPage.evaluate(() => {
                sessionStorage.setItem('planit_session_token', 'unknown-token');
            });
            await voterPage.reload();

            await expect(
                voterPage.getByRole('heading', { name: '2. Create or Join a Room' })
            ).toBeVisible({ timeout: 10000 });
            await expect(voterPage.getByText(/No active room session/)).toBeVisible();
            await expect.poll(() => readSeat(voterPage)).toBeNull();
            await expect
                .poll(() =>
                    voterPage.evaluate(() => sessionStorage.getItem('planit_session_token'))
                )
                .toBeNull();
            await expect
                .poll(() => voterPage.evaluate(() => localStorage.getItem('planit_active_room')))
                .toBeNull();
            await expect
                .poll(() =>
                    voterPage.evaluate(
                        (code) => localStorage.getItem(`planit_room_token:${code}`),
                        roomCode
                    )
                )
                .toBeNull();
        } finally {
            await voterContext.close();
            await adminContext.close();
        }
    });
});
