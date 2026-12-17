# Photo delivery Worker

This Cloudflare Worker accepts finished JPEG strips from the GitHub Pages booth, stores them in a private R2 bucket, and returns an unguessable photo page URL. Links stop working after 24 hours; an hourly Cron Trigger removes expired objects.

## Deploy

1. Create a Cloudflare account and install Node.js.
2. From this directory, authenticate Wrangler:

   ```sh
   npx wrangler login
   ```

3. Create the bucket named in `wrangler.toml`:

   ```sh
   npx wrangler r2 bucket create photoxmas-photos
   ```

4. Check `ALLOWED_ORIGIN` in `wrangler.toml`. It must be the exact HTTPS origin of the booth website, with no page path. The current GitHub Pages origin is `https://noronha2311.github.io`. Also choose an integer `namespace_id` for the upload rate limiter that is not used by another Worker in your account.
5. Deploy:

   ```sh
   npx wrangler deploy
   ```

6. Copy the HTTPS `workers.dev` URL shown by Wrangler. In the booth, open Settings → Photo delivery and save that URL. The setting is stored only in that browser.

The upload endpoint accepts JPEGs up to 12 MB. Uploads are limited to approximately 20 per minute per source IP, per Cloudflare location. The endpoint is not authenticated; exact-origin checks and rate limiting reduce casual abuse but are not authorization. Generated photo links are bearer links: anyone who has one can view that photo during its 24-hour lifetime. Keep the bucket private and do not use this for sensitive images.

## Routes

- `POST /api/photos` — accepts an `image/jpeg` body, returns `{ "url", "expiresAt" }`.
- `GET /p/:id` — photo page with an image preview and save link.
- `GET /api/photos/:id.jpg` — the JPEG itself.
- Hourly scheduled cleanup deletes expired R2 objects; expired links are rejected immediately even before cleanup runs.
