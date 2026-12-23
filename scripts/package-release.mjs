// 지인 배포용 포터블 릴리스 ZIP + latest.json + .sha256 패키징 스크립트
// - manifest.json / package.json / dist/manifest.json 버전 일치 및 필수 진입점 검증
// - 대용량 모델(*.onnx, *.csv)은 어떤 하위 경로에 있든 릴리스 ZIP에서 제외하고 models/README.md만 포함
// - 최상위 래퍼 폴더(booru-tag-extractor/) + POSIX '/' 구분자로 ZIP 생성 (Windows·macOS·Linux 호환)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DIST = resolve(ROOT, 'dist');
const UPDATER_DIR = resolve(ROOT, 'updater');
const RELEASE_DIR = resolve(ROOT, 'release');
const STAGE_ROOT = resolve(RELEASE_DIR, '_stage');
const WRAPPER_NAME = 'booru-tag-extractor';
const STAGE_DIR = resolve(STAGE_ROOT, WRAPPER_NAME);
const GITHUB_REPO = 'qoalsrb88/booru-tag-extractor';
const EXCLUDED_MODEL_EXTS = new Set(['.onnx', '.csv']);

function parseCliArgs(argv) {
  let notes = '';
  let skipBuild = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--notes' && argv[i + 1]) {
      notes = argv[i + 1];
      i++;
    } else if (argv[i] === '--skip-build') {
      skipBuild = true;
    }
  }
  return { notes, skipBuild };
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex').toLowerCase();
}

function copyFilteredRecursive(srcDir, dstDir) {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    const srcPath = join(srcDir, entry);
    const dstPath = join(dstDir, entry);
    const st = statSync(srcPath);
    if (st.isDirectory()) {
      copyFilteredRecursive(srcPath, dstPath);
    } else {
      const ext = extname(entry).toLowerCase();
      if (EXCLUDED_MODEL_EXTS.has(ext)) continue;
      copyFileSync(srcPath, dstPath);
    }
  }
}

function assertNoModelFiles(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      assertNoModelFiles(full);
    } else if (EXCLUDED_MODEL_EXTS.has(extname(entry).toLowerCase())) {
      throw new Error(`릴리스 스테이징에 제외 대상 모델 파일이 포함됨: ${full}`);
    }
  }
}

function assertManifestEntrypoints(baseDir, manifestObj) {
  if (!manifestObj.background?.service_worker) {
    throw new Error('manifest.json에 background.service_worker 선언이 누락되었습니다.');
  }
  if (!manifestObj.side_panel?.default_path) {
    throw new Error('manifest.json에 side_panel.default_path 선언이 누락되었습니다.');
  }
  const csJs = (manifestObj.content_scripts ?? []).flatMap((cs) => cs.js ?? []);
  if (csJs.length === 0) {
    throw new Error('manifest.json에 content_scripts JS 진입점 선언이 누락되었습니다.');
  }
  const paths = [
    manifestObj.background.service_worker,
    manifestObj.side_panel.default_path,
    'remix/remix.html',
    'remix/remix.js',
    'offscreen/offscreen.html',
    'offscreen/offscreen.js',
    ...csJs,
  ];
  for (const iconPath of Object.values(manifestObj.icons ?? {})) {
    if (typeof iconPath === 'string') paths.push(iconPath);
  }
  for (const rel of paths) {
    const full = resolve(baseDir, rel);
    if (!existsSync(full)) {
      throw new Error(`릴리스 패키지 필수 진입점 누락: ${rel}`);
    }
  }
}

const { notes, skipBuild } = parseCliArgs(process.argv.slice(2));

