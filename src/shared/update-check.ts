import {
  APP_VERSION_FALLBACK,
  GITHUB_REPO,
  RELEASES_PAGE_URL,
  STORAGE_KEYS,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_MANIFEST_URL,
} from './constants';

export interface LatestReleaseManifest {
  version: string;
  tag: string;
  publishedAt?: string;
  zipName?: string;
  downloadUrl: string;
  releaseUrl: string;
  sha256: string;
  notes?: string;
}

export interface UpdateCheckResult {
  status: 'up-to-date' | 'update-available' | 'error';
  currentVersion: string;
  latestVersion?: string;
  releaseUrl: string;
  notes?: string;
  checkedAt: number;
  fromCache?: boolean;
  error?: string;
}

interface StoredUpdateCache {
  checkedAt: number;
  latestVersion: string;
  releaseUrl: string;
  notes?: string;
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const ALLOWED_RELEASE_PREFIX = `https://github.com/${GITHUB_REPO}/releases/`;

/** SemVer(major.minor.patch) 파싱. 유효하지 않으면 null */
export function parseSemver(raw: string): [number, number, number] | null {
  const m = raw.trim().match(SEMVER_RE);
  if (!m) return null;
  return [
    Number.parseInt(m[1], 10),
    Number.parseInt(m[2], 10),
    Number.parseInt(m[3], 10),
  ];
}

/** a > b → 1, a === b → 0, a < b → -1 (유효하지 않은 버전은 null) */
export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

/** 공식 저장소의 GitHub Releases HTTPS URL인지 엄격 검증 */
export function isAllowedReleaseUrl(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' || u.hostname !== 'github.com') return false;
    return u.toString().startsWith(ALLOWED_RELEASE_PREFIX);
  } catch {
    return false;
  }
}

/** 특정 버전의 공식 릴리스 다운로드 ZIP 경로인지 엄격 검증 */
export function isAllowedVersionDownloadUrl(urlStr: string, version: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' || u.hostname !== 'github.com' || u.username || u.password) {
      return false;
    }
    const cleanVer = version.trim().replace(/^v/, '');
    if (!parseSemver(cleanVer)) return false;
    return u.toString().startsWith(`${ALLOWED_RELEASE_PREFIX}download/v${cleanVer}/`);
  } catch {
    return false;
  }
}

/** `latest.json` 응답 검증 및 정규화 */
export function parseLatestReleaseManifest(raw: unknown): LatestReleaseManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'string' ? obj.version.trim().replace(/^v/, '') : '';
  const downloadUrl = typeof obj.downloadUrl === 'string' ? obj.downloadUrl.trim() : '';
  const releaseUrl =
    typeof obj.releaseUrl === 'string' && obj.releaseUrl.trim()
      ? obj.releaseUrl.trim()
      : RELEASES_PAGE_URL;
  const sha256 = typeof obj.sha256 === 'string' ? obj.sha256.trim().toLowerCase() : '';

  if (!parseSemver(version)) return null;
  if (!isAllowedVersionDownloadUrl(downloadUrl, version)) return null;
  if (!isAllowedReleaseUrl(releaseUrl)) return null;
  if (!SHA256_HEX_RE.test(sha256)) return null;

  return {
    version,
    tag: typeof obj.tag === 'string' && obj.tag.trim() ? obj.tag.trim() : `v${version}`,
    publishedAt: typeof obj.publishedAt === 'string' ? obj.publishedAt : undefined,
    zipName: typeof obj.zipName === 'string' ? obj.zipName : undefined,
    downloadUrl,
    releaseUrl,
    sha256,
    notes: typeof obj.notes === 'string' ? obj.notes.trim().slice(0, 300) : undefined,
  };
}

export function getInstalledVersion(): string {
  if (typeof chrome !== 'undefined' && chrome.runtime?.getManifest) {
    const v = chrome.runtime.getManifest().version;
    if (v) return v;
  }
  return APP_VERSION_FALLBACK;
}

