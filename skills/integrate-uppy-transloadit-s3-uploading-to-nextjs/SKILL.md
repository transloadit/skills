---
name: integrate-uppy-transloadit-s3-uploading-to-nextjs
description: Add browser-direct Uppy + Transloadit uploads to a Next.js (App Router) app using zero-config /transloadit/store, server-verified receipts, createNextStorageRoute (@transloadit/viewer/next) private delivery, and optional /s3/store export.
---

> **First-run auth note:** `getSessionUserId(request)` in `lib/receiptStore.ts` intentionally fails closed (`return null`, returning HTTP `401`) until you wire your app's auth session (Auth.js, Clerk, Convex, or a local dev session). Wire `getSessionUserId` first before testing uploads.

<!-- BEGIN:transloadit-onboarding:nextjs -->
# Transloadit Next.js App Router Quickstart

Upload files directly from the browser to Transloadit, store outputs in zero-config `/transloadit/store` (no AWS, S3, or IAM setup required), and serve authorized private assets through `/api/transloadit/media`.

## 1. Authenticate and verify Storage

```bash
npx -y transloadit onboard init
```

## 2. Install packages and configure environment variables

```bash
npm install @transloadit/node @transloadit/viewer @uppy/core @uppy/transloadit
```

Set these server-only environment variables (never expose `TRANSLOADIT_SECRET` to the browser):

```env
TRANSLOADIT_KEY=your-auth-key
TRANSLOADIT_SECRET=your-auth-secret
TRANSLOADIT_WORKSPACE=your-workspace-slug
```

## 3. Add the App Router files

### `lib/receiptStore.ts`

```ts
import type { StorageAssetReceipt } from '@transloadit/viewer/react'

const ownerIdPattern = /^[a-zA-Z0-9_-]+$/

// Local single-process demo store only. Persist receipts in a database
// (Postgres, SQLite, Convex, etc.) before deploying to serverless or multi-instance hosting.
const receipts = new Map<string, StorageAssetReceipt>()

function assertOwnerId(ownerId: string): void {
  if (!ownerIdPattern.test(ownerId)) {
    throw new TypeError('ownerId must contain only letters, digits, underscores, or hyphens.')
  }
}

export function userUploadPrefix(ownerId: string): string {
  assertOwnerId(ownerId)
  return `uploads/${ownerId}/`
}

export function getSessionUserId(request: Request): string | null {
  // Replace with your auth session check (Auth.js, Clerk, Convex, etc.).
  void request
  return null
}

export function saveReceipt(ownerId: string, receipt: StorageAssetReceipt): void {
  assertOwnerId(ownerId)
  receipts.set(`${ownerId}:${receipt.asset_id}:${receipt.version_id}`, receipt)
}

export function getReceipt(
  ownerId: string,
  assetId: string,
  versionId: string,
): StorageAssetReceipt | undefined {
  assertOwnerId(ownerId)
  return receipts.get(`${ownerId}:${assetId}:${versionId}`)
}
```

### `app/api/transloadit/assembly-options/route.ts`

```ts
import { Transloadit } from '@transloadit/node'
import { NextResponse } from 'next/server'

import { getSessionUserId, userUploadPrefix } from '@/lib/receiptStore'

export function POST(request: Request): NextResponse {
  const userId = getSessionUserId(request)
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 })
  }

  const authKey = process.env.TRANSLOADIT_KEY
  const authSecret = process.env.TRANSLOADIT_SECRET
  if (!authKey || !authSecret) {
    return NextResponse.json(
      { error: 'Set TRANSLOADIT_KEY and TRANSLOADIT_SECRET.' },
      { status: 500 },
    )
  }

  const client = new Transloadit({ authKey, authSecret })
  const { params, signature } = client.calcSignature({
    steps: {
      resized: {
        robot: '/image/resize',
        use: ':original',
        width: 640,
        format: 'webp',
        result: true,
      },
      stored: {
        robot: '/transloadit/store',
        use: 'resized',
        path: `${userUploadPrefix(userId)}\${file.id}.webp`,
        conflict_strategy: 'rename',
        result: true,
      },
    },
  })

  return NextResponse.json({ params, signature })
}
```

