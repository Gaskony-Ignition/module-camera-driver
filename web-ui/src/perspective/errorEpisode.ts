/**
 * When the Camera Viewer fires onError: once per error episode. An episode starts when the
 * viewer goes into error; retries and token refreshes that re-enter error are the same episode.
 * It ends when the viewer plays again, or when it is pointed at another camera (a failing camera
 * switched to another failing camera is a new failure).
 */
export class ErrorEpisode {
    private reported = false;
    private camera: string | null = null;

    /** Call with the current status (and camera); true means fire onError now. */
    shouldReport(status: string, camera: string): boolean {
        if (camera !== this.camera) {
            this.camera = camera;
            this.reported = false;
        }
        if (status === 'streaming') {
            this.reported = false;
            return false;
        }
        if (status === 'error' && !this.reported) {
            this.reported = true;
            return true;
        }
        return false;
    }
}
