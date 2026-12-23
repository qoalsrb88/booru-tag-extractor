// @prompt-remix/core (src/remix-core/) 독립 ESM + .d.ts 번들 빌드 스크립트
// Zero DOM / Zero Chrome API 순수 ES2022 컴파일 검증과 단일 ESM 패키지를 dist-remix-core/에 출력한다.
import { build } from 'vite';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT_DIR = resolve(ROOT, 'dist-remix-core');

// 1. 출력 디렉터리 초기화 (dist/models/ 등 확장 산출물과 완전히 독립)
rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

// 2. 순수 ES2022 (lib: ["ES2022"], types: []) 타입 검증 및 .d.ts 선언 파일 생성
const tscBin = resolve(ROOT, 'node_modules/typescript/bin/tsc');
if (!existsSync(tscBin)) {
  throw new Error('TypeScript 컴파일러(node_modules/typescript/bin/tsc)를 찾지 못했습니다.');
}
execFileSync(
  process.execPath,
  [tscBin, '-p', resolve(ROOT, 'tsconfig.remix-core.json'), '--emitDeclarationOnly'],
  { cwd: ROOT, stdio: 'inherit' },
);

// 3. Vite Library Mode로 단일 ESM 번들(dist-remix-core/index.js) 생성
await build({
  root: ROOT,
  configFile: false,
  publicDir: false,
  build: {
    outDir: OUT_DIR,
    emptyOutDir: false,
    target: 'es2022',
    minify: false,
    sourcemap: true,
    lib: {
      entry: resolve(ROOT, 'src/remix-core/index.ts'),
      formats: ['es'],
      fileName: () => 'index.js',
    },
    rollupOptions: {
      output: {
        exports: 'named',
      },
    },
  },
});

// 4. 산출물 무결성 & Zero DOM / Zero Chrome API 검증
const bundlePath = resolve(OUT_DIR, 'index.js');
const dtsPath = resolve(OUT_DIR, 'index.d.ts');
if (!existsSync(bundlePath) || !existsSync(dtsPath)) {
  throw new Error('dist-remix-core 필수 산출물(index.js 또는 index.d.ts)이 생성되지 않았습니다.');
}

const bundleSource = readFileSync(bundlePath, 'utf8');
const forbiddenRefs = [/\bchrome\./, /\bdocument\./, /\bwindow\./, /\bHTMLElement\b/];
for (const pattern of forbiddenRefs) {
  if (pattern.test(bundleSource)) {
    throw new Error(`Zero-DOM 불변식 위반 감지 (${pattern.source}): dist-remix-core/index.js`);
  }
}

// 5. 타 프로젝트에서 바로 import 가능한 패키지 메타데이터 + README 출력
const rootPkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
const corePkg = {
  name: '@prompt-remix/core',
  version: rootPkg.version || '0.6.0',
  description: 'Zero-DOM 순수 TypeScript 프롬프트 리믹스 코어 엔진 (4단계 창의성 · 다중 루트 분기 트리 · 레시피 직렬화)',
  type: 'module',
  main: './index.js',
  module: './index.js',
  types: './index.d.ts',
  exports: {
    '.': {
      types: './index.d.ts',
      import: './index.js',
    },
  },
  sideEffects: false,
};
writeFileSync(resolve(OUT_DIR, 'package.json'), `${JSON.stringify(corePkg, null, 2)}\n`, 'utf8');

const readmeSrc = resolve(ROOT, 'src/remix-core/README.md');
if (existsSync(readmeSrc)) {
  copyFileSync(readmeSrc, resolve(OUT_DIR, 'README.md'));
}

console.log('✅ Standalone @prompt-remix/core ESM + .d.ts built to:', OUT_DIR);
