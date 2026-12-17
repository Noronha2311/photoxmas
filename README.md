# Christmas Photo Booth 2026

A photo-booth website with ten original Christmas frames and a guest capture flow.

- [Open the website](index.html)
- [Open the booth](booth.html)

Run it with **Run** in FreeMilk; it opens the website home page. Click **Open the booth** to enter the booth. The frame gallery is generated from the same artwork the booth prints; click a frame there to open the booth with it selected.

## Frames and caption

Ten hand-drawn Christmas frame designs are available in Booth Settings: Evergreen & Gold, Candy Cane, Snowfall, Gold Ribbon, Holly & Berries, Nordic Knit, Frosted Pine, Bauble Lights, Starlight, and Winter Plaid. The default frame is Evergreen & Gold. The footer defaults to **Christmas 2026** and prints in the bottom caption band; both the frame and caption can be changed in Settings.

The **Make a frame** studio lets the operator save named custom designs with paper and accent colors, a pattern, a top label, and an optional logo. Designs are saved in this browser only; they do not sync to other devices.

Frames render at 300 DPI on five paper layouts: classic 2×6 strip, quad 4×6, postcard 6×4, wide 6×2, and trio strip.

## Guest flow and sharing

The booth shows an attract screen, mirrored camera preview, countdown and flash, then composes photos into the selected strip. If there is no usable camera, it runs with clearly labelled demo frames so the print and sharing flow can be previewed.

After capture, guests can:

| Option | What it does |
| --- | --- |
| Print | Opens the system print dialog with the strip laid out at true paper size |
| Email it to me | Saves the JPEG and opens a pre-written email to attach it to |
| QR | Uploads the JPEG and creates a photo link that expires after 24 hours |
| Save to Downloads | Downloads a named JPEG |
| Share | Uses the browser's file share sheet where supported |

### Set up QR photo delivery

The website stays static on GitHub Pages. Photo uploads are handled separately by the Cloudflare Worker in `worker/`, with files kept in a private R2 bucket.

1. Create a Cloudflare account and install Node.js if it is not already available.
2. From the `worker/` folder, authenticate Wrangler:

   ```sh
   npx wrangler login
   ```

3. Create the bucket named in `worker/wrangler.toml`:

   ```sh
   npx wrangler r2 bucket create photoxmas-photos
   ```

4. Check `worker/wrangler.toml`: `ALLOWED_ORIGIN` should be the website's origin only (currently `https://noronha2311.github.io`, without `/photoxmas`). Choose a rate-limit namespace ID not used by another Worker in the account.
5. From `worker/`, run `npx wrangler deploy` and copy the HTTPS `workers.dev` address Wrangler prints.
6. Open the booth, then Settings → Photo delivery, paste the Worker URL, and close Settings. The URL is saved in that browser.

Each upload is limited to 12 MB and must be a JPEG. The Worker limits uploads to about 20 per minute per source IP and checks photo expiry at 24 hours; an hourly scheduled cleanup deletes expired R2 objects. Cloudflare's rate limit is approximate, and the upload endpoint is not authenticated, so do not use it for sensitive photos. Anyone with a generated link can view the photo until it expires. Cloudflare account usage or billing limits may apply.

Without a deployed and configured Worker, QR photo delivery is unavailable; guests can still use Share or Save to Downloads.

## Camera support

The booth uses browser `getUserMedia` and `enumerateDevices`, so any camera brand works when the operating system exposes it as a browser video input (including webcams and capture cards). Wireless camera feeds need manufacturer software or a driver that exposes a video device; direct Wi-Fi control is model-specific, not universal. Close any app holding the camera, then select it in Settings → Camera. Camera access requires browser permission.

The booth also accepts photos transferred separately from the camera: **Import photos from a camera** on the attract screen, or drop images anywhere on the page. They are ordered by EXIF capture time when present, then filename, and fed to the same compositor as live photos.

## Files

- `index.html` — marketing website and generated frame gallery
- `site.css`, `site.js` — website styles and gallery rendering
- `booth.html` — attract, session and result screens, settings and QR modal
- `styles.css` — booth design system
- `src/app.js` — capture flow, result actions and settings
- `src/strip.js` — paper layouts and 300-DPI strip compositor
- `src/frames.js` — frame illustrations and custom frame renderer
- `src/camera.js` — browser camera discovery and capture
- `src/qr.js` — dependency-free QR encoder (byte mode, error correction M)
- `worker/src/index.js` — Cloudflare photo upload, viewing, expiry and cleanup routes
- `worker/wrangler.toml` — R2, rate-limit and scheduled-cleanup bindings
