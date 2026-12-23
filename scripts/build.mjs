// MV3 포터블 크롬 확장 전용 빌드 스크립트
// 1) dist/models/ 내 사용자 동봉 파일을 보존한 채 빌드 산출물 디렉터리만 정리
// 2) 사이드 패널 + 서비스 워커 + 추론 워커(ESM) 빌드
// 3) Content Script(단일 IIFE) 빌드 (MV3 classic content_scripts 호환)
// 4) manifest.json, icons, ort-wasm(jsep/기본) 런타임, public/models를 dist/에 복사
import { build } from 'vite';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DIST = resolve(ROOT, 'dist');

// 0. 아이콘이 없으면 먼저 생성
if (!existsSync(resolve(ROOT, 'icons/icon-128.png'))) {
  execFileSync(process.execPath, [resolve(ROOT, 'scripts/generate-icons.mjs')], {
    stdio: 'inherit',
  });
}

// 1. dist 정리 시 dist/models/ 안의 사용자 동봉 모델(.onnx/.csv)은 영구 보존
mkdirSync(DIST, { recursive: true });
for (const entry of readdirSync(DIST)) {
  if (entry === 'models') continue;
  rmSync(resolve(DIST, entry), { recursive: true, force: true });
}

// 2. 메인 번들 (Side Panel HTML/JS/CSS + Background Service Worker + Inference Web Worker)
await build({
  root: ROOT,
  configFile: false,
  publicDir: false,
  base: './',
  resolve: {
    alias: {
      '@': resolve(ROOT, 'src'),
    },
  },
  build: {
    outDir: DIST,
    emptyOutDir: false,
    target: 'es2022',
    minify: false,
    sourcemap: false,
    rollupOptions: {
      input: {
        sidepanel: resolve(ROOT, 'src/sidepanel/sidepanel.html'),
        remix: resolve(ROOT, 'src/remix-page/remix.html'),
        offscreen: resolve(ROOT, 'src/offscreen/offscreen.html'),
        'background/service-worker': resolve(ROOT, 'src/background/service-worker.ts'),
        'ai/inference.worker': resolve(ROOT, 'src/ai/inference.worker.ts'),
      },
      output: {
        format: 'es',
        entryFileNames: (chunkInfo) => {
          if (chunkInfo.name === 'sidepanel') return 'sidepanel/main.js';
          if (chunkInfo.name === 'remix') return 'remix/remix.js';
          if (chunkInfo.name === 'offscreen') return 'offscreen/offscreen.js';
          return '[name].js';
        },
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});

// Vite HTML 출력 경로 정리 (dist/src/<dir>/<file>.html -> dist/<dir>/<file>.html)
function relocateHtml(srcRel, dstRel, entryDir) {
  const nestedHtml = resolve(DIST, srcRel);
  if (!existsSync(nestedHtml)) return;
  const targetFile = resolve(DIST, dstRel);
  mkdirSync(dirname(targetFile), { recursive: true });
  let html = readFileSync(nestedHtml, 'utf8');
  html = html
    .replaceAll(`../../${entryDir}/`, './')
    .replaceAll('../../assets/', '../assets/')
    .replaceAll('../../chunks/', '../chunks/');
  writeFileSync(targetFile, html, 'utf8');
}

relocateHtml('src/sidepanel/sidepanel.html', 'sidepanel/sidepanel.html', 'sidepanel');
relocateHtml('src/remix-page/remix.html', 'remix/remix.html', 'remix');
relocateHtml('src/offscreen/offscreen.html', 'offscreen/offscreen.html', 'offscreen');
if (existsSync(resolve(DIST, 'src'))) {
  rmSync(resolve(DIST, 'src'), { recursive: true, force: true });
}

// 3. Content Script는 단일 IIFE로 별도 빌드 (MV3 content_scripts는 classic script)
await build({
  root: ROOT,
  configFile: false,
  publicDir: false,
  build: {
    outDir: resolve(DIST, 'content'),
    emptyOutDir: false,
    target: 'es2022',
    minify: false,
    sourcemap: false,
    lib: {
      entry: resolve(ROOT, 'src/content/content-script.ts'),
      name: 'BooruTagExtractorContent',
      formats: ['iife'],
      fileName: () => 'content-script.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});

// 4. 정적 에셋 복사 (manifest, icons, public/models는 기존 사용자 동봉 파일 보존하며 병합)
copyFileSync(resolve(ROOT, 'manifest.json'), resolve(DIST, 'manifest.json'));
cpSync(resolve(ROOT, 'icons'), resolve(DIST, 'icons'), { recursive: true });

mkdirSync(resolve(DIST, 'models'), { recursive: true });
if (existsSync(resolve(ROOT, 'public/models'))) {
  // 기존 dist/models/ 내 사용자 동봉 모델(.onnx/.csv)을 덮어쓰지 않고 없는 파일만 복사
  cpSync(resolve(ROOT, 'public/models'), resolve(DIST, 'models'), {
    recursive: true,
    force: false,
    errorOnExist: false,
  });
  const readmeSrc = resolve(ROOT, 'public/models/README.md');
  if (existsSync(readmeSrc)) {
    copyFileSync(readmeSrc, resolve(DIST, 'models/README.md'));
  }
}

// TagOrganizer 동기화 데이터(public/data/tagpack.json.gz, pack_info.json) 복사
if (existsSync(resolve(ROOT, 'public/data'))) {
  cpSync(resolve(ROOT, 'public/data'), resolve(DIST, 'data'), { recursive: true });
}

// 5. onnxruntime-web WASM/MJS 런타임 로컬 번들링 (외부 CDN 0, MV3 CSP 준수)
//    Vite가 assets/에 중복 생성한 ort-wasm 파일 정리 + 실제 사용하는 jsep/기본 런타임만 복사
const assetsDir = resolve(DIST, 'assets');
if (existsSync(assetsDir)) {
  for (const file of readdirSync(assetsDir)) {
    if (file.startsWith('ort-wasm') && file.endsWith('.wasm')) {
      rmSync(resolve(assetsDir, file), { force: true });
    }
  }
}

const REQUIRED_ORT_FILES = [
  'ort-wasm-simd-threaded.jsep.mjs',
  'ort-wasm-simd-threaded.jsep.wasm',
  'ort-wasm-simd-threaded.mjs',
  'ort-wasm-simd-threaded.wasm',
];

const ortDist = resolve(ROOT, 'node_modules/onnxruntime-web/dist');
const ortTarget = resolve(DIST, 'ort');
mkdirSync(ortTarget, { recursive: true });
for (const file of REQUIRED_ORT_FILES) {
  const srcFile = resolve(ortDist, file);
  if (existsSync(srcFile)) {
    copyFileSync(srcFile, resolve(ortTarget, file));
  }
}

console.log('✅ Portable MV3 extension built to:', DIST);
