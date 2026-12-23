import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
    ComponentProps,
    ComponentMeta,
    ComponentStore,
    ComponentStoreDelegate,
    PropertyTree,
    SizeObject,
} from '@inductiveautomation/perspective-client';
import { StreamMode, StreamStatus, ActiveTransport } from '../types';
import { CAMERA_THEME } from '../theme';
import { API } from '../../api/paths';
import { CameraAuthDelegate, TokenHolder, cameraAuthHeaders, delegateOf, holderOf, useCameraToken } from '../cameraAuth';
import { CameraStreamEngine } from '../../utils/CameraStreamEngine';
import { ErrorEpisode } from '../errorEpisode';

export const CAMERA_VIEWER_TYPE = 'cam.display.camera-viewer';

interface CameraViewerProps extends ComponentProps {
    props: {
        deviceName: string;
        mode: StreamMode;
        snapshotInterval: number;
        showOverlay: boolean;
        objectFit: 'contain' | 'cover' | 'fill';
        showSaveButton: boolean;
        showPtzControls: boolean;
        // The outputs as the property tree holds them now (see the re-assert effect).
        statusOut?: string;
        errorOut?: string;
        transportOut?: string;
    };
}

export function useCameraStream(
    deviceName: string,
    mode: StreamMode,
    snapshotInterval: number,
    videoRef: React.RefObject<HTMLVideoElement | null>,
    imgRef: React.RefObject<HTMLImageElement | null>,
    holder: TokenHolder
) {
    const { token, error: tokenError } = useCameraToken(holder);
    const tokenRef = useRef<string | null>(token);
    // The stream (re)starts when a token appears, not on every refresh: a refresh only
    // updates the ref the fetches read. A token goes back to null when the component asks
    // for a new one (the camera changed), so the new camera starts with its own token.
    const hasToken = token !== null;
    tokenRef.current = token;
    const [status, setStatus] = useState<StreamStatus>('idle');
    const [error, setError] = useState<string>('');
    const [activeMode, setActiveMode] = useState<ActiveTransport>(null);
    const engineRef = useRef<CameraStreamEngine | null>(null);

    const cleanup = useCallback(() => {
        if (engineRef.current) {
            engineRef.current.stop();
            engineRef.current = null;
        }
        setActiveMode(null);
    }, []);

    const start = useCallback(() => {
        cleanup();
        if (!deviceName) {
            setStatus('idle');
            return;
        }
        // Without a token every request would be refused; say why rather than spin.
        if (!tokenRef.current) {
            if (tokenError) {
                setStatus('error');
                setError(tokenError);
            } else {
                setStatus('loading');
            }
            return;
        }
        const videoEl = videoRef.current;
        if (!videoEl) return;

        setError('');
        const engine = new CameraStreamEngine(videoEl, imgRef.current, {
            deviceName,
            streamUrl: API.stream(deviceName),
            webrtcUrl: API.webrtc(deviceName),
            snapshotUrl: API.snapshot(deviceName),
            snapshotIntervalMs: snapshotInterval,
            // Re-read on every request so a token refresh mid-stream is always honoured.
            getAuthHeaders: () => cameraAuthHeaders(tokenRef.current),
            transportPreference: mode,
            onStatus: (engineStatus, detail) => {
                setStatus(engineStatus === 'connecting' ? 'loading' : engineStatus);
                setError(engineStatus === 'error' ? (detail?.error ?? 'Stream error') : '');
                if (detail?.transport) setActiveMode(detail.transport);
            },
        });
        engineRef.current = engine;
        engine.start();
    }, [deviceName, mode, snapshotInterval, cleanup, videoRef, imgRef, tokenError]);

    useEffect(() => {
        start();
        return cleanup;
    }, [start, cleanup, hasToken]);

    // A new token while in error (the old one expired during an outage) starts again, so the
    // viewer recovers when the gateway is back without anyone pressing Retry.
    const statusRef = useRef<StreamStatus>(status);
    statusRef.current = status;
    useEffect(() => {
        if (token !== null && statusRef.current === 'error') start();
        // Only a token change should trigger this; start() is current via the closure.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token]);

    return { status, error, activeMode, retry: start };
}

/** Asks the component's gateway delegate for a token for its current properties. */
export function useTokenForProps(store: unknown, key: string) {
    // When the component leaves the page, its delegate must stop asking the gateway.
    useEffect(() => () => delegateOf(store)?.dispose(), [store]);
    useEffect(() => {
        const delegate = delegateOf(store);
        if (!delegate) return;
        // The token in hand covers what the component showed before; drop it and ask again.
        delegate.holder.set({ token: null, error: null });
        delegate.requestToken();
    }, [store, key]);
}

/** Downloads a snapshot JPEG for the given device. */
export function saveSnapshot(
    deviceName: string,
    activeMode: ActiveTransport,
    imgRef: React.RefObject<HTMLImageElement | null>,
    holder: TokenHolder,
    onFail: (message: string) => void = () => undefined
) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `${deviceName}_${timestamp}.jpg`;

    if (activeMode === 'snapshot' && imgRef.current && imgRef.current.src.startsWith('blob:')) {
        // In snapshot mode, download directly from the existing blob URL
        const a = document.createElement('a');
        a.href = imgRef.current.src;
        a.download = filename;
        a.click();
    } else {
        // In WebRTC/MSE mode or no blob available, fetch a fresh snapshot
        fetch(API.snapshot(deviceName), { credentials: 'include', headers: cameraAuthHeaders(holder.get()) })
            .then(r => {
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r.blob();
            })
            .then(blob => {
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = filename;
                a.click();
                // Revoking at once can cancel the download before the browser has read the
                // blob; give it time.
                window.setTimeout(() => URL.revokeObjectURL(url), 10000);
            })
            .catch((e: unknown) => onFail(`Snapshot not saved: ${e instanceof Error ? e.message : String(e)}`));
    }
}

const ptzStyles = {
    container: {
        position: 'absolute' as const,
        top: 8,
        right: 8,
        display: 'flex',
        flexDirection: 'column' as const,
        alignItems: 'center',
        gap: 4,
        pointerEvents: 'auto' as const,
    },
    pad: {
        display: 'grid',
        gridTemplateColumns: '32px 32px 32px',
        gridTemplateRows: '32px 32px 32px',
        gap: 2,
    },
    btn: {
        width: 32,
        height: 32,
        border: 'none',
        borderRadius: 4,
        background: 'rgba(0,0,0,0.6)',
        color: '#fff',
        fontSize: 14,
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        userSelect: 'none' as const,
        touchAction: 'none' as const,
    },
    zoomRow: {
        display: 'flex',
        gap: 2,
    },
};

/** How often a held PTZ button repeats its move; the camera stops by itself after 5 s. */
const PTZ_REPEAT_MS = 2000;

function PtzControls({ deviceName, holder, onError }: {
    deviceName: string;
    holder: TokenHolder;
    onError: (message: string) => void;
}) {
    const held = useRef<number | null>(null);

    // A failed command is shown, not swallowed: a PTZ pad that silently does nothing is the
    // worst outcome for an operator.
    const send = (url: string) => {
        fetch(url, { method: 'POST', credentials: 'include', headers: cameraAuthHeaders(holder.get()) })
            .then(async (r) => {
                if (!r.ok) {
                    const text = (await r.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
                    onError(`PTZ failed (HTTP ${r.status})${text ? ': ' + text.slice(0, 160) : ''}`);
                }
            })
            .catch((e: unknown) => onError(`PTZ failed: ${e instanceof Error ? e.message : String(e)}`));
    };

    const release = () => {
        if (held.current !== null) {
            window.clearInterval(held.current);
            held.current = null;
        }
    };
    useEffect(() => release, []);

    const sendMove = (pan: number, tilt: number, zoom: number) => {
        release();
        send(API.ptzMove(deviceName, pan, tilt, zoom));
        held.current = window.setInterval(() => send(API.ptzMove(deviceName, pan, tilt, zoom)), PTZ_REPEAT_MS);
    };

    const sendStop = () => {
        release();
        send(API.ptzStop(deviceName));
    };

    const onStart = (pan: number, tilt: number, zoom: number) => (e: React.MouseEvent | React.TouchEvent) => {
        e.preventDefault();
        sendMove(pan, tilt, zoom);
    };

    const onEnd = (e: React.MouseEvent | React.TouchEvent) => {
        e.preventDefault();
        if (held.current !== null) sendStop();
    };

    // Enter/Space mirror the mouse/touch hold -- with only onMouseDown/onMouseUp
    // bound, a Tab-reachable button did nothing on Enter/Space (2.1.1).
    const btnProps = (pan: number, tilt: number, zoom: number) => ({
        onMouseDown: onStart(pan, tilt, zoom),
        onMouseUp: onEnd,
        onMouseLeave: onEnd,
        onTouchStart: onStart(pan, tilt, zoom),
        onTouchEnd: onEnd,
        onKeyDown: (e: React.KeyboardEvent) => {
            if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                e.preventDefault();
                sendMove(pan, tilt, zoom);
            }
        },
        onKeyUp: (e: React.KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                sendStop();
            }
        },
    });

    const empty = { width: 32, height: 32 };

    return (
        <div style={ptzStyles.container}>
            <div style={ptzStyles.pad}>
                <div style={empty} />
                <button style={ptzStyles.btn} {...btnProps(0, 0.5, 0)} title="Tilt Up" aria-label="Tilt up">{'\u25B2'}</button>
                <div style={empty} />
                <button style={ptzStyles.btn} {...btnProps(-0.5, 0, 0)} title="Pan Left" aria-label="Pan left">{'\u25C0'}</button>
                <button style={ptzStyles.btn} onClick={sendStop} title="Stop" aria-label="Stop PTZ movement">{'\u25A0'}</button>
                <button style={ptzStyles.btn} {...btnProps(0.5, 0, 0)} title="Pan Right" aria-label="Pan right">{'\u25B6'}</button>
                <div style={empty} />
                <button style={ptzStyles.btn} {...btnProps(0, -0.5, 0)} title="Tilt Down" aria-label="Tilt down">{'\u25BC'}</button>
                <div style={empty} />
            </div>
            <div style={ptzStyles.zoomRow}>
                <button style={{ ...ptzStyles.btn, width: 48 }} {...btnProps(0, 0, 0.5)} title="Zoom In" aria-label="Zoom in">+</button>
                <button style={{ ...ptzStyles.btn, width: 48 }} {...btnProps(0, 0, -0.5)} title="Zoom Out" aria-label="Zoom out">{'\u2212'}</button>
            </div>
        </div>
    );
}

