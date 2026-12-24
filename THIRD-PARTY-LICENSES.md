# Third-party software in the Camera Driver module

The module's own code is Apache License 2.0 ([LICENSE](LICENSE)). The `.modl` also carries the
third-party software below. The full licence texts are in [licenses/](licenses/) and are packed
into the module at `licenses/` inside `gateway-<version>.jar`.

## Executables

| Component | Version | Platforms | Licence | Where it comes from |
|---|---|---|---|---|
| go2rtc | 1.11.0 | Linux amd64, Linux arm64, Windows amd64 | MIT ([licenses/go2rtc-MIT.txt](licenses/go2rtc-MIT.txt)) | <https://github.com/AlexxIT/go2rtc/releases/tag/v1.11.0> |
| FFmpeg (static build) | 7.0.2 | Linux amd64, Linux arm64 | GPL version 3 or later ([licenses/GPL-3.0.txt](licenses/GPL-3.0.txt)) | <https://johnvansickle.com/ffmpeg/> (built `--enable-gpl --enable-version3`); the build takes the identical binaries from the imageio-ffmpeg 0.6.0 Linux wheels on PyPI (<https://pypi.org/project/imageio-ffmpeg/0.6.0/>) |
| FFmpeg ("essentials" build) | 9.1 | Windows amd64 | GPL version 3 or later ([licenses/GPL-3.0.txt](licenses/GPL-3.0.txt)) | <https://www.gyan.dev/ffmpeg/builds/>, file from <https://github.com/GyanD/codexffmpeg/releases/tag/9.1> |

Each file is pinned by SHA-256 in `gateway/build.gradle.kts`; the build fails if a download fails
or does not match. The module runs these as separate programs (go2rtc starts ffmpeg); it does not
link to them.

### FFmpeg: GPL source offer

The FFmpeg executables are distributed under the GNU General Public License version 3. You may
copy, modify and redistribute them under that licence. They come with no warranty.

The complete corresponding source code for each FFmpeg build above (FFmpeg itself and the
libraries statically linked into it, at the versions used for that build) is available:

- FFmpeg source releases: <https://ffmpeg.org/releases/> (`ffmpeg-7.0.2.tar.xz`, `ffmpeg-9.1.tar.xz`);
- the Linux builds' configuration and library list: run `ffmpeg -version` and `ffmpeg -buildconf`
  on the extracted binary, and see <https://johnvansickle.com/ffmpeg/>;
- the Windows build's configuration and library list: <https://www.gyan.dev/ffmpeg/builds/>.

**Written offer.** For at least three years after the last release of this module that includes a
given FFmpeg build, anyone may ask for the complete corresponding source code of that build, on a
physical medium or by download, for no more than the cost of providing it. Ask through the Issues
tab of this module's GitHub repository, naming the module version and platform.

## Java libraries bundled in the .modl

| Library | Version | Licence |
|---|---|---|
| Apache HttpComponents Client (httpclient5) | 5.6.5 | Apache License 2.0 |
| Apache HttpComponents Core (httpcore5, httpcore5-h2) | 5.5 | Apache License 2.0 |

## Browser code bundled in the web UI

| Package | Version | Licence |
|---|---|---|
| React, React DOM | 18.3.1 | MIT |
| lucide-react | 1.89.0 | ISC |
