import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ONBOARDING_DEFAULTS,
  ONBOARDING_GUIDES,
  type OnboardingUseCaseId,
  renderOnboardingNextjsMarkdown,
} from '@transloadit/node/onboarding';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const GETTING_STARTED_FINDER_URL = 'https://transloadit.com/docs/getting-started/my-first-app/';

const USE_CASE_LABELS: Record<OnboardingUseCaseId, string> = {
  image: 'Image resize & optimize (640px WebP)',
  video: 'Video encoding (720p web MP4)',
  document: 'PDF page previews (PNG thumbnails)',
  audio: 'Audio encoding (MP3 + waveform PNG)',
  'ai-bgremove': 'AI background removal (transparent PNG)',
};

interface SyncTarget {
  relativePath: string;
  blockId: string;
  render: () => string;
}

function renderWorkflowRoutingTable(): string {
  const byUseCase = new Map<OnboardingUseCaseId, string[]>();
  for (const guide of ONBOARDING_GUIDES) {
    const ids = byUseCase.get(guide.useCase) ?? [];
    ids.push(`\`${guide.id}\``);
    byUseCase.set(guide.useCase, ids);
  }

  const rows: string[] = [
    '| Workflow | Outcome | Compiled Guide IDs (`@transloadit/node/onboarding`) |',
    '| --- | --- | --- |',
  ];
  for (const [useCase, ids] of byUseCase) {
    rows.push(`| \`${useCase}\` | ${USE_CASE_LABELS[useCase]} | ${ids.join(', ')} |`);
  }
  return rows.join('\n');
}

function renderRouterOnboardingBlock(): string {
  const nextjsSkill = ONBOARDING_DEFAULTS.recommendedSkills.find((skill) =>
    skill.includes('integrate-uppy-transloadit'),
  );
  if (!nextjsSkill) {
    throw new Error('Expected Next.js upload skill in ONBOARDING_DEFAULTS.recommendedSkills');
  }

  const [onboardHeadlessCmd, storageStoreCmd, storeRobotDocsCmd] =
    ONBOARDING_DEFAULTS.recommendedCommands;

  return [
    '## Onboarding & Zero-Config Storage (Default)',
    '',
    `Start with \`npx -y transloadit onboard init\` (or \`npx -y ${onboardHeadlessCmd}\` in non-interactive/agent environments) to authenticate and verify Transloadit Storage.`,
    '',
    `- **Default storage:** Use zero-config \`${ONBOARDING_DEFAULTS.storageRobot}\` for both CLI/server scripts and Next.js integrations—no AWS account, S3 bucket, or IAM setup is required.`,
    `- **Next.js App Router uploads & delivery:** Route to \`${nextjsSkill}\` for browser-direct Uppy uploads, \`${ONBOARDING_DEFAULTS.storageRobot}\`, server-verified receipts (\`getStoredAssemblyResults\`), and authorized private delivery via \`@transloadit/viewer/next\` (\`createNextStorageRoute\` at \`${ONBOARDING_DEFAULTS.mediaRoute}\`). Use \`/s3/store\` only when explicitly targeting a customer-owned S3 bucket.`,
    `- **Interactive Getting Started finder (all languages & storage backends):** ${GETTING_STARTED_FINDER_URL} (JavaScript/TypeScript, Next.js, Convex, Python/FastAPI, Go, PHP, Ruby, and cURL).`,
    `- **Useful Storage & Docs commands:** \`npx -y ${storageStoreCmd}\`, \`npx -y ${storeRobotDocsCmd}\`.`,
    `- **Full-stack reference app:** ${ONBOARDING_DEFAULTS.fullStackExampleUrl}`,
    '',
    '### Compiled Onboarding Workflows',
    '',
    renderWorkflowRoutingTable(),
    '',
    `Fetch any compiled recipe programmatically via \`getOnboardingGuide({ framework, useCase, uploader })\` from \`@transloadit/node/onboarding\`, or pick Language × Framework × Use Case × Storage in the [Getting Started finder](${GETTING_STARTED_FINDER_URL}).`,
  ].join('\n');
}

