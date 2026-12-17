const PHOTO_TTL_SECONDS = 24 * 60 * 60;
const MAX_PHOTO_BYTES = 12 * 1024 * 1024;

function jsonResponse(data, status, origin) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Content-Type');
    headers.set('Access-Control-Max-Age', '86400');
    headers.set('Vary', 'Origin');
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin || !env.ALLOWED_ORIGIN) return null;
  try {
    const configured = new URL(env.ALLOWED_ORIGIN);
    return configured.protocol === 'https:' && configured.origin === origin
      ? configured.origin
      : null;
  } catch {
    return null;
  }
}

function uploadError(message, status, origin) {
  return jsonResponse({ error: message }, status, origin);
}

async function readBoundedBody(request) {
  const declaredLength = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PHOTO_BYTES) {
    throw new RangeError('Photo is too large. The maximum upload size is 12 MB.');
  }
  if (!request.body) throw new TypeError('The upload did not contain a photo.');

  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_PHOTO_BYTES) {
      await reader.cancel();
      throw new RangeError('Photo is too large. The maximum upload size is 12 MB.');
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function handleUpload(request, env) {
  const origin = allowedOrigin(request, env);
  if (!origin) return uploadError('Uploads are only accepted from the configured booth website.', 403);
  if (!env.PHOTO_BUCKET || !env.UPLOAD_LIMITER) {
    return uploadError('Photo storage is not configured on this Worker.', 503, origin);
  }

  const contentType = (request.headers.get('Content-Type') || '').split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'image/jpeg') {
    return uploadError('Upload a JPEG photo.', 415, origin);
  }

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const { success } = await env.UPLOAD_LIMITER.limit({ key: ip });
  if (!success) {
    const response = uploadError('Too many photos were uploaded. Wait a minute and try again.', 429, origin);
    response.headers.set('Retry-After', '60');
    return response;
  }

  let bytes;
  try {
    bytes = await readBoundedBody(request);
  } catch (error) {
    const tooLarge = error instanceof RangeError;
    return uploadError(
      error.message || 'The photo upload could not be read.',
      tooLarge ? 413 : 400,
      origin,
    );
  }
  if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return uploadError('The upload is not a valid JPEG photo.', 415, origin);
  }

  const idBytes = crypto.getRandomValues(new Uint8Array(16));
  const id = [...idBytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const expiresAt = Math.floor(Date.now() / 1000) + PHOTO_TTL_SECONDS;
  await env.PHOTO_BUCKET.put(`${id}.jpg`, bytes, {
    httpMetadata: {
      contentType: 'image/jpeg',
      cacheControl: 'private, no-store',
    },
    customMetadata: { expiresAt: String(expiresAt) },
  });

  const photoUrl = new URL(`/p/${id}`, new URL(request.url).origin).href;
  return jsonResponse({ url: photoUrl, expiresAt: new Date(expiresAt * 1000).toISOString() }, 201, origin);
}

async function getPhoto(env, id, includeBody) {
  const key = `${id}.jpg`;
  const object = includeBody
    ? await env.PHOTO_BUCKET.get(key)
    : await env.PHOTO_BUCKET.head(key);
  if (!object) return null;

  const expiresAt = Number(object.customMetadata?.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000)) {
    await env.PHOTO_BUCKET.delete(key);
    return null;
  }
  return object;
}

function safePhotoHeaders(object, type) {
  const headers = new Headers();
  if (object) object.writeHttpMetadata(headers);
  headers.set('Content-Type', type);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  if (object?.size !== undefined) headers.set('Content-Length', String(object.size));
  if (object?.httpEtag) headers.set('ETag', object.httpEtag);
  return headers;
}

