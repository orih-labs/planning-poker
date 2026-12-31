import type { Page } from '@playwright/test';

/** Handle the test uses to release the application-visible socket open. */
export interface HeldSocket {
    /** Releases held sockets, optionally keeping the original dial blocked. */
    release: (scope?: 'all' | 'replacements') => Promise<void>;
}

/** Builds the class that stands in for `window.WebSocket` inside the page. */
type SocketWrapperBuilder = (NativeWebSocket: typeof WebSocket) => typeof WebSocket;

/**
 * Socket wrapper installed on each instrumented page (see
 * {@link instrumentSocket}): one per page, and the only way to know which
 * builder it was.
 */
const instrumentedPages = new WeakMap<Page, SocketWrapperBuilder>();

/**
 * Replaces `window.WebSocket` in the page with the class `build` returns,
 * leaving Vite's hot reload connection on the native class.
 *
 * The wrapper intercepts `socket.onmessage` only, which is the idiom the
 * client uses; a consumer on `addEventListener('message')` would bypass the
 * drop helper. ponytail: hook the listener path too if the client changes.
 *
 * The builder runs in the page, so its source is concatenated into the
 * injected script as an expression (no template literal, no `eval`, which the
 * Nginx-served client's CSP forbids): it must stay self-contained, referencing
 * nothing outside its own body.
 *
 * One page takes one wrapper: installing a second one would subclass the first
 * proxy and throw at construction time, so a repeat install throws here, at
 * the call site.
 *
 * @param page - Page to instrument before navigation.
 * @param build - Self-contained factory for the wrapper class.
 */
