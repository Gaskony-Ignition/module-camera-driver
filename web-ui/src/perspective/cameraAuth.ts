import { useEffect, useState } from 'react';
import { ComponentStore, ComponentStoreDelegate } from '@inductiveautomation/perspective-client';

/**
 * Client side of the camera Perspective auth bridge.
 *
 * A Perspective session cannot authenticate to /data/camera-driver/* directly (it is not a
 * Gateway web session), so each camera component's gateway-side CameraComponentDelegate hands
 * the browser a short-lived token. The token is minted for that one component: it covers only
 * the camera(s) the component shows, allows PTZ only when the component offers it, and dies with
 * the component and with the Perspective session's sign-in. So every component keeps its own
 * token here (TokenHolder), and asks for a new one when the camera it shows changes.
 */

const EVENT_REQUEST = 'camera-auth-request';
const EVENT_TOKEN = 'camera-auth-token';
const DEFAULT_TTL_MS = 120000;

export interface TokenState {
    token: string | null;
    /** Why the gateway issued no token (for example, the session is not signed in). */
    error: string | null;
}

type Listener = (state: TokenState) => void;

export class TokenHolder {
    private state: TokenState = { token: null, error: null };
    private readonly listeners = new Set<Listener>();

    get(): string | null {
        return this.state.token;
    }

    getState(): TokenState {
        return this.state;
    }

    set(state: TokenState): void {
        this.state = state;
        this.listeners.forEach((l) => l(state));
    }

    subscribe(listener: Listener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }
}

/** React hook returning a component's token state, re-rendering when it arrives or changes. */
export function useCameraToken(holder: TokenHolder): TokenState {
    const [state, setState] = useState<TokenState>(holder.getState());
    useEffect(() => {
        setState(holder.getState());
        return holder.subscribe(setState);
    }, [holder]);
    return state;
}

/** Header object attaching the camera token to a fetch, or undefined when no token is available yet. */
export function cameraAuthHeaders(token: string | null): Record<string, string> | undefined {
    return token ? { 'X-Camera-Token': token } : undefined;
}

/**
 * Client-side delegate paired with the gateway CameraComponentDelegate. Requests a token on
 * construction and refreshes it before expiry; the token lives in this delegate's own holder.
 */
export class CameraAuthDelegate extends ComponentStoreDelegate {
    readonly holder = new TokenHolder();
    private refreshTimer: number | null = null;

    /** Delay before asking again when no reply has come; doubles to at most 15 s. */
    private retryMs = 2000;
    /** Requests sent since the last reply; after MAX_UNANSWERED the pace drops to STEADY_MS. */
    private unanswered = 0;
    private disposed = false;
    static readonly MAX_UNANSWERED = 8;
    /** While the gateway stays silent (restart, network gone), ask this often, for good. */
    static readonly STEADY_MS = 45000;

    constructor(componentStore: ComponentStore) {
        super(componentStore);
        this.requestToken();
    }

    /**
     * Asks the gateway for a token for the component's current properties, and keeps asking
     * until a reply comes: on a cold session the first request (and the gateway's own push at
     * startup) can be lost, and without a retry the viewer stayed at "Connecting" for good.
     */
    requestToken(): void {
        // An explicit request (the component mounted again, or its camera changed) revives a
        // disposed delegate; the timers below never do.
        this.disposed = false;
        this.unanswered = 0;
        this.retryMs = 2000;
        this.send();
    }

    private send(): void {
        if (this.disposed) return;
        this.unanswered++;
        try {
            this.fireEvent(EVENT_REQUEST, {});
        } catch {
            // The gateway delegate may not be ready yet; the retry below asks again.
        }
        if (this.unanswered >= CameraAuthDelegate.MAX_UNANSWERED) {
            // The gateway has been silent a while (restarting, or the network is down). Keep
            // asking, slowly, so the viewer recovers by itself when it is back; only dispose()
            // (the component leaving the page) stops this.
            this.schedule(CameraAuthDelegate.STEADY_MS);
            return;
        }
        this.schedule(this.retryMs);
        this.retryMs = Math.min(this.retryMs * 2, 15000);
    }

    /** The component is gone from the page: stop refreshing and retrying. */
    dispose(): void {
        this.disposed = true;
        this.clearTimer();
    }

    private clearTimer(): void {
        if (this.refreshTimer !== null) {
            window.clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
        }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    handleEvent(eventName: string, eventObject: Record<string, any>): void {
        if (eventName !== EVENT_TOKEN || !eventObject) {
            return;
        }
        this.retryMs = 2000;
        this.unanswered = 0;
        if (typeof eventObject.token === 'string') {
            this.holder.set({ token: eventObject.token, error: null });
            const ttlMs = typeof eventObject.ttlMs === 'number' ? eventObject.ttlMs : DEFAULT_TTL_MS;
            this.schedule(Math.max(5000, ttlMs * 0.8));
        } else if (typeof eventObject.error === 'string') {
            this.holder.set({ token: null, error: eventObject.error });
            // Sign-in can happen later in the same session: ask again from time to time.
            this.schedule(15000);
        }
    }

    private schedule(ms: number): void {
        this.clearTimer();
        if (this.disposed) return;
        this.refreshTimer = window.setTimeout(() => this.send(), ms);
    }
}

/**
 * The token holder of a rendered component (its delegate's), or a holder that never gets a token
 * when the component has no delegate (for example in a unit test).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function holderOf(store: any): TokenHolder {
    const delegate = store && store.delegate;
    return delegate instanceof CameraAuthDelegate ? delegate.holder : EMPTY_HOLDER;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function delegateOf(store: any): CameraAuthDelegate | null {
    const delegate = store && store.delegate;
    return delegate instanceof CameraAuthDelegate ? delegate : null;
}

const EMPTY_HOLDER = new TokenHolder();