async function readCachedUpdate(): Promise<StoredUpdateCache | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  try {
    const res = await chrome.storage.local.get(STORAGE_KEYS.UPDATE_STATE);
    const cached = res[STORAGE_KEYS.UPDATE_STATE] as Partial<StoredUpdateCache> | undefined;
    if (
      !cached ||
      typeof cached.checkedAt !== 'number' ||
      typeof cached.latestVersion !== 'string' ||
      !parseSemver(cached.latestVersion)
    ) {
      return null;
    }
    return {
      checkedAt: cached.checkedAt,
      latestVersion: cached.latestVersion,
      releaseUrl:
        typeof cached.releaseUrl === 'string' && isAllowedReleaseUrl(cached.releaseUrl)
          ? cached.releaseUrl
          : RELEASES_PAGE_URL,
      notes: typeof cached.notes === 'string' ? cached.notes : undefined,
    };
  } catch {
    return null;
  }
}

async function writeCachedUpdate(cache: StoredUpdateCache): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.UPDATE_STATE]: cache });
  } catch {
    // 캐시 저장 실패는 무시
  }
}

export interface CheckForUpdateOptions {
  currentVersion?: string;
  force?: boolean;
  manifestUrl?: string;
  fetchFn?: typeof fetch;
  readCacheFn?: () => Promise<StoredUpdateCache | null>;
  writeCacheFn?: (cache: StoredUpdateCache) => Promise<void>;
  nowFn?: () => number;
  timeoutMs?: number;
}

/**
 * GitHub Releases의 `latest.json`을 확인해 새 버전 여부를 반환한다.
 * - 기본 12시간 캐시로 불필요한 네트워크 요청을 방지한다.
 * - 캐시 조회 시에도 현재 설치 버전과 다시 비교하므로 업데이트 직후 즉시 최신으로 전환된다.
 */
export async function checkForUpdate(
  options: CheckForUpdateOptions = {},
): Promise<UpdateCheckResult> {
  const currentVersion = options.currentVersion ?? getInstalledVersion();
  const now = (options.nowFn ?? Date.now)();
  const readCache = options.readCacheFn ?? readCachedUpdate;
  const writeCache = options.writeCacheFn ?? writeCachedUpdate;
  const fetchFn = options.fetchFn ?? globalThis.fetch?.bind(globalThis);

  if (!options.force) {
    const cached = await readCache();
    if (cached && now - cached.checkedAt < UPDATE_CHECK_INTERVAL_MS) {
      const cmp = compareSemver(cached.latestVersion, currentVersion);
      if (cmp !== null) {
        return {
          status: cmp > 0 ? 'update-available' : 'up-to-date',
          currentVersion,
          latestVersion: cached.latestVersion,
          releaseUrl: cached.releaseUrl,
          notes: cached.notes,
          checkedAt: cached.checkedAt,
          fromCache: true,
        };
      }
    }
  }

  if (!fetchFn) {
    return {
      status: 'error',
      currentVersion,
      releaseUrl: RELEASES_PAGE_URL,
      checkedAt: now,
      error: '네트워크 요청을 사용할 수 없는 환경입니다.',
    };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutMs = options.timeoutMs ?? 7000;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetchFn(options.manifestUrl ?? UPDATE_MANIFEST_URL, {
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (!res.ok) {
      return {
        status: 'error',
        currentVersion,
        releaseUrl: RELEASES_PAGE_URL,
        checkedAt: now,
        error: `버전 정보를 불러오지 못했습니다 (HTTP ${res.status}).`,
      };
    }

    const raw: unknown = await res.json();
    const manifest = parseLatestReleaseManifest(raw);
    if (!manifest) {
      return {
        status: 'error',
        currentVersion,
        releaseUrl: RELEASES_PAGE_URL,
        checkedAt: now,
        error: '유효하지 않은 업데이트 매니페스트 형식입니다.',
      };
    }

    await writeCache({
      checkedAt: now,
      latestVersion: manifest.version,
      releaseUrl: manifest.releaseUrl,
      notes: manifest.notes,
    });

    const cmp = compareSemver(manifest.version, currentVersion);
    return {
      status: cmp !== null && cmp > 0 ? 'update-available' : 'up-to-date',
      currentVersion,
      latestVersion: manifest.version,
      releaseUrl: manifest.releaseUrl,
      notes: manifest.notes,
      checkedAt: now,
      fromCache: false,
    };
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError';
    return {
      status: 'error',
      currentVersion,
      releaseUrl: RELEASES_PAGE_URL,
      checkedAt: now,
      error: isAbort
        ? '업데이트 확인 시간이 초과되었습니다.'
        : err instanceof Error
          ? err.message
          : '업데이트 확인 중 오류가 발생했습니다.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
