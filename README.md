# Video Keyer

Local web app for removing plain-color video backgrounds, such as green-screen or blue-screen footage.

## Run

```bash
npm install
npm start
```

Open `http://127.0.0.1:5174`.

## Outputs

- Transparent WebM: preserves alpha using VP9.
- MP4 on solid color: replaces the keyed background with a selected color.

MP4/H.264 does not reliably support transparency, so transparent output uses WebM.

## Netlify Browser Deployment

The Netlify deployment is browser-only. Videos are processed on the visitor's computer with FFmpeg WebAssembly, so no video is uploaded to your server.

The browser version outputs fast MP4 with the keyed background replaced by a selected solid color. Transparent WebM remains better suited to the server-backed Render/local version because browser-side alpha encoding is much less reliable.

1. Connect this repo to Netlify.
2. Use `public` as the publish directory.
3. Leave the build command empty.
4. Deploy.

`netlify.toml` already sets the publish directory and browser isolation headers.

## Render Deployment

This repo includes `render.yaml` for a free Render web service. The free deploy is intentionally limited:

- `MAX_UPLOAD_MB=50`
- `MAX_CONCURRENT_JOBS=1`
- `MAX_QUEUED_JOBS=3`
- `OUTPUT_TTL_MINUTES=30`

Render free services use ephemeral storage, so uploaded videos and processed outputs should be treated as temporary files.