const styles = {
    container: {
        position: 'relative' as const,
        width: '100%',
        height: '100%',
        background: CAMERA_THEME.bg,
        overflow: 'hidden',
    },
    video: (objectFit: React.CSSProperties['objectFit']) => ({
        width: '100%',
        height: '100%',
        objectFit,
        background: CAMERA_THEME.bg,
        display: 'block',
    }),
    img: (objectFit: React.CSSProperties['objectFit']) => ({
        width: '100%',
        height: '100%',
        objectFit,
        background: CAMERA_THEME.bg,
        display: 'block',
    }),
    overlay: {
        position: 'absolute' as const,
        bottom: 0,
        left: 0,
        right: 0,
        padding: '6px 10px',
        background: CAMERA_THEME.overlayGradient,
        color: CAMERA_THEME.text,
        fontSize: '12px',
        fontFamily: CAMERA_THEME.fontFamily,
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        pointerEvents: 'none' as const,
    },
    saveBtn: {
        pointerEvents: 'auto' as const,
        background: 'rgba(0,0,0,0.5)',
        border: 'none',
        color: '#fff',
        fontSize: '11px',
        padding: '2px 8px',
        borderRadius: 3,
        cursor: 'pointer',
    },
    statusDot: (status: StreamStatus) => ({
        width: 8,
        height: 8,
        borderRadius: '50%',
        display: 'inline-block',
        marginRight: 6,
        background: status === 'streaming' ? CAMERA_THEME.success
                  : status === 'error'     ? CAMERA_THEME.error
                  :                          CAMERA_THEME.warning,
    }),
    centerOverlay: {
        position: 'absolute' as const,
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column' as const,
        alignItems: 'center',
        justifyContent: 'center',
        color: CAMERA_THEME.textMuted,
        fontSize: '13px',
        fontFamily: CAMERA_THEME.fontFamily,
    },
    errorText: {
        color: CAMERA_THEME.error,
        textAlign: 'center' as const,
        maxWidth: '80%',
        lineHeight: 1.5,
    },
    retryBtn: {
        marginTop: 8,
        background: 'rgba(255,255,255,0.12)',
        border: `1px solid ${CAMERA_THEME.textMuted}`,
        color: CAMERA_THEME.text,
        fontSize: '12px',
        padding: '4px 12px',
        borderRadius: 4,
        cursor: 'pointer',
    },
    saveCorner: {
        position: 'absolute' as const,
        bottom: 6,
        right: 6,
    },
    notice: {
        position: 'absolute' as const,
        top: 8,
        left: 8,
        right: 120,
        padding: '4px 8px',
        background: 'rgba(0,0,0,0.75)',
        color: CAMERA_THEME.error,
        fontSize: '12px',
        fontFamily: CAMERA_THEME.fontFamily,
        borderRadius: 4,
    },
};