function photoPage(id) {
  const imageUrl = `/api/photos/${id}.jpg`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#f7f1e8">
  <title>Your photo is ready</title>
  <style>
    :root { color-scheme: light; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #171020; background: #f7f1e8; }
    * { box-sizing: border-box; }
    body { min-height: 100vh; margin: 0; display: grid; place-items: center; padding: 28px 18px; }
    main { width: min(100%, 460px); text-align: center; }
    .mark { display: inline-grid; place-items: center; width: 34px; height: 34px; border-radius: 11px; background: #e8443f; color: white; font-size: 20px; }
    h1 { margin: 18px 0 8px; font-family: Georgia, serif; font-size: clamp(32px, 8vw, 46px); line-height: 1; letter-spacing: -.04em; }
    p { color: rgba(23, 16, 32, .66); font-size: 14px; line-height: 1.55; }
    img { display: block; max-width: 100%; max-height: 64vh; width: auto; margin: 24px auto; border-radius: 8px; box-shadow: 0 18px 48px rgba(23, 16, 32, .22); }
    a { display: inline-block; padding: 13px 22px; border-radius: 12px; color: white; background: #2b1b3d; font-weight: 650; text-decoration: none; }
    a:focus-visible { outline: 3px solid #e8443f; outline-offset: 3px; }
    .expiry { max-width: 34ch; margin: 18px auto 0; font-size: 12px; }
  </style>
</head>
<body>
  <main>
    <span class="mark" aria-hidden="true">✦</span>
    <h1>Your photo is ready.</h1>
    <p>Save the original JPEG to keep it on your phone.</p>
    <img src="${imageUrl}" alt="Your photo booth strip">
    <a href="${imageUrl}" download="photo-booth.jpg">Save photo</a>
    <p class="expiry">This link works for 24 hours. Anyone with the link can view the photo until it expires.</p>
  </main>
</body>
</html>`;
}

async function servePhotoPage(request, env, id) {
  const object = await getPhoto(env, id, false);
  if (!object) {
    return new Response('This photo link has expired or does not exist.', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const headers = safePhotoHeaders(object, 'text/html; charset=utf-8');
  headers.delete('Content-Length');
  headers.delete('ETag');
  headers.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
  const body = request.method === 'HEAD' ? null : photoPage(id);
  return new Response(body, { headers });
}

async function servePhotoFile(request, env, id) {
  const object = await getPhoto(env, id, request.method !== 'HEAD');
  if (!object) {
    return new Response('This photo link has expired or does not exist.', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
  const headers = safePhotoHeaders(object, 'image/jpeg');
  headers.set('Content-Disposition', 'inline; filename="photo-booth.jpg"');
  return new Response(request.method === 'HEAD' ? null : object.body, { headers });
}

async function cleanExpiredPhotos(bucket) {
  let cursor;
  let removed = 0;
  do {
    const page = await bucket.list({ limit: 1000, ...(cursor ? { cursor } : {}) });
    const now = Math.floor(Date.now() / 1000);
    const expired = page.objects
      .filter((object) => {
        const expiresAt = Number(object.customMetadata?.expiresAt);
        return Number.isFinite(expiresAt) && expiresAt <= now;
      })
      .map((object) => object.key);
    if (expired.length) {
      await bucket.delete(expired);
      removed += expired.length;
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return removed;
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/photos') {
      if (request.method === 'OPTIONS') {
        const origin = allowedOrigin(request, env);
        if (!origin) return uploadError('This website is not allowed to upload photos.', 403);
        const headers = jsonResponse({}, 200, origin).headers;
        return new Response(null, { status: 204, headers });
      }
      if (request.method !== 'POST') {
        return uploadError('Use POST to upload a JPEG photo.', 405, allowedOrigin(request, env));
      }
      return handleUpload(request, env);
    }

    const pageMatch = /^\/p\/([a-f\d]{32})$/i.exec(pathname);
    if (pageMatch) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed.', { status: 405, headers: { Allow: 'GET, HEAD' } });
      }
      return servePhotoPage(request, env, pageMatch[1].toLowerCase());
    }

    const fileMatch = /^\/api\/photos\/([a-f\d]{32})\.jpg$/i.exec(pathname);
    if (fileMatch) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method not allowed.', { status: 405, headers: { Allow: 'GET, HEAD' } });
      }
      return servePhotoFile(request, env, fileMatch[1].toLowerCase());
    }

    return new Response('Not found.', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  },

  async scheduled(_controller, env, context) {
    context.waitUntil(cleanExpiredPhotos(env.PHOTO_BUCKET));
  },
};