### `app/api/transloadit/receipts/route.ts`

```ts
import { Transloadit } from '@transloadit/node'
import { NextResponse } from 'next/server'

import { getSessionUserId, saveReceipt, userUploadPrefix } from '@/lib/receiptStore'

export async function POST(request: Request): Promise<NextResponse> {
  const userId = getSessionUserId(request)
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 })
  }

  const authKey = process.env.TRANSLOADIT_KEY
  const authSecret = process.env.TRANSLOADIT_SECRET
  const workspace = process.env.TRANSLOADIT_WORKSPACE
  if (!authKey || !authSecret || !workspace) {
    return NextResponse.json(
      { error: 'Set TRANSLOADIT_KEY, TRANSLOADIT_SECRET, and TRANSLOADIT_WORKSPACE.' },
      { status: 500 },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }

  const assemblyId =
    typeof body === 'object' &&
    body !== null &&
    'assemblyId' in body &&
    typeof body.assemblyId === 'string'
      ? body.assemblyId.trim()
      : ''
  if (!assemblyId) {
    return NextResponse.json({ error: 'assemblyId is required.' }, { status: 400 })
  }

  const client = new Transloadit({ authKey, authSecret })
  const results = await client.getStoredAssemblyResults({ assemblyId, workspace })
  const assets = results.map((result) => result.asset)
  const expectedPrefix = userUploadPrefix(userId)
  if (assets.some((asset) => !asset.path.startsWith(expectedPrefix))) {
    return NextResponse.json(
      { error: 'Assembly contains assets outside your user prefix.' },
      { status: 403 },
    )
  }

  for (const asset of assets) {
    saveReceipt(userId, asset)
  }

  return NextResponse.json({ assets })
}
```

### `app/api/transloadit/media/route.ts`

```ts
import { createNextStorageRoute } from '@transloadit/viewer/next'

import { getReceipt, getSessionUserId } from '@/lib/receiptStore'

export const { GET, HEAD } = createNextStorageRoute({
  authorizeAsset({ request, asset_id, version_id }) {
    const userId = getSessionUserId(request)
    if (!userId) return null
    return getReceipt(userId, asset_id, version_id) ?? null
  },
})
```

### `app/components/Uploader.tsx`