function renderNextjsOnboardingBlock(): string {
  const additionalNextjsGuides = ONBOARDING_GUIDES.filter(
    (guide) => guide.framework === 'nextjs' && guide.id !== 'nextjs-image-native',
  );
  if (additionalNextjsGuides.length === 0) {
    throw new Error('Expected additional Next.js guides in ONBOARDING_GUIDES');
  }

  const rows = additionalNextjsGuides.map((guide) => {
    const uploaderLabel =
      guide.uploader === 'uppy-dashboard' ? 'Uppy Dashboard' : 'Native file input';
    const extraPkgs = guide.dependencies.includes('@uppy/dashboard')
      ? '`@uppy/dashboard`'
      : 'Same packages as above';
    return `| \`${guide.id}\` | ${USE_CASE_LABELS[guide.useCase]} | ${uploaderLabel} | ${extraPkgs} |`;
  });

  return [
    renderOnboardingNextjsMarkdown().trim(),
    '',
    '## 5. Additional workflows & Uppy Dashboard variants',
    '',
    `\`lib/receiptStore.ts\`, \`/api/transloadit/receipts\`, \`/api/transloadit/media\`, and \`Uploader.module.css\` stay identical across all Next.js workflows—only \`/api/transloadit/assembly-options\`, \`Uploader.tsx\`, and \`app/page.tsx\` change. Rather than duplicating full apps here, fetch the compiled files via \`getOnboardingGuide({ framework: 'nextjs', useCase, uploader })\` from \`@transloadit/node/onboarding\` or open the [Getting Started finder](${GETTING_STARTED_FINDER_URL}):`,
    '',
    '| Guide ID | Workflow | Uploader UI | Extra Package |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    '- **Uppy Dashboard CSS imports:** Import `@uppy/core/css/style.min.css` and `@uppy/dashboard/css/style.min.css` (not `/dist/style.min.css`).',
    `- **Other stacks & storage backends:** See ${GETTING_STARTED_FINDER_URL} for Python/FastAPI, Convex, Go, PHP, Ruby, cURL, AWS S3, Cloudflare R2, and Google Cloud Storage.`,
  ].join('\n');
}

const SYNC_TARGETS: readonly SyncTarget[] = [
  {
    relativePath: 'skills/transloadit/SKILL.md',
    blockId: 'router',
    render: renderRouterOnboardingBlock,
  },
  {
    relativePath: 'skills/integrate-uppy-transloadit-s3-uploading-to-nextjs/SKILL.md',
    blockId: 'nextjs',
    render: renderNextjsOnboardingBlock,
  },
];

function syncMarkedBlock(
  source: string,
  blockId: string,
  rendered: string,
  fileLabel: string,
): string {
  const beginMarker = `<!-- BEGIN:transloadit-onboarding:${blockId} -->`;
  const endMarker = `<!-- END:transloadit-onboarding:${blockId} -->`;

  const beginIdx = source.indexOf(beginMarker);
  if (beginIdx === -1) {
    throw new Error(`Missing start marker "${beginMarker}" in ${fileLabel}`);
  }
  if (source.indexOf(beginMarker, beginIdx + beginMarker.length) !== -1) {
    throw new Error(`Duplicate start marker "${beginMarker}" in ${fileLabel}`);
  }

  const endIdx = source.indexOf(endMarker);
  if (endIdx === -1) {
    throw new Error(`Missing end marker "${endMarker}" in ${fileLabel}`);
  }
  if (source.indexOf(endMarker, endIdx + endMarker.length) !== -1) {
    throw new Error(`Duplicate end marker "${endMarker}" in ${fileLabel}`);
  }
  if (endIdx < beginIdx) {
    throw new Error(`End marker appears before start marker for "${blockId}" in ${fileLabel}`);
  }

  const before = source.slice(0, beginIdx + beginMarker.length);
  const after = source.slice(endIdx);
  const body = rendered.trim();
  return `${before}\n${body}\n${after}`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let checkOnly = false;

  for (const arg of args) {
    if (arg === '--check') {
      checkOnly = true;
    } else {
      console.error(`Unknown argument: ${arg}`);
      console.error('Usage: node scripts/sync-onboarding-skills.ts [--check]');
      process.exit(1);
    }
  }

  const drifted: string[] = [];
  const updated: string[] = [];

  for (const target of SYNC_TARGETS) {
    const absPath = path.join(repoRoot, target.relativePath);
    const current = await fs.readFile(absPath, 'utf8');
    const next = syncMarkedBlock(current, target.blockId, target.render(), target.relativePath);

    if (next !== current) {
      if (checkOnly) {
        drifted.push(target.relativePath);
      } else {
        await fs.writeFile(absPath, next, 'utf8');
        updated.push(target.relativePath);
      }
    }
  }

  if (checkOnly) {
    if (drifted.length > 0) {
      console.error(
        [
          'Onboarding skill blocks are out of sync with @transloadit/node/onboarding:',
          ...drifted.map((file) => `  - ${file}`),
          '',
          'Run `yarn sync:onboarding` (or `node scripts/sync-onboarding-skills.ts`) to update them.',
        ].join('\n'),
      );
      process.exit(1);
    }
    console.log(
      `Onboarding skill sync check passed (${SYNC_TARGETS.length} files up to date with @transloadit/node/onboarding).`,
    );
    return;
  }

  if (updated.length > 0) {
    console.log(
      ['Synced onboarding skill blocks:', ...updated.map((file) => `  - ${file}`)].join('\n'),
    );
  } else {
    console.log('All onboarding skill blocks are already up to date.');
  }
}

await main();
