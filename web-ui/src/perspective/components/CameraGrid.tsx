import React, { useRef } from 'react';
import {
    ComponentProps,
    ComponentMeta,
    ComponentStore,
    ComponentStoreDelegate,
    PropertyTree,
    SizeObject,
} from '@inductiveautomation/perspective-client';
import { useCameraStream, useTokenForProps, saveSnapshot } from './CameraViewer';
import { StreamMode } from '../types';
import { CAMERA_THEME } from '../theme';
import { CameraAuthDelegate, TokenHolder, holderOf } from '../cameraAuth';

export const CAMERA_GRID_TYPE = 'cam.display.camera-grid';

interface CameraGridProps extends ComponentProps {
    props: {
        columns: number;
        rows: number;
        cameras: string[];
        mode: StreamMode;
        snapshotInterval: number;
        showOverlays: boolean;
        showSaveButtons: boolean;
        gap: number;
    };
}

const cellStyles = {
    container: {
        position: 'relative' as const,
        width: '100%',
        height: '100%',
        background: CAMERA_THEME.bg,
        overflow: 'hidden',
    },
    video: {
        width: '100%',
        height: '100%',
        objectFit: 'contain' as const,
        background: CAMERA_THEME.bg,
        display: 'block',
    },
    img: {
        width: '100%',
        height: '100%',
        objectFit: 'contain' as const,
        background: CAMERA_THEME.bg,
        display: 'block',
    },
    overlay: {
        position: 'absolute' as const,
        bottom: 0,
        left: 0,
        right: 0,
        padding: '4px 8px',
        background: CAMERA_THEME.overlayGradient,
        color: CAMERA_THEME.text,
        fontSize: '11px',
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
        padding: '1px 6px',
        borderRadius: 3,
        cursor: 'pointer',
    },
    statusDot: (streaming: boolean) => ({
        width: 6,
        height: 6,
        borderRadius: '50%',
        display: 'inline-block',
        marginRight: 4,
        background: streaming ? CAMERA_THEME.success : CAMERA_THEME.warning,
    }),
    centerOverlay: {
        position: 'absolute' as const,
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: CAMERA_THEME.textMuted,
        fontSize: '12px',
        fontFamily: CAMERA_THEME.fontFamily,
    },
    errorText: {
        color: CAMERA_THEME.error,
        textAlign: 'center' as const,
        fontSize: '11px',
    },
    retryBtn: {
        marginTop: 6,
        background: 'rgba(255,255,255,0.12)',
        border: `1px solid ${CAMERA_THEME.textMuted}`,
        color: CAMERA_THEME.text,
        fontSize: '11px',
        padding: '2px 10px',
        borderRadius: 4,
        cursor: 'pointer',
    },
    placeholder: {
        width: '100%',
        height: '100%',
        border: `2px dashed ${CAMERA_THEME.border}`,
        borderRadius: 4,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: CAMERA_THEME.textMuted,
        fontSize: '12px',
        fontFamily: CAMERA_THEME.fontFamily,
        boxSizing: 'border-box' as const,
        background: CAMERA_THEME.bg,
    },
};

function CameraCell({ deviceName, mode, snapshotInterval, showOverlay, showSaveButton, holder }: {
    deviceName: string;
    mode: StreamMode;
    snapshotInterval: number;
    showOverlay: boolean;
    showSaveButton: boolean;
    holder: TokenHolder;
}) {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const { status, error, activeMode, retry } = useCameraStream(deviceName, mode, snapshotInterval, videoRef, imgRef, holder);

    return (
        <div style={cellStyles.container}>
            <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                style={{ ...cellStyles.video, display: (status === 'streaming' && (activeMode === 'mse' || activeMode === 'webrtc')) ? 'block' : 'none' }}
            />
            <img
                ref={imgRef}
                alt={deviceName}
                style={{ ...cellStyles.img, display: (status === 'streaming' && activeMode === 'snapshot') ? 'block' : 'none' }}
            />

            {status === 'loading' && (
                <div style={cellStyles.centerOverlay}>
                    <span>Connecting...</span>
                </div>
            )}

            {status === 'error' && (
                <div style={{ ...cellStyles.centerOverlay, flexDirection: 'column' }} role="alert">
                    <div style={cellStyles.errorText}>{error}</div>
                    <button style={cellStyles.retryBtn} onClick={retry} aria-label="Retry">Retry</button>
                </div>
            )}

            {showOverlay && status === 'streaming' && (
                <div style={cellStyles.overlay}>
                    <span>
                        <span style={cellStyles.statusDot(true)} />
                        {deviceName}
                    </span>
                    {showSaveButton && (
                        <button
                            style={cellStyles.saveBtn}
                            onClick={() => saveSnapshot(deviceName, activeMode, imgRef, holder)}
                            title="Save snapshot"
                            aria-label="Save snapshot"
                        >
                            {'\u2B73'}
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}

function CameraGridComponent(props: CameraGridProps) {
    const {
        columns = 2,
        rows = 2,
        cameras = [],
        mode = 'auto',
        snapshotInterval = 5000,
        showOverlays = true,
        showSaveButtons = true,
        gap = 2,
    } = props.props;

    const holder = holderOf(props.store);
    // The token covers exactly the listed cameras, so a new list needs a new token.
    useTokenForProps(props.store, cameras.join('|'));

    const cols = Math.max(1, Math.min(4, columns));
    const rws = Math.max(1, Math.min(4, rows));
    const totalCells = cols * rws;

    const emitProps = props.emit({
        style: {
            width: '100%',
            height: '100%',
            display: 'grid',
            gridTemplateColumns: `repeat(${cols}, 1fr)`,
            gridTemplateRows: `repeat(${rws}, 1fr)`,
            gap: `${gap}px`,
            background: CAMERA_THEME.bgGrid,
        },
    });

    const cells = [];
    for (let i = 0; i < totalCells; i++) {
        const cameraName = cameras[i] || '';
        cells.push(
            <div key={i} style={{ overflow: 'hidden' }}>
                {cameraName ? (
                    <CameraCell
                        deviceName={cameraName}
                        mode={mode}
                        snapshotInterval={snapshotInterval}
                        showOverlay={showOverlays}
                        showSaveButton={showSaveButtons}
                        holder={holder}
                    />
                ) : (
                    <div style={cellStyles.placeholder}>Empty</div>
                )}
            </div>
        );
    }

    return <div {...emitProps}>{cells}</div>;
}

export class CameraGridMeta implements ComponentMeta {
    getComponentType(): string {
        return CAMERA_GRID_TYPE;
    }

    // ComponentMeta interface (Ignition SDK stub) requires ComponentType<any> — cannot narrow further
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getViewComponent(): React.ComponentType<any> {
        return CameraGridComponent;
    }

    getDefaultSize(): SizeObject {
        return { width: 800, height: 600 };
    }

    getPropsReducer(tree: PropertyTree): CameraGridProps['props'] {
        return {
            columns: tree.readNumber('columns', 2),
            rows: tree.readNumber('rows', 2),
            cameras: tree.readArray('cameras', []) as string[],
            mode: tree.readString('mode', 'auto') as StreamMode,
            snapshotInterval: tree.readNumber('snapshotInterval', 5000),
            showOverlays: tree.readBoolean('showOverlays', true),
            showSaveButtons: tree.readBoolean('showSaveButtons', true),
            gap: tree.readNumber('gap', 2),
        };
    }

    createDelegate(componentStore: ComponentStore): ComponentStoreDelegate {
        return new CameraAuthDelegate(componentStore);
    }
}
