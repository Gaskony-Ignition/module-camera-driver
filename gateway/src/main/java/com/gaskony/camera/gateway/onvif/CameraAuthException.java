package com.gaskony.camera.gateway.onvif;

import java.io.IOException;

/** The camera refused the configured user name or password. */
public class CameraAuthException extends IOException {
    private static final long serialVersionUID = 1L;

    public CameraAuthException(String message) {
        super(message);
    }
}
