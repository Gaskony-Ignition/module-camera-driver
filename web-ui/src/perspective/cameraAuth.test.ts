import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The Perspective client is a global at runtime; here a stand-in records what is sent.
const sent: string[] = [];
vi.mock('@inductiveautomation/perspective-client', () => ({
    ComponentStoreDelegate: class {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        constructor(_store: unknown) {}
        fireEvent(name: string) {
            sent.push(name);
        }
    },
}));

import { CameraAuthDelegate, TOKEN_TIMINGS } from './cameraAuth';

const asks = () => sent.filter((n) => n === 'camera-auth-request').length;

describe('CameraAuthDelegate production timings', () => {
    it('are the documented ones, and no test scale is in force without the flag', () => {
        expect(TOKEN_TIMINGS).toEqual({ firstRetryMs: 2000, maxRetryMs: 15000, maxUnanswered: 8, steadyMs: 45000, refreshShare: 0.8 });
        expect(window.localStorage.getItem('camdrv.testTimingScale')).toBeNull();
        vi.useFakeTimers();
        sent.length = 0;
        const d = new CameraAuthDelegate({});
        vi.advanceTimersByTime(1999);
        expect(sent.length).toBe(1);
        vi.advanceTimersByTime(1);
        expect(sent.length).toBe(2); // the first retry at 2 s, unscaled
        d.dispose();
        vi.useRealTimers();
    });
});

describe('CameraAuthDelegate test pace hook', () => {
    afterEach(() => {
        window.localStorage.removeItem('camdrv.testTimingScale');
        vi.useRealTimers();
    });
    it.each(['0.0001', '0.5', 'abc', '0'])('ignores %s: the first retry stays at 2 s', (v) => {
        window.localStorage.setItem('camdrv.testTimingScale', v);
        vi.useFakeTimers();
        sent.length = 0;
        const d = new CameraAuthDelegate({});
        vi.advanceTimersByTime(1999);
        expect(sent.length).toBe(1);
        d.dispose();
    });
    it('honours exactly 0.05 (the suite\'s value)', () => {
        window.localStorage.setItem('camdrv.testTimingScale', '0.05');
        vi.useFakeTimers();
        sent.length = 0;
        const d = new CameraAuthDelegate({});
        vi.advanceTimersByTime(100);
        expect(sent.length).toBe(2);
        d.dispose();
    });
});

describe('CameraAuthDelegate token requests', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        sent.length = 0;
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('an explicit request after the cap is sent at once and restarts the quick retries', () => {
        const d = new CameraAuthDelegate({});
        vi.advanceTimersByTime(5 * 60_000); // gateway silent: past the cap of quick retries
        const before = asks();
        d.requestToken();
        expect(asks()).toBe(before + 1);
        vi.advanceTimersByTime(2_000);
        expect(asks()).toBe(before + 2); // back to the 2 s first retry
        d.dispose();
    });

    it('a mounted component keeps asking at a steady pace through a long outage, and recovers', () => {
        const d = new CameraAuthDelegate({});
        vi.advanceTimersByTime(10 * 60_000);
        const at10 = asks();
        vi.advanceTimersByTime(20 * 60_000);
        // 20 more minutes at one ask per 45 s: about 26 more, never zero.
        expect(asks() - at10).toBeGreaterThanOrEqual(20);
        d.handleEvent('camera-auth-token', { token: 'T', ttlMs: 120_000 });
        expect(d.holder.get()).toBe('T');
        d.dispose();
    });

    it('dispose stops all asking; a remount (explicit request) starts it again', () => {
        const d = new CameraAuthDelegate({});
        d.dispose();
        const n = asks();
        vi.advanceTimersByTime(30 * 60_000);
        expect(asks()).toBe(n);
        d.requestToken(); // the component mounted again
        expect(asks()).toBe(n + 1);
        vi.advanceTimersByTime(2_000);
        expect(asks()).toBe(n + 2);
        d.dispose();
    });
});
