import { describe, expect, it } from 'vitest';
import { ErrorEpisode } from './errorEpisode';

describe('ErrorEpisode', () => {
    it('reports an error once, however often the viewer re-enters error', () => {
        const e = new ErrorEpisode();
        expect(e.shouldReport('loading', 'A')).toBe(false);
        expect(e.shouldReport('error', 'A')).toBe(true);
        // A token refresh or Retry: loading, then error again; same episode.
        expect(e.shouldReport('loading', 'A')).toBe(false);
        expect(e.shouldReport('error', 'A')).toBe(false);
        expect(e.shouldReport('error', 'A')).toBe(false);
    });

    it('a new episode after the viewer plays again', () => {
        const e = new ErrorEpisode();
        expect(e.shouldReport('error', 'A')).toBe(true);
        expect(e.shouldReport('streaming', 'A')).toBe(false);
        expect(e.shouldReport('error', 'A')).toBe(true);
    });

    it('a new episode when the viewer is pointed at another failing camera', () => {
        const e = new ErrorEpisode();
        expect(e.shouldReport('error', 'A')).toBe(true);
        expect(e.shouldReport('loading', 'B')).toBe(false);
        expect(e.shouldReport('error', 'B')).toBe(true);
        // Cleared and set again to another failing camera, too.
        expect(e.shouldReport('idle', '')).toBe(false);
        expect(e.shouldReport('error', 'C')).toBe(true);
    });
});
