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

## Free Deployment

This repo includes `render.yaml` for a free Render web service. The free deploy is intentionally limited:

- `MAX_UPLOAD_MB=50`
- `MAX_CONCURRENT_JOBS=1`
- `MAX_QUEUED_JOBS=3`
- `OUTPUT_TTL_MINUTES=30`

Render free services use ephemeral storage, so uploaded videos and processed outputs should be treated as temporary files.