const manifest = JSON.parse(readFileSync(resolve(ROOT, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));

if (!manifest.version || manifest.version !== pkg.version) {
  throw new Error(
    `버전 불일치: manifest.json(${manifest.version}) !== package.json(${pkg.version})`,
  );
}

const version = manifest.version;
const tag = `v${version}`;
const zipName = `booru-tag-extractor-${tag}.zip`;
const latestZipName = 'booru-tag-extractor-latest.zip';
const zipPath = resolve(RELEASE_DIR, zipName);
const latestZipPath = resolve(RELEASE_DIR, latestZipName);
const shaPath = resolve(RELEASE_DIR, `${zipName}.sha256`);
const latestJsonPath = resolve(RELEASE_DIR, 'latest.json');

if (!skipBuild) {
  execFileSync(process.execPath, [resolve(ROOT, 'scripts/build.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
}

const distManifestPath = resolve(DIST, 'manifest.json');
if (!existsSync(distManifestPath)) {
  throw new Error('dist/manifest.json이 없습니다. 먼저 빌드를 실행해 주세요.');
}
const distManifest = JSON.parse(readFileSync(distManifestPath, 'utf8'));
if (distManifest.version !== version) {
  throw new Error(
    `dist/manifest.json(${distManifest.version})와 소스 manifest.json(${version}) 버전이 다릅니다. --skip-build 없이 다시 빌드해 주세요.`,
  );
}

// 1. 스테이징 폴더 준비 (최상위 booru-tag-extractor/ 래퍼 폴더)
mkdirSync(RELEASE_DIR, { recursive: true });
rmSync(STAGE_ROOT, { recursive: true, force: true });
mkdirSync(STAGE_DIR, { recursive: true });

for (const entry of readdirSync(DIST)) {
  if (entry.toLowerCase() === 'models') continue;
  const srcPath = resolve(DIST, entry);
  const dstPath = resolve(STAGE_DIR, entry);
  if (statSync(srcPath).isDirectory()) {
    copyFilteredRecursive(srcPath, dstPath);
  } else if (!EXCLUDED_MODEL_EXTS.has(extname(entry).toLowerCase())) {
    copyFileSync(srcPath, dstPath);
  }
}

// models/는 사용자 동봉 대용량 파일(.onnx/.csv)을 제외하고 README.md만 포함
mkdirSync(resolve(STAGE_DIR, 'models'), { recursive: true });
const modelsReadme = resolve(ROOT, 'public/models/README.md');
if (existsSync(modelsReadme)) {
  copyFileSync(modelsReadme, resolve(STAGE_DIR, 'models/README.md'));
}

// 2. Windows 1클릭 업데이터 & 사용법 포함
for (const file of ['업데이트.bat', 'update.ps1', '사용법.txt']) {
  const src = resolve(UPDATER_DIR, file);
  if (!existsSync(src)) {
    throw new Error(`필수 업데이터 파일 누락: ${src}`);
  }
  copyFileSync(src, resolve(STAGE_DIR, file));
}

// 3. 스테이징 결과 무결성 검사 (모델 파일 0건 + 필수 진입점 존재 + TagOrganizer 분류 팩·해시 검증)
assertNoModelFiles(STAGE_DIR);
assertManifestEntrypoints(STAGE_DIR, distManifest);
const stagedPackPath = resolve(STAGE_DIR, 'data/tagpack.json.gz');
const stagedInfoPath = resolve(STAGE_DIR, 'data/pack_info.json');
if (!existsSync(stagedPackPath) || !existsSync(stagedInfoPath)) {
  throw new Error(
    '릴리스 패키지에 필수 분류 팩(data/tagpack.json.gz, pack_info.json)이 누락되었습니다. 먼저 `npm.cmd run sync:tagorg` 후 다시 빌드해 주세요.',
  );
}
const SHA256_RE = /^[a-f0-9]{64}$/;
const packInfo = JSON.parse(readFileSync(stagedInfoPath, 'utf8'));
if (
  typeof packInfo.packSha256 !== 'string' ||
  !SHA256_RE.test(packInfo.packSha256) ||
  typeof packInfo.coreSha256 !== 'string' ||
  !SHA256_RE.test(packInfo.coreSha256)
) {
  throw new Error(
    'data/pack_info.json에 유효한 SHA-256 해시(packSha256, coreSha256)가 누락되었습니다. `npm.cmd run sync:tagorg` 후 다시 빌드해 주세요.',
  );
}
const actualPackSha = sha256File(stagedPackPath);
if (packInfo.packSha256 !== actualPackSha) {
  throw new Error(
    'data/tagpack.json.gz 해시가 pack_info.json과 일치하지 않습니다. `npm.cmd run sync:tagorg` 후 다시 빌드해 주세요.',
  );
}
const vendorCorePath = resolve(ROOT, 'src/vendor/tagorg-core.js');
if (!existsSync(vendorCorePath)) {
  throw new Error('필수 코어 파일(src/vendor/tagorg-core.js)이 누락되었습니다.');
}
const coreLfBuf = Buffer.from(readFileSync(vendorCorePath, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
const actualCoreSha = createHash('sha256').update(coreLfBuf).digest('hex').toLowerCase();
if (packInfo.coreSha256 !== actualCoreSha) {
  throw new Error(
    'src/vendor/tagorg-core.js 해시가 pack_info.json과 일치하지 않습니다. `npm.cmd run sync:tagorg`로 코어와 팩을 함께 동기화해 주세요.',
  );
}

// 4. POSIX '/' 경로 구분자로 ZIP 생성 (.NET ZipArchive 사용 -> Windows/macOS/Linux 호환)
if (existsSync(zipPath)) {
  rmSync(zipPath, { force: true });
}

const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$stageRoot = '${STAGE_ROOT.replace(/'/g, "''")}'
$zipOut = '${zipPath.replace(/'/g, "''")}'
$rootPrefix = $stageRoot.TrimEnd('\\') + '\\'
$zip = [System.IO.Compression.ZipFile]::Open($zipOut, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  Get-ChildItem -LiteralPath $stageRoot -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($rootPrefix.Length).Replace('\\', '/')
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
      $zip,
      $_.FullName,
      $rel,
      [System.IO.Compression.CompressionLevel]::Optimal
    ) | Out-Null
  }
} finally {
  $zip.Dispose()
}
`;
execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
  stdio: 'inherit',
});

// 5. 영구 최신 고정명 복사본(latest ZIP), SHA-256 및 latest.json 생성
copyFileSync(zipPath, latestZipPath);
const sha256 = sha256File(zipPath);
writeFileSync(shaPath, `${sha256} *${zipName}\n`, 'utf8');

const latestManifest = {
  version,
  tag,
  publishedAt: new Date().toISOString(),
  zipName,
  downloadUrl: `https://github.com/${GITHUB_REPO}/releases/download/${tag}/${zipName}`,
  latestZipDownloadUrl: `https://github.com/${GITHUB_REPO}/releases/latest/download/${latestZipName}`,
  releaseUrl: `https://github.com/${GITHUB_REPO}/releases/tag/${tag}`,
  sha256,
  ...(notes ? { notes } : {}),
};
writeFileSync(latestJsonPath, `${JSON.stringify(latestManifest, null, 2)}\n`, 'utf8');

// 6. 임시 스테이징 정리
rmSync(STAGE_ROOT, { recursive: true, force: true });

console.log('');
console.log(`✅ 릴리스 패키지 생성 완료 (${tag}):`);
console.log(`   - ZIP:        ${join('release', zipName)}`);
console.log(`   - Latest ZIP: ${join('release', latestZipName)}`);
console.log(`   - SHA256:     ${sha256}`);
console.log(`   - JSON:       ${join('release', 'latest.json')}`);
console.log('');
console.log('다음 명령으로 GitHub Releases에 게시할 수 있습니다:');
console.log(
  `gh release create ${tag} "${zipPath}" "${latestZipPath}" "${latestJsonPath}" "${shaPath}" --title "Booru Tag Extractor ${tag}" --notes "${notes || `${tag} 릴리스`}"`,
);