```tsx
'use client'

import type { StorageAssetReceipt } from '@transloadit/viewer/react'
import type { ChangeEvent, ReactNode } from 'react'

import { getStorageAssetHref } from '@transloadit/viewer/react'
import { Viewer } from '@transloadit/viewer/react/viewer'
import Uppy from '@uppy/core'
import Transloadit from '@uppy/transloadit'
import { useEffect, useRef, useState } from 'react'

import styles from './Uploader.module.css'

type UploadPhase = 'idle' | 'uploading' | 'verifying' | 'done'

export function Uploader(): ReactNode {
  const uppyRef = useRef<Uppy | null>(null)
  const [assets, setAssets] = useState<StorageAssetReceipt[]>([])
  const [phase, setPhase] = useState<UploadPhase>('idle')
  const [progress, setProgress] = useState(0)
  const [fileName, setFileName] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const uppy = new Uppy({ autoProceed: true }).use(Transloadit, {
      waitForEncoding: true,
      async assemblyOptions() {
        const response = await fetch('/api/transloadit/assembly-options', { method: 'POST' })
        if (!response.ok) {
          throw new Error(`Failed to fetch assembly options (${response.status})`)
        }
        return (await response.json()) as { params: string; signature: string }
      },
    })

    uppy.on('upload', () => {
      setError(null)
      setPhase('uploading')
      setProgress(0)
    })

    uppy.on('progress', (percent) => {
      setProgress(percent)
      if (percent >= 100) {
        setPhase((current) => (current === 'uploading' ? 'verifying' : current))
      }
    })

    uppy.on('transloadit:complete', async (assembly) => {
      if (assembly.ok !== 'ASSEMBLY_COMPLETED' || !assembly.assembly_id) {
        setError(assembly.message ?? 'Assembly did not complete.')
        setPhase('idle')
        return
      }
      setPhase('verifying')
      try {
        const response = await fetch('/api/transloadit/receipts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assemblyId: assembly.assembly_id }),
        })
        if (!response.ok) {
          throw new Error(`Failed to verify receipt (${response.status})`)
        }
        const data = (await response.json()) as { assets: StorageAssetReceipt[] }
        if (data.assets.length === 0) {
          throw new Error('Assembly produced no stored assets.')
        }
        setAssets((current) => [...data.assets, ...current])
        setPhase('done')
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save receipt')
        setPhase('idle')
      }
    })

    uppy.on('upload-error', (_file, err) => {
      setError(err.message)
      setPhase('idle')
    })

    uppy.on('error', (err) => {
      setError(err.message)
      setPhase('idle')
    })

    uppyRef.current = uppy
    return () => {
      uppy.destroy()
      uppyRef.current = null
    }
  }, [])

  function handleChange(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.target.files?.[0]
    const uppy = uppyRef.current
    if (!file || !uppy) return
    setError(null)
    setFileName(file.name)
    setPhase('uploading')
    setProgress(0)
    try {
      uppy.addFile({ name: file.name, type: file.type, data: file })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to queue file')
      setPhase('idle')
    } finally {
      event.target.value = ''
    }
  }

  const busy = phase === 'uploading' || phase === 'verifying'

  return (
    <div className={styles.stack}>
      <label className={`${styles.dropzone} ${busy ? styles.dropzoneDisabled : ''}`}>
        <span className={styles.button}>{busy ? 'Processing…' : 'Choose an image'}</span>
        <span className={styles.hint}>
          {fileName && phase === 'done'
            ? `Last uploaded: ${fileName} — select another image to upload again`
            : 'PNG, JPEG, WebP, or HEIC — resized to 640px WebP'}
        </span>
        <input
          type="file"
          accept="image/*"
          disabled={busy}
          onChange={handleChange}
          className={styles.srOnly}
        />
      </label>

      {phase === 'uploading' && (
        <div role="status" aria-live="polite" className={styles.status}>
          <span>
            Uploading {fileName ?? 'image'}… {progress}%
          </span>
          <div className={styles.progressTrack}>
            <div className={styles.progressFill} style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}

      {phase === 'verifying' && (
        <div role="status" aria-live="polite" className={styles.status}>
          <span>Processing image and verifying stored receipt…</span>
        </div>
      )}

      {phase === 'done' && !error && (
        <div
          role="status"
          aria-live="polite"
          className={`${styles.status} ${styles.statusSuccess}`}
        >
          <span>Saved privately to Transloadit Storage.</span>
        </div>
      )}

      {error && (
        <div role="alert" className={styles.alert}>
          <span>{error}</span>
          <button type="button" className={styles.retryButton} onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {assets.length > 0 && (
        <section className={styles.resultsSection} aria-label="Stored results">
          <h2 className={styles.resultsHeading}>Stored results</h2>
          {assets.map((asset) => {
            const href = getStorageAssetHref(asset, { action: 'original' })
            return (
              <figure key={`${asset.asset_id}:${asset.version_id}`} className={styles.resultCard}>
                <Viewer kind="image" src={href} alt={asset.path} className={styles.mediaImage} />
                <figcaption className={styles.caption}>
                  <span className={styles.captionPath}>{asset.path}</span>
                  <a href={href} target="_blank" rel="noreferrer" className={styles.captionLink}>
                    Open original
                  </a>
                </figcaption>
              </figure>
            )
          })}
        </section>
      )}
    </div>
  )
}
```

### `app/components/Uploader.module.css`

