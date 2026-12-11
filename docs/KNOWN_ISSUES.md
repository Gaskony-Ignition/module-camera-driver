# Known issues

No open issues recorded.

## Resolved

### Disabling a camera did not always remove its go2rtc stream (fixed in 3.3.4)

`CameraDevice.onShutdown()` removed the go2rtc stream only when that instance's
`go2RtcStreamRegistered` flag was true. `addStream()` can register the stream in go2rtc and still
return false (for example a timeout reading the reply), and a recreated `CameraDevice` starts with
the flag false, so the stream, with the camera credentials in its producer URL, kept pulling from a
disabled camera. Shutdown now asks go2rtc to remove the stream by name whenever a manager exists
(an unknown name is only logged at debug). A startup reconcile that deletes go2rtc streams with no
enabled device was not added.
