import { expect, test, type BrowserContext, type Page } from '@playwright/test';

import { armSocketDrop, countDroppedSockets, dropSocketAfterSession } from './support/connection';
import { createRoom, ensureName } from './support/room-session';

test.use({ locale: 'en-US' });

/** Accessible name of the estimation card every started room deals. */
const ESTIMATE_FIVE = 'Select estimate 5';

/** Copy a voter sees on a room whose host has not staged a story yet. */
const SETUP_WAITING = 'Waiting for the host to set up the session';

/**
 * Joins `roomCode` from a fresh tab of a browser that is already in a room,
 * confirming the switch dialog that ends the previous session.
 *
 * @param context - Browser context that already holds the previous room session.
 * @param roomCode - Room to switch to.
 * @param name - Display name of the participant.
 * @returns The new tab, once the switch is confirmed.
 */
const switchTab = async (
    context: BrowserContext,
    roomCode: string,
    name: string
): Promise<Page> => {
    const page = await context.newPage();
    await page.goto(`/#${roomCode}`);
    await ensureName(page, name);
    await page.getByRole('button', { name: 'Join Room Now' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Another session is open');
    await page.getByRole('button', { name: 'End it and continue' }).click();
    return page;
};

/** Reads the stored room token of `roomCode` as seen by `page`. */
const readRoomToken = (page: Page, roomCode: string): Promise<string | null> =>
    page.evaluate((code) => localStorage.getItem(`planit_room_token:${code}`), roomCode);

test.describe('Reconnect during a room switch', () => {
    test('a drop between session and room state rejoins the new room', async ({ browser }) => {
        const roomA = await createRoom(browser);
        const roomB = await createRoom(browser);
        const userContext = await browser.newContext({ locale: 'en-US' });

        try {
            const tabA = await userContext.newPage();
            await tabA.goto(`/#${roomA.roomCode}`);
            await ensureName(tabA, 'dddd');
            await tabA.getByRole('button', { name: 'Join Room Now' }).click();
            await expect(
                tabA.getByRole('button', { name: ESTIMATE_FIVE, exact: true })
            ).toBeVisible();
            const tokenA = await readRoomToken(tabA, roomA.roomCode);
            expect(tokenA).toBeTruthy();

            // The switch tab drops its socket right after room B's session,
            // before room B's room state can tell it which room it is in.
            const tabB = await userContext.newPage();
            await dropSocketAfterSession(tabB);
            await tabB.goto(`/#${roomB.roomCode}`);
            await ensureName(tabB, 'dddd');
            await tabB.getByRole('button', { name: 'Join Room Now' }).click();
            await expect(tabB.getByRole('dialog')).toContainText('Another session is open');
            await armSocketDrop(tabB);
            await tabB.getByRole('button', { name: 'End it and continue' }).click();
            await expect.poll(() => countDroppedSockets(tabB)).toBe(1);

            // The reconnect replays the pending join, so room B is what shows.
            await expect(
                tabB.getByRole('button', { name: ESTIMATE_FIVE, exact: true })
            ).toBeVisible({ timeout: 15000 });
            await expect(roomB.adminPage.getByText('Participants (2)')).toBeVisible();
            await expect(roomB.adminPage.locator('li').filter({ hasText: 'dddd' })).toHaveCount(1);
            await expect(roomA.adminPage.getByText('Participants (1)')).toBeVisible();
            await expect(roomA.adminPage.locator('li').filter({ hasText: 'dddd' })).toHaveCount(0);

            // Room A's record never holds room B's token. The superseded tab
            // removes it when its session ends, so it is either still room A's
            // token or gone.
            const tokenB = await readRoomToken(tabB, roomB.roomCode);
            expect(tokenB).toBeTruthy();
            expect([tokenA, null]).toContain(await readRoomToken(tabB, roomA.roomCode));
        } finally {
            await userContext.close();
            await roomB.adminContext.close();
            await roomA.adminContext.close();
        }
    });

    test('a reload on the new room setup stays on it and never returns to the old room', async ({
        browser,
    }) => {
        const roomA = await createRoom(browser);
        const roomB = await createRoom(browser, 'Host B', undefined, { skipSetup: true });
        const userContext = await browser.newContext({ locale: 'en-US' });

        try {
            const tabA = await userContext.newPage();
            await tabA.goto(`/#${roomA.roomCode}`);
            await ensureName(tabA, 'dddd');
            await tabA.getByRole('button', { name: 'Join Room Now' }).click();
            await expect(
                tabA.getByRole('button', { name: ESTIMATE_FIVE, exact: true })
            ).toBeVisible();

            const tabB = await switchTab(userContext, roomB.roomCode, 'dddd');
            await expect(tabB.getByText(SETUP_WAITING)).toBeVisible();

            // A reload restores the seat of room B while the server still has
            // the room; the old room must never come back instead.
            await tabB.reload();
            await expect(tabB.getByText(SETUP_WAITING)).toBeVisible({ timeout: 10000 });
            await expect(
                tabB.getByRole('button', { name: ESTIMATE_FIVE, exact: true })
            ).toHaveCount(0);
            await expect(tabB.getByText(roomA.roomCode)).toHaveCount(0);
            expect(await tabB.evaluate(() => localStorage.getItem('planit_active_room'))).toBe(
                roomB.roomCode
            );
        } finally {
            await userContext.close();
            await roomB.adminContext.close();
            await roomA.adminContext.close();
        }
    });
});
