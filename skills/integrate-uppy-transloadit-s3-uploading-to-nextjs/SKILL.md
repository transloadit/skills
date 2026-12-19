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

export function Uploader(): ReactNode {
  const uppyRef = useRef<Uppy | null>(null)
  const [assets, setAssets] = useState<StorageAssetReceipt[]>([])
  const [uploading, setUploading] = useState(false)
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

    uppy.on('transloadit:complete', async (assembly) => {
      if (!assembly.assembly_id) {
        setUploading(false)
        return
      }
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
        setAssets((current) => [...data.assets, ...current])
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save receipt')
      } finally {
        setUploading(false)
      }
    })

    uppy.on('upload-error', (_file, err) => {
      setError(err.message)
      setUploading(false)
    })

    uppy.on('error', (err) => {
      setError(err.message)
      setUploading(false)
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
    setUploading(true)
    try {
      uppy.addFile({ name: file.name, type: file.type, data: file })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to queue file')
      setUploading(false)
    } finally {
      event.target.value = ''
    }
  }

  return (
    <div>
      <input type="file" accept="image/*" disabled={uploading} onChange={handleChange} />
      {error && <p role="alert">{error}</p>}
      {assets.map((asset) => (
        <Viewer
          key={`${asset.asset_id}:${asset.version_id}`}
          kind="image"
          src={getStorageAssetHref(asset, { action: 'original' })}
          alt={asset.path}
        />
      ))}
    </div>
  )
}
```

### `app/page.tsx`

```tsx
import type { ReactNode } from 'react'

import { Uploader } from '@/app/components/Uploader'

export default function Page(): ReactNode {
  return (
    <main>
      <h1>Upload an image</h1>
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
- **Full-stack reference app:** See the Wedding Gallery example at https://github.com/transloadit/convex/tree/main/example.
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