```css
.page {
  max-width: 42rem;
  margin: 0 auto;
  padding: 2.5rem 1.25rem 3.5rem;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #0f172a;
}

.header {
  margin-bottom: 1.5rem;
}

.title {
  margin: 0 0 0.375rem;
  font-size: 1.75rem;
  line-height: 1.2;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.subtitle {
  margin: 0;
  font-size: 0.95rem;
  line-height: 1.5;
  color: #475569;
}

.stack {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
}

.dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  padding: 2rem 1.25rem;
  border: 2px dashed #cbd5e1;
  border-radius: 0.75rem;
  background: #f8fafc;
  text-align: center;
  cursor: pointer;
  transition:
    border-color 150ms ease,
    background-color 150ms ease;
}

.dropzone:hover {
  border-color: #2563eb;
  background: #eff6ff;
}

.dropzoneDisabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 2.75rem;
  padding: 0.625rem 1.25rem;
  border-radius: 0.5rem;
  background: #0f172a;
  color: #ffffff;
  font-size: 0.9rem;
  font-weight: 600;
}

.hint {
  font-size: 0.85rem;
  color: #64748b;
}

.srOnly {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.dashboardFrame {
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
  overflow: hidden;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
}

.status {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.875rem 1rem;
  border-radius: 0.625rem;
  border: 1px solid #bfdbfe;
  background: #eff6ff;
  color: #1e3a8a;
  font-size: 0.9rem;
}

.statusSuccess {
  border-color: #bbf7d0;
  background: #f0fdf4;
  color: #166534;
}

.progressTrack {
  width: 100%;
  height: 0.5rem;
  border-radius: 9999px;
  background: #dbeafe;
  overflow: hidden;
}

.progressFill {
  height: 100%;
  background: #2563eb;
  transition: width 150ms ease;
}

.alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.875rem 1rem;
  border-radius: 0.625rem;
  border: 1px solid #fecaca;
  background: #fef2f2;
  color: #991b1b;
  font-size: 0.9rem;
}

.retryButton {
  flex-shrink: 0;
  min-height: 2.25rem;
  padding: 0.375rem 0.75rem;
  border: 1px solid #fca5a5;
  border-radius: 0.375rem;
  background: #ffffff;
  color: #991b1b;
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
}

.resultsSection {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.resultsHeading {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  color: #0f172a;
}

.resultCard {
  margin: 0;
  padding: 1rem;
  border: 1px solid #e2e8f0;
  border-radius: 0.75rem;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.06);
}

.mediaImage {
  display: block;
  max-width: 100%;
  max-height: 24rem;
  width: auto;
  height: auto;
  margin: 0 auto;
  border-radius: 0.5rem;
  object-fit: contain;
  background: #f8fafc;
}

.mediaVideo {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  max-height: 24rem;
  border-radius: 0.5rem;
  background: #0f172a;
}

.caption {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-top: 0.75rem;
  padding-top: 0.75rem;
  border-top: 1px solid #f1f5f9;
  font-size: 0.85rem;
  color: #475569;
}

.captionPath {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.8rem;
}

.captionLink {
  color: #2563eb;
  font-weight: 600;
  text-decoration: none;
}

.captionLink:hover {
  text-decoration: underline;
}

.thumbGrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
  gap: 1rem;
}

.pageBadge {
  display: inline-block;
  margin-bottom: 0.5rem;
  padding: 0.125rem 0.5rem;
  border-radius: 9999px;
  background: #f1f5f9;
  color: #334155;
  font-size: 0.75rem;
  font-weight: 600;
}

.mediaWaveform {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 0.5rem;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
}

.mediaAudio {
  display: block;
  width: 100%;
  margin-top: 0.75rem;
}

.checkerboard {
  padding: 1rem;
  border-radius: 0.5rem;
  background-color: #f8fafc;
  background-image:
    linear-gradient(45deg, #e2e8f0 25%, transparent 25%),
    linear-gradient(-45deg, #e2e8f0 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, #e2e8f0 75%),
    linear-gradient(-45deg, transparent 75%, #e2e8f0 75%);
  background-size: 16px 16px;
  background-position:
    0 0,
    0 8px,
    8px -8px,
    -8px 0;
}

.checkerboard .mediaImage {
  background: transparent;
}
```