/** Whether the camera has PTZ, read from its status (null until known). */
function useHasPtz(deviceName: string, holder: TokenHolder, wanted: boolean): boolean | null {
    const { token } = useCameraToken(holder);
    const [hasPtz, setHasPtz] = useState<boolean | null>(null);
    useEffect(() => {
        setHasPtz(null);
        if (!wanted || !deviceName || !token) return;
        let live = true;
        fetch(API.deviceStatus(deviceName), { credentials: 'include', headers: cameraAuthHeaders(token) })
            .then((r) => (r.ok ? r.json() : null))
            .then((j) => { if (live) setHasPtz(Boolean(j && j.hasPTZ)); })
            .catch(() => { if (live) setHasPtz(false); });
        return () => { live = false; };
        // The token is in the deps only so the check runs once one exists, not on refreshes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [deviceName, wanted, token !== null]);
    return hasPtz;
}

function CameraViewerComponent(props: CameraViewerProps) {
    const {
        deviceName = '',
        mode = 'auto',
        snapshotInterval = 5000,
        showOverlay = true,
        objectFit = 'contain',
        showSaveButton = true,
        showPtzControls = false,
    } = props.props;
    const emitProps = props.emit({ style: styles.container });
    const holder = holderOf(props.store);
    // A token covers one camera and says whether PTZ is allowed, so these two ask for a new one.
    useTokenForProps(props.store, `${deviceName}|${showPtzControls}`);

    const videoRef = useRef<HTMLVideoElement | null>(null);
    const imgRef = useRef<HTMLImageElement | null>(null);

    const { status, error, activeMode, retry } = useCameraStream(deviceName, mode, snapshotInterval, videoRef, imgRef, holder);
    const hasPtz = useHasPtz(deviceName, holder, showPtzControls);
    // A short-lived message about an action the user just took (a PTZ move or a snapshot save
    // that failed), shown over the top of the picture where they are looking.
    const [notice, setNotice] = useState<string>('');
    useEffect(() => {
        if (!notice) return;
        const t = window.setTimeout(() => setNotice(''), 5000);
        return () => window.clearTimeout(t);
    }, [notice]);

    // onError fires once per error episode (see ErrorEpisode).
    const episodeRef = useRef(new ErrorEpisode());

    // Outputs for bindings and scripts: props.status / props.error, and component events.
    useEffect(() => {
        const store = props.store;
        try {
            store?.props?.write?.('status', status);
            store?.props?.write?.('error', error);
            store?.props?.write?.('transport', activeMode ?? '');
        } catch {
            // Designer preview without a live store: nothing to write to.
        }
        try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const events = (props as any).componentEvents;
            events?.fireComponentEvent?.('onStatusChange', { status, error, transport: activeMode ?? '' });
            if (episodeRef.current.shouldReport(status, deviceName)) {
                events?.fireComponentEvent?.('onError', { error });
            }
        } catch {
            // Same as above.
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [status, error, activeMode]);

    // A view's bidirectional bindings can start after the write above (a busy gateway) and put
    // the view's initial values into the outputs. Put ours back whenever the tree disagrees; no
    // events fire, as nothing changed in the viewer.
    const { statusOut, errorOut, transportOut } = props.props;
    useEffect(() => {
        const store = props.store;
        try {
            if (statusOut !== undefined && statusOut !== status) store?.props?.write?.('status', status);
            if (errorOut !== undefined && errorOut !== error) store?.props?.write?.('error', error);
            if (transportOut !== undefined && transportOut !== (activeMode ?? '')) store?.props?.write?.('transport', activeMode ?? '');
        } catch {
            // Designer preview without a live store: nothing to write to.
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [statusOut, errorOut, transportOut, status, error, activeMode]);

    const saveButton = showSaveButton && deviceName && status === 'streaming' && (
        <button
            style={styles.saveBtn}
            onClick={() => saveSnapshot(deviceName, activeMode, imgRef, holder, setNotice)}
            title="Save snapshot"
            aria-label="Save snapshot"
        >
            {'\u2B73'}
        </button>
    );

    return (
        // data-ptz: whether the PTZ capability is known yet (tests and styling can wait on it).
        <div {...emitProps} data-ptz={!showPtzControls ? 'off' : hasPtz === null ? 'unknown' : String(hasPtz)}>
            {/* Always render both video and img so refs are available for auto-mode fallback */}
            <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                style={{ ...styles.video(objectFit), display: (status === 'streaming' && (activeMode === 'mse' || activeMode === 'webrtc')) ? 'block' : 'none' }}
            />
            <img
                ref={imgRef}
                alt={deviceName}
                style={{ ...styles.img(objectFit), display: (status === 'streaming' && activeMode === 'snapshot') ? 'block' : 'none' }}
            />

            {!deviceName && (
                <div style={styles.centerOverlay}>
                    <span>No camera configured</span>
                </div>
            )}

            {status === 'loading' && (
                <div style={styles.centerOverlay}>
                    <span>Connecting...</span>
                </div>
            )}

            {status === 'error' && (
                <div style={styles.centerOverlay} role="alert">
                    <div style={styles.errorText}>{error}</div>
                    <button style={styles.retryBtn} onClick={retry} aria-label="Retry">Retry</button>
                </div>
            )}

            {showOverlay && deviceName && status === 'streaming' && (
                <div style={styles.overlay}>
                    <span>
                        <span style={styles.statusDot(status)} />
                        {deviceName}
                    </span>
                    {saveButton}
                </div>
            )}

            {/* The save button does not depend on the overlay: it gets its own corner. */}
            {!showOverlay && saveButton && (
                <div style={styles.saveCorner}>{saveButton}</div>
            )}

            {showPtzControls && deviceName && status === 'streaming' && hasPtz === true && (
                <PtzControls deviceName={deviceName} holder={holder} onError={setNotice} />
            )}

            {notice && (
                <div style={styles.notice} role="alert">{notice}</div>
            )}
        </div>
    );
}

export class CameraViewerMeta implements ComponentMeta {
    getComponentType(): string {
        return CAMERA_VIEWER_TYPE;
    }

    // ComponentMeta interface (Ignition SDK stub) requires ComponentType<any> — cannot narrow further
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getViewComponent(): React.ComponentType<any> {
        return CameraViewerComponent;
    }

    getDefaultSize(): SizeObject {
        return { width: 480, height: 360 };
    }

    getPropsReducer(tree: PropertyTree): CameraViewerProps['props'] {
        return {
            deviceName: tree.readString('deviceName', ''),
            mode: tree.readString('mode', 'auto') as StreamMode,
            snapshotInterval: tree.readNumber('snapshotInterval', 5000),
            showOverlay: tree.readBoolean('showOverlay', true),
            objectFit: tree.readString('objectFit', 'contain') as 'contain' | 'cover' | 'fill',
            showSaveButton: tree.readBoolean('showSaveButton', true),
            showPtzControls: tree.readBoolean('showPtzControls', false),
            statusOut: tree.readString('status', ''),
            errorOut: tree.readString('error', ''),
            transportOut: tree.readString('transport', ''),
        };
    }

    createDelegate(componentStore: ComponentStore): ComponentStoreDelegate {
        return new CameraAuthDelegate(componentStore);
    }
}
