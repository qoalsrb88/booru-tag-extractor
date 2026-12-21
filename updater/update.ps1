param(
  [string]$ManifestUrl = 'https://github.com/qoalsrb88/booru-tag-extractor/releases/latest/download/latest.json',
  [string]$TargetDir = $PSScriptRoot,
  [switch]$Force,
  [switch]$NoPause,
  [switch]$AllowLocalTest
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)

try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {
  # 이미 최신 TLS가 활성화된 환경에서는 무시
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$ExpectedExtName = 'Booru Tag Extractor'
$AllowedDownloadBase = 'https://github.com/qoalsrb88/booru-tag-extractor/releases/download/'
$KnownRuntimeDirs = @('ai', 'assets', 'background', 'chunks', 'content', 'data', 'icons', 'offscreen', 'ort', 'sidepanel')

function Parse-SemVer {
  param([string]$Raw)
  if ([string]::IsNullOrWhiteSpace($Raw)) { return $null }
  $trimmed = $Raw.Trim()
  if ($trimmed -notmatch '^v?(\d+)\.(\d+)\.(\d+)$') { return $null }
  return @([int]$Matches[1], [int]$Matches[2], [int]$Matches[3])
}

function Compare-SemVer {
  param([string]$A, [string]$B)
  $pa = Parse-SemVer $A
  $pb = Parse-SemVer $B
  if ($null -eq $pa -or $null -eq $pb) { return $null }
  for ($i = 0; $i -lt 3; $i++) {
    if ($pa[$i] -gt $pb[$i]) { return 1 }
    if ($pa[$i] -lt $pb[$i]) { return -1 }
  }
  return 0
}

function Test-AllowedDownloadUrl {
  param([string]$Url, [string]$ExpectedVersion)
  if ([string]::IsNullOrWhiteSpace($Url)) { return $false }
  $uri = $null
  if (-not [System.Uri]::TryCreate($Url, [System.UriKind]::Absolute, [ref]$uri)) {
    return $false
  }
  if (-not [string]::IsNullOrEmpty($uri.UserInfo)) { return $false }
  $normalized = $uri.AbsoluteUri
  if ($uri.Scheme -eq 'https' -and $uri.Host -eq 'github.com') {
    $expectedPrefix = "${AllowedDownloadBase}v${ExpectedVersion}/"
    return $normalized.StartsWith($expectedPrefix, [System.StringComparison]::OrdinalIgnoreCase)
  }
  if ($AllowLocalTest -and $uri.Scheme -eq 'http' -and $uri.Host -eq '127.0.0.1') {
    return $true
  }
  return $false
}

function Read-JsonUtf8FromUrl {
  param([string]$Url, [hashtable]$Headers)
  $resp = Invoke-WebRequest -Uri $Url -Headers $Headers -UseBasicParsing -TimeoutSec 20
  $bytes = $null
  if ($resp.RawContentStream) {
    $ms = New-Object System.IO.MemoryStream
    $resp.RawContentStream.Position = 0
    $resp.RawContentStream.CopyTo($ms)
    $bytes = $ms.ToArray()
    $ms.Dispose()
  }
  $text = if ($bytes -and $bytes.Length -gt 0) {
    [System.Text.Encoding]::UTF8.GetString($bytes).TrimStart([char]0xFEFF)
  } else {
    [string]$resp.Content
  }
  return ($text | ConvertFrom-Json)
}

function Test-ZipEntriesSafe {
  param([string]$ZipFilePath, [string]$DestDir)
  $destFull = [System.IO.Path]::GetFullPath($DestDir).TrimEnd('\') + '\'
  $archive = [System.IO.Compression.ZipFile]::OpenRead($ZipFilePath)
  try {
    foreach ($entry in $archive.Entries) {
      $rel = $entry.FullName.Replace('/', '\')
      if ([System.IO.Path]::IsPathRooted($rel)) {
        throw "비정상적인 절대 경로 엔트리가 감지되었습니다: $($entry.FullName)"
      }
      $combined = [System.IO.Path]::GetFullPath((Join-Path $destFull $rel))
      if (-not $combined.StartsWith($destFull, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "경로 탈출(Zip Slip) 엔트리가 감지되었습니다: $($entry.FullName)"
      }
    }
  } finally {
    $archive.Dispose()
  }
}

function Test-ExtensionManifestEntrypoints {
  param([string]$RootDir, [object]$ManifestObj)
  if (-not ($ManifestObj.background -and $ManifestObj.background.service_worker)) {
    throw '패키지 manifest.json에 background.service_worker 선언이 누락되었습니다.'
  }
  if (-not ($ManifestObj.side_panel -and $ManifestObj.side_panel.default_path)) {
    throw '패키지 manifest.json에 side_panel.default_path 선언이 누락되었습니다.'
  }
  $csPaths = @()
  if ($ManifestObj.content_scripts) {
    foreach ($cs in $ManifestObj.content_scripts) {
      if ($cs.js) {
        foreach ($jsPath in $cs.js) { $csPaths += [string]$jsPath }
      }
    }
  }
  if ($csPaths.Count -eq 0) {
    throw '패키지 manifest.json에 content_scripts 진입점 선언이 누락되었습니다.'
  }

  $requiredPaths = @([string]$ManifestObj.background.service_worker, [string]$ManifestObj.side_panel.default_path) + $csPaths
  if ($ManifestObj.icons) {
    foreach ($prop in $ManifestObj.icons.PSObject.Properties) {
      if ($prop.Value) { $requiredPaths += [string]$prop.Value }
    }
  }
  foreach ($rel in $requiredPaths) {
    $norm = $rel.Replace('/', '\')
    $full = Join-Path $RootDir $norm
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
      throw "패키지에 필수 확장 진입점 파일이 누락되었습니다: $rel"
    }
  }
}

function Finish-Updater {
  param([int]$ExitCode)
  if (-not $NoPause) {
    Write-Host ''
    Read-Host '창을 닫으려면 Enter 키를 누르세요' | Out-Null
  }
  exit $ExitCode
}

$workRoot = $null
$backupDir = $null
$preserveBackup = $false
$appliedChanges = $false
$backedUpDirs = @()
$backedUpFiles = @()
$touchedDirs = @()
$touchedFiles = @()

try {
  $targetFull = (Resolve-Path -LiteralPath $TargetDir).Path
  Write-Host '==================================================' -ForegroundColor Cyan
  Write-Host '  Booru Tag Extractor 원클릭 업데이터' -ForegroundColor Cyan
  Write-Host '==================================================' -ForegroundColor Cyan
  Write-Host "대상 폴더: $targetFull"

  # 1) 대상 폴더가 실제 Booru Tag Extractor 설치 폴더인지 엄격 검증
  $localManifestPath = Join-Path $targetFull 'manifest.json'
  if (-not (Test-Path -LiteralPath $localManifestPath -PathType Leaf)) {
    throw "이 폴더에서 manifest.json을 찾을 수 없습니다. 반드시 Booru Tag Extractor 설치 폴더 안에서 실행해 주세요."
  }
  $localManifest = Get-Content -LiteralPath $localManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($localManifest.manifest_version -ne 3 -or [string]$localManifest.name -ne $ExpectedExtName) {
    throw "이 폴더는 '$ExpectedExtName' MV3 확장 프로그램 설치 폴더가 아닙니다. 안전을 위해 중단합니다."
  }
  $currentVersion = [string]$localManifest.version
  if ($null -eq (Parse-SemVer $currentVersion)) {
    throw "현재 설치된 manifest.json의 버전 형식이 올바르지 않습니다: $currentVersion"
  }
  Write-Host "현재 버전: v$currentVersion"

  # 2) 최신 릴리스 매니페스트 조회 (UTF-8 명시 디코딩)
  Write-Host '최신 버전 정보를 확인하는 중...'
  $headers = @{ 'User-Agent' = 'BooruTagExtractor-Updater/1.1' }
  $latest = Read-JsonUtf8FromUrl -Url $ManifestUrl -Headers $headers

  $latestVersion = if ($latest.version) { ([string]$latest.version).Trim().TrimStart('v') } else { '' }
  $downloadUrl = if ($latest.downloadUrl) { ([string]$latest.downloadUrl).Trim() } else { '' }
  $expectedSha = if ($latest.sha256) { ([string]$latest.sha256).Trim().ToLowerInvariant() } else { '' }

  if ($null -eq (Parse-SemVer $latestVersion)) {
    throw "유효하지 않은 최신 버전 정보입니다: $latestVersion"
  }
  if (-not (Test-AllowedDownloadUrl -Url $downloadUrl -ExpectedVersion $latestVersion)) {
    throw "허용되지 않은 다운로드 주소입니다: $downloadUrl"
  }
  if ($expectedSha -notmatch '^[a-f0-9]{64}$') {
    throw '매니페스트의 SHA-256 해시 형식이 올바르지 않습니다.'
  }

  $cmp = Compare-SemVer $latestVersion $currentVersion
  if (-not $Force -and $null -ne $cmp -and $cmp -le 0) {
    Write-Host ''
    Write-Host "✅ 이미 최신 버전(v$currentVersion)을 사용 중입니다." -ForegroundColor Green
    Finish-Updater 0
  }

  Write-Host "새 버전 발견: v$currentVersion -> v$latestVersion" -ForegroundColor Yellow
  if ($latest.notes) {
    Write-Host "변경 사항: $($latest.notes)"
  }

  # 3) 임시 작업 폴더에 ZIP 다운로드 및 SHA-256 무결성 검증
  $workRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("bte-update-" + [guid]::NewGuid().ToString('N'))
  $zipPath = Join-Path $workRoot 'release.zip'
  $extractDir = Join-Path $workRoot 'extracted'
  $backupDir = Join-Path $workRoot 'backup'
  New-Item -ItemType Directory -Path $workRoot -Force | Out-Null

  Write-Host '업데이트 패키지를 다운로드하는 중...'
  Invoke-WebRequest -Uri $downloadUrl -OutFile $zipPath -Headers $headers -UseBasicParsing -TimeoutSec 120

  Write-Host 'SHA-256 무결성을 검증하는 중...'
  $actualSha = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actualSha -ne $expectedSha) {
    throw "SHA-256 검증 실패! (기대: $expectedSha / 실제: $actualSha)"
  }

  # 4) 압축 해제 전 Zip Slip 사전 검사 후 추출 및 매니페스트·진입점 검증
  Write-Host '압축 파일 안전성을 사전 검사하는 중...'
  New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
  Test-ZipEntriesSafe -ZipFilePath $zipPath -DestDir $extractDir
  [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $extractDir)

  $payloadRoot = $extractDir
  if (-not (Test-Path -LiteralPath (Join-Path $payloadRoot 'manifest.json') -PathType Leaf)) {
    $topDirs = @(Get-ChildItem -LiteralPath $extractDir -Directory)
    if ($topDirs.Count -eq 1 -and (Test-Path -LiteralPath (Join-Path $topDirs[0].FullName 'manifest.json') -PathType Leaf)) {
      $payloadRoot = $topDirs[0].FullName
    } else {
      throw '다운로드한 패키지에 manifest.json이 없습니다.'
    }
  }

  $newManifest = Get-Content -LiteralPath (Join-Path $payloadRoot 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($newManifest.manifest_version -ne 3 -or [string]$newManifest.name -ne $ExpectedExtName) {
    throw "유효한 '$ExpectedExtName' MV3 패키지가 아닙니다."
  }
  if ([string]$newManifest.version -ne $latestVersion) {
    throw "패키지 버전 불일치: latest.json(v$latestVersion) != ZIP manifest(v$($newManifest.version))"
  }
  Test-ExtensionManifestEntrypoints -RootDir $payloadRoot -ManifestObj $newManifest

  # 5) 교체 대상 목록 산출 (payload 최상위 항목 전체 + 기존 런타임 디렉터리, 단 models/는 절대 제외)
  $payloadDirs = @(Get-ChildItem -LiteralPath $payloadRoot -Directory | Where-Object { $_.Name -ine 'models' } | ForEach-Object { $_.Name })
  $payloadFiles = @(Get-ChildItem -LiteralPath $payloadRoot -File | ForEach-Object { $_.Name })

  $dirSet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
  foreach ($d in $KnownRuntimeDirs) { [void]$dirSet.Add($d) }
  foreach ($d in $payloadDirs) { [void]$dirSet.Add($d) }
  $allDirsToManage = @($dirSet)

  # 5-1) 교체 전 파일·디렉터리 유형 충돌 사전 검사 (백업 누락 파일 삭제 방지)
  foreach ($dirName in $allDirsToManage) {
    $curPath = Join-Path $targetFull $dirName
    if (Test-Path -LiteralPath $curPath -PathType Leaf) {
      throw "설치 폴더에 관리 폴더 이름과 충돌하는 일반 파일이 있습니다: $curPath"
    }
  }
  foreach ($fileName in $payloadFiles) {
    $curPath = Join-Path $targetFull $fileName
    if (Test-Path -LiteralPath $curPath -PathType Container) {
      throw "설치 폴더에 교체 파일 이름과 충돌하는 폴더가 있습니다: $curPath"
    }
  }

  # 6) 교체 전 기존 항목 백업 (models/ 폴더는 절대 건드리지 않음)
  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
  foreach ($dirName in $allDirsToManage) {
    $curDir = Join-Path $targetFull $dirName
    if (Test-Path -LiteralPath $curDir -PathType Container) {
      Copy-Item -LiteralPath $curDir -Destination (Join-Path $backupDir $dirName) -Recurse -Force
      $backedUpDirs += $dirName
    }
  }
  foreach ($fileName in $payloadFiles) {
    $curFile = Join-Path $targetFull $fileName
    if (Test-Path -LiteralPath $curFile -PathType Leaf) {
      Copy-Item -LiteralPath $curFile -Destination (Join-Path $backupDir $fileName) -Force
      $backedUpFiles += $fileName
    }
  }

  # 7) 새 파일 적용 (models/ 안의 사용자 동봉 모델은 100% 보존)
  Write-Host '새 버전을 적용하는 중 (models/ 폴더 보존)...'
  $appliedChanges = $true

  foreach ($dirName in $allDirsToManage) {
    $srcDir = Join-Path $payloadRoot $dirName
    $dstDir = Join-Path $targetFull $dirName
    $touchedDirs += $dirName
    if (Test-Path -LiteralPath $dstDir) {
      Remove-Item -LiteralPath $dstDir -Recurse -Force
    }
    if (Test-Path -LiteralPath $srcDir -PathType Container) {
      Copy-Item -LiteralPath $srcDir -Destination $dstDir -Recurse -Force
    }
  }

  foreach ($fileName in $payloadFiles) {
    $srcFile = Join-Path $payloadRoot $fileName
    $dstFile = Join-Path $targetFull $fileName
    $touchedFiles += $fileName

    if ($fileName -eq '업데이트.bat' -and (Test-Path -LiteralPath $dstFile -PathType Leaf)) {
      $oldHash = (Get-FileHash -LiteralPath $dstFile -Algorithm SHA256).Hash
      $newHash = (Get-FileHash -LiteralPath $srcFile -Algorithm SHA256).Hash
      if ($oldHash -eq $newHash) { continue }
    }
    Copy-Item -LiteralPath $srcFile -Destination $dstFile -Force
  }

  # 적용 후 실제 설치 폴더의 필수 진입점 재검증
  $installedManifest = Get-Content -LiteralPath $localManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
  Test-ExtensionManifestEntrypoints -RootDir $targetFull -ManifestObj $installedManifest

  # models/ 폴더는 유지하되 안내 파일(README.md)만 최신화
  $targetModelsDir = Join-Path $targetFull 'models'
  New-Item -ItemType Directory -Path $targetModelsDir -Force | Out-Null
  $srcModelsReadme = Join-Path (Join-Path $payloadRoot 'models') 'README.md'
  if (Test-Path -LiteralPath $srcModelsReadme -PathType Leaf) {
    Copy-Item -LiteralPath $srcModelsReadme -Destination (Join-Path $targetModelsDir 'README.md') -Force
  }

  Write-Host ''
  Write-Host "==================================================" -ForegroundColor Green
  Write-Host "  ✅ 업데이트 완료! (v$currentVersion -> v$latestVersion)" -ForegroundColor Green
  Write-Host "  - models/ 폴더의 기존 AI 모델은 그대로 보존되었습니다." -ForegroundColor Green
  Write-Host "==================================================" -ForegroundColor Green
  Write-Host ''
  Write-Host '👉 마지막 1단계: 크롬 주소창에 chrome://extensions 를 열고' -ForegroundColor Yellow
  Write-Host '   [Booru Tag Extractor] 카드의 새로고침(↻) 버튼을 1번 눌러주세요.' -ForegroundColor Yellow

  Finish-Updater 0
} catch {
  Write-Host ''
  Write-Host "❌ 업데이트 중 오류가 발생했습니다: $($_.Exception.Message)" -ForegroundColor Red

  if ($appliedChanges -and $backupDir -and (Test-Path -LiteralPath $backupDir)) {
    Write-Host '이전 버전으로 자동 복구하는 중...' -ForegroundColor Yellow
    $rollbackErrors = @()
    foreach ($dirName in $touchedDirs) {
      $bakDir = Join-Path $backupDir $dirName
      $dstDir = Join-Path $targetFull $dirName
      try {
        if (Test-Path -LiteralPath $dstDir) {
          Remove-Item -LiteralPath $dstDir -Recurse -Force -ErrorAction Stop
        }
        if ($backedUpDirs -contains $dirName -and (Test-Path -LiteralPath $bakDir -PathType Container)) {
          Copy-Item -LiteralPath $bakDir -Destination $dstDir -Recurse -Force -ErrorAction Stop
        }
      } catch {
        # 잠긴 파일로 폴더 전체 삭제가 실패한 경우 백업 파일들을 기존 폴더에 개별 복원 시도
        $rollbackErrors += "$dirName : $($_.Exception.Message)"
        if ($backedUpDirs -contains $dirName -and (Test-Path -LiteralPath $bakDir -PathType Container)) {
          try {
            New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
            Copy-Item -Path (Join-Path $bakDir '*') -Destination $dstDir -Recurse -Force -ErrorAction Stop
          } catch {
            $rollbackErrors += "$dirName 개별 복원 실패: $($_.Exception.Message)"
          }
        }
      }
    }
    foreach ($fileName in $touchedFiles) {
      $bakFile = Join-Path $backupDir $fileName
      $dstFile = Join-Path $targetFull $fileName
      try {
        if ($backedUpFiles -contains $fileName -and (Test-Path -LiteralPath $bakFile -PathType Leaf)) {
          Copy-Item -LiteralPath $bakFile -Destination $dstFile -Force -ErrorAction Stop
        } elseif (Test-Path -LiteralPath $dstFile -PathType Leaf) {
          Remove-Item -LiteralPath $dstFile -Force -ErrorAction Stop
        }
      } catch {
        $rollbackErrors += "$fileName : $($_.Exception.Message)"
      }
    }
    if ($rollbackErrors.Count -eq 0) {
      Write-Host '✅ 이전 버전 복구 완료.' -ForegroundColor Green
    } else {
      $preserveBackup = $true
      Write-Host "⚠️ 일부 항목 자동 복구 실패: $($rollbackErrors -join '; ')" -ForegroundColor Red
      Write-Host "⚠️ 안전을 위해 원본 백업을 보존했습니다: $backupDir" -ForegroundColor Yellow
    }
  }

  Finish-Updater 1
} finally {
  if (-not $preserveBackup -and $workRoot -and (Test-Path -LiteralPath $workRoot)) {
    Remove-Item -LiteralPath $workRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