### `app/page.tsx`

```tsx
import type { ReactNode } from 'react'

import { Uploader } from '@/app/components/Uploader'
import styles from '@/app/components/Uploader.module.css'

export default function Page(): ReactNode {
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>Upload an image</h1>
        <p className={styles.subtitle}>
          Files upload directly to Transloadit, resize to 640px WebP, and serve privately from
          Transloadit Storage.
        </p>
      </header>
      <Uploader />
    </main>
  )
}
```

## 4. Key guardrails

- **Zero-config Storage:** `/transloadit/store` stores outputs in Transloadit Storage out of the box—no AWS, S3 bucket, or IAM policy setup is needed.
- **Owner-bound authorization:** Authenticate the current user in `getSessionUserId` before signing upload options, registering verified receipts under `uploads/<userId>/`, or authorizing media reads.
- **Serverless persistence:** The in-memory `Map` in `lib/receiptStore.ts` is for single-process local development only. Persist receipts in a database (Postgres, SQLite, Convex, etc.) before deploying to serverless or multi-instance hosting.
- **Browser-direct uploads:** Sign Assembly instructions on the server and upload directly from Uppy to Transloadit. Never proxy or buffer uploaded bytes through a Next.js API route.
- **Secretless builds:** Read `TRANSLOADIT_KEY`, `TRANSLOADIT_SECRET`, and `TRANSLOADIT_WORKSPACE` lazily inside request handlers (and use `createNextStorageRoute`) so `next build` succeeds without secrets.
- **Server-verified receipts:** Always call `client.getStoredAssemblyResults` on the server after completion instead of trusting client-submitted asset metadata.
- **Polished UI & UX states:** Keep all five states visible (idle, uploading with progress, processing/verifying, framed result preview, and readable error with retry) and adapt `Uploader.module.css` to match your app's design system (e.g. Tailwind).
- **Full-stack reference app:** See the Wedding Gallery example at https://github.com/transloadit/convex/tree/main/example.

## 5. Additional workflows & Uppy Dashboard variants

