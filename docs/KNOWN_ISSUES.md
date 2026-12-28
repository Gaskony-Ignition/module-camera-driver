# Known issues

## Open

### Connection Browser: a tab can stop saving Live View changes until it is reloaded (4.0.0)

The browser records whose Live View data it holds (a SHA-256 of the user). A Connection Browser tab
writes Live View's groups, chosen group and event log only while that record names the tab's own
user. If another tab records a different user, this tab asks the gateway again: at once, then three
times at 1 s, then at its usual 5 s interval. Since all tabs share one session cookie, this normally
ends when the tab finds the other user too, or another tab records this user again.

The record can stay stale, though. For example, a tab that recorded another user was closed, and
then the first user's session returned. The first user's tab then keeps working, but its Live View
changes (groups, the chosen group, new events) last only while that page is open. They are not
saved for the next load.

**Workaround:** reload the page. A fresh load treats the stale record as a change of user: it
clears the Live View data held for the other user, records the current one, and saving works again.

## Resolved

### Disabling a camera did not always remove its go2rtc stream (fixed in 3.3.4)

`CameraDevice.onShutdown()` removed the go2rtc stream only when that instance's
`go2RtcStreamRegistered` flag was true. `addStream()` can register the stream in go2rtc and still
return false (for example a timeout reading the reply), and a recreated `CameraDevice` starts with
the flag false, so the stream, with the camera credentials in its producer URL, kept pulling from a
disabled camera. Shutdown now asks go2rtc to remove the stream by name whenever a manager exists
(an unknown name is only logged at debug). A startup reconcile that deletes go2rtc streams with no
enabled device was not added.
