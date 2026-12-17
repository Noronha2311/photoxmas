# Christmas Photo Booth 2026

A photo-booth website with ten original Christmas frames and a guest capture flow.

- [Open the website](index.html)
- [Open the booth](booth.html)

Run it with **Run** in FreeMilk; it opens the website home page. Click **Open the booth** to enter the booth. The frame gallery is generated from the same artwork the booth prints; click a frame there to open the booth with it selected.

## Frames and caption

Ten hand-drawn Christmas frame designs are available in Booth Settings: Evergreen & Gold, Candy Cane, Snowfall, Gold Ribbon, Holly & Berries, Nordic Knit, Frosted Pine, Bauble Lights, Starlight, and Winter Plaid. The default frame is Evergreen & Gold. The footer defaults to **Christmas 2026** and prints in the bottom caption band; both the frame and caption can be changed in Settings.

Frames render at 300 DPI on five paper layouts: classic 2×6 strip, quad 4×6, postcard 6×4, wide 6×2, and trio strip.

## Guest flow and sharing

The booth shows an attract screen, mirrored camera preview, countdown and flash, then composes photos into the selected strip. If there is no usable camera, it runs with clearly labelled demo frames so the print and sharing flow can be previewed.

After capture, guests can:

| Option | What it does |
| --- | --- |
| Print | Opens the system print dialog with the strip laid out at true paper size |
| Email it to me | Saves the JPEG and opens a pre-written email to attach it to |
| QR | Encodes the current booth address |
| Save to Downloads | Downloads a named JPEG |
| Share | Uses the browser's file share sheet where supported |

A QR code only carries a URL. This static site does not host photo uploads, so a phone can only reach the booth when it is served from an address visible on the venue Wi-Fi. The FreeMilk preview's `localhost` address is not usable on a guest's phone. For local testing on a venue network, serve the files with `python3 -m http.server 8080`, open the booth using the Mac's Wi-Fi IP address, and keep that address visible to the phone.

## Camera support

The booth uses browser `getUserMedia` and `enumerateDevices`. A Canon EOS or PowerShot works only when macOS exposes it to the browser as a video capture device (for example, through a compatible virtual-camera driver). This static website does not speak Canon PTP or CCAPI directly. If EOS Utility owns a USB connection, the browser cannot capture from that body; close EOS Utility and check Settings → Camera. Camera access requires browser permission.

## Canon over Wi-Fi: the bridge

A browser cannot speak PTP/IP, but a Canon camera can. Over Wi-Fi the camera answers
the same Canon vendor operations the phone app uses: `EOS_GetViewFinderData` for
live view and `EOS_RemoteReleaseOn`/`Off` for the shutter. `bridge/canon_bridge.py`
talks that protocol and hands the browser what it cannot get itself:

```
python3 bridge/canon_bridge.py <camera-ip> 8000
```

On the camera: Wi-Fi › Connect to a computer (or Connect to smartphone), note the IP
it shows, and confirm pairing. Then open the booth — it prefers the bridge
automatically and reports the model, with live view and shutter available.

| Endpoint | What it returns |
| --- | --- |
| `GET /status` | JSON: connected, model, live view and shutter support |
| `GET /live.jpg` | one live-view frame as JPEG |
| `GET /capture.jpg` | fires the shutter, waits for the picture, returns it |

The protocol layer follows the published PTP/IP packet layout (CIPA DC-X005) and
libgphoto2's `ptp_unpack_DI` field order, verified against those byte dumps.
Tested against a simulated camera speaking the same protocol; not yet tested
against a physical SX60 HS.

If you would rather not use the bridge, the booth still accepts photos from the
camera card: **Import photos from a camera** on the attract screen, or drop the
JPEGs anywhere on the page. They are ordered by EXIF capture time and composed
through the same 300 DPI renderer.

## Files

- `index.html` — marketing website and generated frame gallery
- `site.css`, `site.js` — website styles and gallery rendering
- `booth.html` — attract, session and result screens, settings and QR modal
- `styles.css` — booth design system
- `src/app.js` — capture flow, result actions and settings
- `src/strip.js` — paper layouts and 300-DPI strip compositor
- `src/frames.js` — ten Christmas frame illustrations
- `src/camera.js` — browser camera discovery and capture
- `src/qr.js` — dependency-free QR encoder (byte mode, error correction M)
- `bridge/canon_bridge.py` — optional Canon PTP/IP bridge (Wi-Fi live view and shutter)
