import { describe, expect, it, vi } from 'vitest';
import {
  checkForUpdate,
  compareSemver,
  isAllowedReleaseUrl,
  parseLatestReleaseManifest,
} from '../src/shared/update-check';

const VALID_SHA = 'a'.repeat(64);
const VALID_MANIFEST = {
  version: '0.3.0',
  tag: 'v0.3.0',
  downloadUrl:
    'https://github.com/qoalsrb88/booru-tag-extractor/releases/download/v0.3.0/booru-tag-extractor-v0.3.0.zip',
  releaseUrl: 'https://github.com/qoalsrb88/booru-tag-extractor/releases/tag/v0.3.0',
  sha256: VALID_SHA,
  notes: 'Gelbooru 정렬 보정 및 업데이터 추가',
};

describe('버전 비교·매니페스트 검증·업데이트 체크', () => {
  it('SemVer 비교가 v 접두사와 다자리 버전을 정확히 처리한다', () => {
    expect(compareSemver('0.2.0', '0.1.9')).toBe(1);
    expect(compareSemver('v0.10.0', '0.2.9')).toBe(1);
    expect(compareSemver('0.2.0', 'v0.2.0')).toBe(0);
    expect(compareSemver('0.1.0', '0.2.0')).toBe(-1);
    expect(compareSemver('invalid', '0.2.0')).toBeNull();
  });

  it('공식 GitHub Releases URL과 SHA-256 형식만 허용한다', () => {
    expect(isAllowedReleaseUrl(VALID_MANIFEST.downloadUrl)).toBe(true);
    expect(isAllowedReleaseUrl(VALID_MANIFEST.releaseUrl)).toBe(true);
    expect(isAllowedReleaseUrl('https://evil.example.com/release.zip')).toBe(false);
    expect(isAllowedReleaseUrl('http://github.com/qoalsrb88/booru-tag-extractor/releases/latest')).toBe(
      false,
    );
    expect(isAllowedReleaseUrl('https://github.com/other/repo/releases/latest')).toBe(false);

    expect(parseLatestReleaseManifest(VALID_MANIFEST)?.version).toBe('0.3.0');
    expect(
      parseLatestReleaseManifest({ ...VALID_MANIFEST, downloadUrl: 'https://evil.com/a.zip' }),
    ).toBeNull();
    // latest.json 버전(0.3.0)과 다른 릴리스 태그(v0.2.0) 다운로드 URL 거부
    expect(
      parseLatestReleaseManifest({
        ...VALID_MANIFEST,
        downloadUrl:
          'https://github.com/qoalsrb88/booru-tag-extractor/releases/download/v0.2.0/booru-tag-extractor-v0.2.0.zip',
      }),
    ).toBeNull();
    expect(parseLatestReleaseManifest({ ...VALID_MANIFEST, sha256: 'short' })).toBeNull();
  });

  it('새 버전이 있으면 update-available을 반환하고 캐시에 저장한다', async () => {
    let savedCache: unknown = null;
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(VALID_MANIFEST), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );

    const res = await checkForUpdate({
      currentVersion: '0.2.0',
      fetchFn: fetchMock as unknown as typeof fetch,
      readCacheFn: async () => null,
      writeCacheFn: async (c) => {
        savedCache = c;
      },
      nowFn: () => 1_700_000_000_000,
    });

    expect(res.status).toBe('update-available');
    expect(res.latestVersion).toBe('0.3.0');
    expect(res.notes).toContain('Gelbooru');
    expect(res.fromCache).toBe(false);
    expect(savedCache).not.toBeNull();
  });

  it('12시간 캐시 내에서는 네트워크 없이 응답하되 현재 설치 버전이 올라갔으면 즉시 up-to-date로 전환한다', async () => {
    const fetchMock = vi.fn();

    const cached = {
      checkedAt: 1_700_000_000_000,
      latestVersion: '0.3.0',
      releaseUrl: VALID_MANIFEST.releaseUrl,
      notes: VALID_MANIFEST.notes,
    };

    const resBefore = await checkForUpdate({
      currentVersion: '0.2.0',
      fetchFn: fetchMock as unknown as typeof fetch,
      readCacheFn: async () => cached,
      nowFn: () => 1_700_000_000_000 + 60_000,
    });
    expect(resBefore.status).toBe('update-available');
    expect(resBefore.fromCache).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();

    // 사용자가 v0.3.0으로 업데이트 완료한 직후
    const resAfter = await checkForUpdate({
      currentVersion: '0.3.0',
      fetchFn: fetchMock as unknown as typeof fetch,
      readCacheFn: async () => cached,
      nowFn: () => 1_700_000_000_000 + 120_000,
    });
    expect(resAfter.status).toBe('up-to-date');
    expect(resAfter.fromCache).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('네트워크 오류나 404 응답 시 예외를 던지지 않고 error 상태를 반환한다', async () => {
    const fetchMock = vi.fn(async () => new Response('Not Found', { status: 404 }));

    const res = await checkForUpdate({
      currentVersion: '0.2.0',
      force: true,
      fetchFn: fetchMock as unknown as typeof fetch,
      readCacheFn: async () => null,
    });

    expect(res.status).toBe('error');
    expect(res.error).toContain('404');
  });
});
