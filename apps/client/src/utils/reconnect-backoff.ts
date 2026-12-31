/** First retry waits at most this long; every further retry doubles it. */
export const RECONNECT_BASE_DELAY_MS = 2000;

/** Ceiling for a single reconnect wait. */
export const RECONNECT_MAX_DELAY_MS = 30_000;

/** Retries before the client stops dialing and offers a reload. */
export const MAX_RECONNECT_ATTEMPTS = 10;

/**
 * Full-jitter exponential backoff: waits a random slice of the capped window
 * so clients that dropped together do not dial together.
 *
 * @param attempt - Zero-based index of the retry being scheduled.
 * @param random - Random source in `[0, 1)`; injectable for tests.
 * @returns Delay before the next dial, in milliseconds; never zero, so a retry
 *          always yields to the event loop instead of dialing in the same tick.
 */
export const reconnectDelay = (attempt: number, random: () => number = Math.random): number => {
    const windowMs = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** attempt);
    return Math.max(1, Math.floor(random() * windowMs));
};