const instrumentSocket = async (page: Page, build: SocketWrapperBuilder): Promise<void> => {
    if (instrumentedPages.has(page)) {
        throw new Error('instrumentSocket is already installed on this page');
    }
    if (page.url() !== 'about:blank') {
        throw new Error('instrumentSocket must run before navigation');
    }
    const source = build.toString();
    // A transpiler helper call (`__name`, `__publicField`, `_defineProperty`, …)
    // would be undefined in the page, leaving every socket unwrapped.
    const helperCall = /(?<![.\w$])_{1,2}\w+\s*\(/.exec(source);
    if (helperCall) {
        throw new Error('socket wrapper must be helper-free, found: ' + helperCall[0]);
    }
    // Reserved before the await so a concurrent install on the same page fails
    // here instead of stacking a second proxy.
    instrumentedPages.set(page, build);
    try {
        await page.addInitScript({
            content: [
                '(() => {',
                '    const NativeWebSocket = window.WebSocket;',
                '    const Wrapped = (' + source + ')(NativeWebSocket);',
                '    window.WebSocket = new Proxy(NativeWebSocket, {',
                '        construct(target, [url, protocols]) {',
                "            // Leave Vite's hot reload connection untouched.",
                "            if (protocols === 'vite-hmr') {",
                '                return new target(url, protocols);',
                '            }',
                '            return new Wrapped(url, protocols);',
                '        },',
                '    });',
                '})();',
            ].join('\n'),
        });
    } catch (error) {
        instrumentedPages.delete(page);
        throw error;
    }
};

const buildHeldSocket: SocketWrapperBuilder = (NativeWebSocket) => {
    let releaseFrom = Infinity;
    let nextSocketIndex = 0;
    const pendingOpens = new Map<number, () => void>();

    const release = (from: number) => {
        releaseFrom = from;
        for (const [index, open] of pendingOpens) {
            if (index >= releaseFrom) {
                pendingOpens.delete(index);
                open();
            }
        }
    };

    const host = window as typeof window & { __releaseDelayedSockets: typeof release };
    host.__releaseDelayedSockets = release;

    class HeldWebSocket {
        static readonly CONNECTING = 0;
        static readonly OPEN = 1;
        static readonly CLOSING = 2;
        static readonly CLOSED = 3;

        readyState = HeldWebSocket.CONNECTING;
        onopen: ((event: Event) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        private readonly native: WebSocket;
        private isClosed = false;

        constructor(url: string | URL, protocols?: string | string[]) {
            this.native = new NativeWebSocket(url, protocols);
            const index = nextSocketIndex++;
            this.native.onopen = (event) => {
                const open = () => {
                    if (this.isClosed) {
                        return;
                    }
                    this.readyState = HeldWebSocket.OPEN;
                    this.onopen?.(event);
                };
                if (index >= releaseFrom) {
                    open();
                    return;
                }
                pendingOpens.set(index, open);
            };
            this.native.onmessage = (event) => this.onmessage?.(event);
            this.native.onclose = (event) => {
                pendingOpens.delete(index);
                this.isClosed = true;
                this.readyState = HeldWebSocket.CLOSED;
                this.onclose?.(event);
            };
            this.native.onerror = (event) => this.onerror?.(event);
        }

        send(data: string): void {
            this.native.send(data);
        }

        close(): void {
            this.isClosed = true;
            this.readyState = HeldWebSocket.CLOSED;
            try {
                this.native.close();
            } catch {
                // The native socket may already be closing.
            }
        }
    }

    return HeldWebSocket as unknown as typeof WebSocket;
};

/**
 * Holds the `open` event the application sees until the test releases it.
 *
 * The native socket still connects to the server; only the callback the app
 * observes is deferred. This makes the queued-create and cold-start tests
 * deterministic: the test asserts the connecting/waking state first, then
 * releases the socket and waits for the resulting state.
 *
 * @param page - Page to instrument before navigation.
 * @returns A handle that releases the held sockets.
 */
export const holdSocketOpen = async (page: Page): Promise<HeldSocket> => {
    await instrumentSocket(page, buildHeldSocket);

    return {
        release: async (scope = 'all') => {
            await page.evaluate(
                (from) => {
                    const host = window as typeof window & {
                        __releaseDelayedSockets: (from: number) => void;
                    };
                    host.__releaseDelayedSockets(from);
                },
                scope === 'all' ? 0 : 1
            );
        },
    };
};

const buildDropAfterSessionSocket: SocketWrapperBuilder = (NativeWebSocket) => {
    const host = () =>
        window as typeof window & {
            __dropAfterNextSession?: boolean;
            __socketDrops?: number;
        };

    const isSessionFrame = (data: unknown): boolean => {
        try {
            return JSON.parse(String(data))?.type === 'SESSION';
        } catch {
            return false;
        }
    };

    const noteDrop = () => {
        host().__socketDrops = (host().__socketDrops ?? 0) + 1;
    };

    class DropAfterSessionSocket extends NativeWebSocket {
        handler: ((event: MessageEvent) => void) | null = null;
        dropped = false;

        constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            super.onmessage = (event) => {
                if (this.dropped) {
                    return;
                }
                if (host().__dropAfterNextSession === true && isSessionFrame(event.data)) {
                    host().__dropAfterNextSession = false;
                    this.dropped = true;
                    try {
                        this.handler?.(event);
                    } finally {
                        this.close();
                        noteDrop();
                    }
                    return;
                }
                this.handler?.(event);
            };
        }

        get onmessage(): ((event: MessageEvent) => void) | null {
            return this.handler;
        }

        set onmessage(next: ((event: MessageEvent) => void) | null) {
            this.handler = next;
        }
    }

    return DropAfterSessionSocket as unknown as typeof WebSocket;
};

/**
 * Closes the application socket right after it delivers the next `SESSION`
 * frame, before any `ROOM_STATE` can arrive on it.
 *
 * Reproduces a transport drop in the middle of a room switch: the client holds
 * the new session token but not yet the room state that names its room. Later
 * sockets are left untouched so the reconnect can complete.
 *
 * The drop waits for {@link armSocketDrop}, so a `SESSION` the page receives
 * before the spec arms it — a seat restore on load, for instance — is not the
 * one that gets dropped.
 *
 * @param page - Page to instrument before navigation.
 */
export const dropSocketAfterSession = async (page: Page): Promise<void> => {
    await instrumentSocket(page, buildDropAfterSessionSocket);
};

const requireDropPage = (page: Page): void => {
    if (instrumentedPages.get(page) !== buildDropAfterSessionSocket) {
        throw new Error('drop helpers need dropSocketAfterSession on the same page');
    }
};

/**
 * Arms the next `SESSION` frame on `page` to be dropped (see
 * {@link dropSocketAfterSession}).
 *
 * Call it right before the action whose answer the spec wants to interrupt, so
 * the drop cannot land on an earlier frame the page asked for. ponytail: the
 * arm is one-shot and never expires; add a disarm when a spec needs to cancel
 * or re-arm within the same page.
 *
 * @param page - Page instrumented with {@link dropSocketAfterSession}.
 */
export const armSocketDrop = async (page: Page): Promise<void> => {
    requireDropPage(page);
    await page.evaluate(() => {
        (window as typeof window & { __dropAfterNextSession?: boolean }).__dropAfterNextSession =
            true;
    });
};

/**
 * Number of sockets {@link dropSocketAfterSession} has closed in `page` so far.
 *
 * Lets a spec assert that the drop it depends on really happened instead of
 * passing because the transport never reached the instrumented frame.
 *
 * @param page - Instrumented page.
 * @returns Count of dropped sockets.
 */
export const countDroppedSockets = async (page: Page): Promise<number> => {
    requireDropPage(page);
    return page.evaluate(
        () => (window as typeof window & { __socketDrops?: number }).__socketDrops ?? 0
    );
};
