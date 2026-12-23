import { afterEach, describe, expect, it, vi } from 'vitest';
import { saveSnapshot } from './CameraViewer';
import { TokenHolder } from '../cameraAuth';

// A snapshot that cannot be fetched used to fail silently; the viewer now says so.
describe('saveSnapshot', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('reports a refused snapshot instead of failing silently', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }));
        const onFail = vi.fn();
        saveSnapshot('Cam', 'webrtc', { current: null }, new TokenHolder(), onFail);
        await vi.waitFor(() => expect(onFail).toHaveBeenCalledWith('Snapshot not saved: HTTP 403'));
    });

    it('reports a request that never reached the gateway', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Failed to fetch')));
        const onFail = vi.fn();
        saveSnapshot('Cam', 'webrtc', { current: null }, new TokenHolder(), onFail);
        await vi.waitFor(() => expect(onFail).toHaveBeenCalledWith('Snapshot not saved: Failed to fetch'));
    });
});
