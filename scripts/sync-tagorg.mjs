// TagOrganizer-Public 정본에서 JS 분류 코어(core.js)와 태그 팩(tagpack.json.gz)을 단방향 동기화한다.
// 사용법:
//   npm.cmd run sync:tagorg
//   node scripts/sync-tagorg.mjs --source <TagOrganizer-Public 경로>
//   TAGORG_SOURCE=<경로> node scripts/sync-tagorg.mjs
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function parseCliArgs(argv) {
  let source = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source' && argv[i + 1]) {
      source = argv[i + 1];
      i++;
    }
  }
  return { source };
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex').toLowerCase();
}

function resolveTagOrgSource(cliSource) {
  const candidates = [
    cliSource,
    process.env.TAGORG_SOURCE || '',
    resolve(ROOT, '../TagOrganizer-Public'),
    resolve(ROOT, '../../TagOrganizer-Public'),
  ].filter(Boolean);

  for (const dir of candidates) {
    const abs = resolve(dir);
    if (existsSync(resolve(abs, 'extension/engine/core.js'))) {
      return abs;
    }
  }
  throw new Error(
    'TagOrganizer-Public 폴더를 찾지 못했습니다. --source <경로> 또는 TAGORG_SOURCE 환경변수를 지정해 주세요.',
  );
}

function findPackFile(sourceRoot) {
  const candidates = [
    resolve(sourceRoot, 'extension/data/tagpack.json.gz'),
    resolve(sourceRoot, 'build/tagpack.json.gz'),
  ];
  for (const file of candidates) {
    if (existsSync(file)) return file;
  }
  throw new Error(
    'tagpack.json.gz를 찾지 못했습니다. TagOrganizer-Public에서 먼저 `python tagorg.py build` 또는 `python tagorg.py extension`을 실행해 주세요.',
  );
}

async function main() {
  const { source: cliSource } = parseCliArgs(process.argv.slice(2));
  const sourceRoot = resolveTagOrgSource(cliSource);
  const coreSrc = resolve(sourceRoot, 'extension/engine/core.js');
  const packSrc = findPackFile(sourceRoot);

  // 1) core.js 읽기 및 LF 줄바꿈 통일
  const coreRaw = readFileSync(coreSrc, 'utf8').replace(/\r\n/g, '\n');
  const coreBuf = Buffer.from(coreRaw, 'utf8');

  // 2) tagpack.json.gz 읽기 및 배열 구조 + 실제 core.js TagPack 생성자로 스키마·columns 완전 검증
  const packGz = readFileSync(packSrc);
  const packJson = JSON.parse(gunzipSync(packGz).toString('utf8'));
  if (!Array.isArray(packJson.tags) || packJson.tags.length === 0) {
    throw new Error('tagpack.json.gz의 tags 필드가 유효한 비어 있지 않은 배열이 아닙니다.');
  }
  const { TagPack } = await import(pathToFileURL(coreSrc).href);
  const verifiedPack = new TagPack(packJson);
  if (!verifiedPack || verifiedPack.size === 0) {
    throw new Error('tagpack.json.gz에 유효한 tags 데이터가 비어 있습니다.');
  }

  // 3) 대상 경로에 복사
  const vendorDir = resolve(ROOT, 'src/vendor');
  const dataDir = resolve(ROOT, 'public/data');
  mkdirSync(vendorDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  const coreDst = resolve(vendorDir, 'tagorg-core.js');
  const packDst = resolve(dataDir, 'tagpack.json.gz');
  const infoDst = resolve(dataDir, 'pack_info.json');

  writeFileSync(coreDst, coreBuf);
  writeFileSync(packDst, packGz);

  // 공개 저장소에 커밋되는 메타이므로 로컬 절대 경로는 절대 기록하지 않는다.
  const info = {
    format: 'bte-tagorg-sync',
    schema: 1,
    sourceRepo: 'qoalsrb88/TagOrganizer-Public',
    packVersion: String(packJson.version ?? ''),
    tagCount: packJson.tags.length,
    aliasCount: Object.keys(packJson.aliases ?? {}).length,
    packBytes: packGz.length,
    coreSha256: sha256Hex(coreBuf),
    packSha256: sha256Hex(packGz),
    syncedAt: new Date().toISOString(),
  };
  writeFileSync(infoDst, `${JSON.stringify(info, null, 2)}\n`, 'utf8');

  console.log('✅ TagOrganizer-Public 동기화 완료:');
  console.log(`   - core.js: src/vendor/tagorg-core.js (${(coreBuf.length / 1024).toFixed(1)} KB)`);
  console.log(
    `   - tagpack: public/data/tagpack.json.gz (${(packGz.length / 1048576).toFixed(2)} MB, ${info.tagCount.toLocaleString()} tags, v${info.packVersion})`,
  );
  console.log(`   - info:    public/data/pack_info.json`);
}

await main();