`lib/receiptStore.ts`, `/api/transloadit/receipts`, `/api/transloadit/media`, and `Uploader.module.css` stay identical across all Next.js workflows—only `/api/transloadit/assembly-options`, `Uploader.tsx`, and `app/page.tsx` change. Rather than duplicating full apps here, fetch the compiled files via `getOnboardingGuide({ framework: 'nextjs', useCase, uploader })` from `@transloadit/node/onboarding` or open the [Getting Started finder](https://transloadit.com/docs/getting-started/my-first-app/):

| Guide ID | Workflow | Uploader UI | Extra Package |
| --- | --- | --- | --- |
| `nextjs-image-uppy-dashboard` | Image resize & optimize (640px WebP) | Uppy Dashboard | `@uppy/dashboard` |
| `nextjs-video-native` | Video encoding (720p web MP4) | Native file input | Same packages as above |
| `nextjs-video-uppy-dashboard` | Video encoding (720p web MP4) | Uppy Dashboard | `@uppy/dashboard` |
| `nextjs-document-uppy-dashboard` | PDF page previews (PNG thumbnails) | Uppy Dashboard | `@uppy/dashboard` |
| `nextjs-audio-uppy-dashboard` | Audio encoding (MP3 + waveform PNG) | Uppy Dashboard | `@uppy/dashboard` |
| `nextjs-ai-bgremove-uppy-dashboard` | AI background removal (transparent PNG) | Uppy Dashboard | `@uppy/dashboard` |

- **Uppy Dashboard CSS imports:** Import `@uppy/core/css/style.min.css` and `@uppy/dashboard/css/style.min.css` (not `/dist/style.min.css`).
- **Other stacks & storage backends:** See https://transloadit.com/docs/getting-started/my-first-app/ for Python/FastAPI, Convex, Go, PHP, Ruby, cURL, AWS S3, Cloudflare R2, and Google Cloud Storage.
<!-- END:transloadit-onboarding:nextjs -->

# Optional: /s3/store Export

Use `/transloadit/store` above by default (no AWS account, S3 bucket, or IAM setup required). Only add `/s3/store` when you explicitly need to export outputs into your own AWS S3 bucket.

Recommended approach: create Template Credentials in Transloadit (so you don’t ship AWS keys anywhere) and reference them in `/s3/store`.

### Option A: Add `/s3/store` directly in `app/api/transloadit/assembly-options/route.ts`

Append an `exported` step inside `steps` in `client.calcSignature(...)`—either **alongside** `stored` (`/transloadit/store`) so `/api/transloadit/receipts` and `/api/transloadit/media` keep working, or **replacing** `stored` if you serve files exclusively from S3:

```ts
const { params, signature } = client.calcSignature({
  steps: {
    resized: {
      robot: '/image/resize',
      use: ':original',
      width: 640,
      format: 'webp',
      result: true,
    },
    stored: {
      robot: '/transloadit/store',
      use: 'resized',
      path: `${userUploadPrefix(userId)}\${file.id}.webp`,
      conflict_strategy: 'rename',
      result: true,
    },
    exported: {
      robot: '/s3/store',
      use: 'resized',
      credentials: 'YOUR_TRANSLOADIT_TEMPLATE_CREDENTIALS_NAME',
      path: `${userUploadPrefix(userId)}\${unique_prefix}/\${file.url_name}`,
      acl: 'private',
    },
  },
})
```

If you intentionally want public S3 objects, change `acl` to `'public-read'` (and consider bucket policy, access logs, and data retention).

### Option B: Use a saved Template (`TRANSLOADIT_TEMPLATE_ID`)

If you prefer managing steps in a saved Template, create one from your `steps.json`:

```bash
npx -y @transloadit/node templates create uppy-nextjs-resize-to-s3 ./steps.json -j
```

Then set `TRANSLOADIT_TEMPLATE_ID` in your server environment and sign `template_id` alongside server-chosen storage destination `steps` (never interpolate storage paths from Assembly `fields`, because unsigned multipart fields can override `params.fields`):

```ts
const templateId = process.env.TRANSLOADIT_TEMPLATE_ID
const { params, signature } = templateId
  ? client.calcSignature({
      template_id: templateId,
      steps: {
        exported: {
          robot: '/s3/store',
          use: 'resized',
          credentials: 'YOUR_TRANSLOADIT_TEMPLATE_CREDENTIALS_NAME',
          path: `${userUploadPrefix(userId)}\${unique_prefix}/\${file.url_name}`,
          acl: 'private',
        },
      },
    })
  : client.calcSignature({
      steps: {
        /* inline steps above */
      },
    })
```

# References (Internal)

- Working Uppy Dashboard reference implementation (E2E scenario): `https://github.com/transloadit/skills/tree/main/scenarios/integrate-uppy-transloadit-s3-uploading-to-nextjs`
- Proven steps JSON: `https://github.com/transloadit/skills/blob/main/scenarios/integrate-uppy-transloadit-s3-uploading-to-nextjs/transloadit/steps/resize-only.json`, `https://github.com/transloadit/skills/blob/main/scenarios/integrate-uppy-transloadit-s3-uploading-to-nextjs/transloadit/steps/resize-to-s3.json`

Tested with (see the scenario lockfile for the exact versions):
- Next.js 16.1.6 (App Router)
- React 19.2.3
- @transloadit/utils 4.3.0 (Assembly signing)
- @uppy/core 5.2.0, @uppy/dashboard 5.1.1, @uppy/transloadit 5.5.0
