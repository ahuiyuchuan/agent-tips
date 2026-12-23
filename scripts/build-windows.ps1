<#
.SYNOPSIS
构建并检查 Windows x64 单文件候选程序，验收资料与交付文件分开保存。
.DESCRIPTION
作者 ahui。默认使用 D:\builds\agent-tips 中的 Rust MSVC 与 Windows Build Tools，
并将临时目录、依赖缓存、构建产物和验收资料保存在同一构建根目录。本脚本不安装工具，
不修改永久环境变量，不发布候选程序。
所有命令成功后，候选程序位于 BuildRoot/evidence/candidate/AgentTips.exe。
完成独立目录运行验收后，再将候选程序复制到 release 下对应版本的目录。
.PARAMETER ToolchainRoot
可选的 Windows 工具根目录，需同时包含 VC/Tools/MSVC 和 Windows Kits/10。默认使用
BuildRoot/vsbuildtools。
.PARAMETER RustBin
可选的 Rust MSVC 工具链 bin 目录。默认从 BuildRoot/toolchain/rust 中选择最高版本。
.PARAMETER BuildRoot
构建缓存、临时目录、证据和候选 EXE 的根目录。默认使用 D:\builds\agent-tips，避免构建过程占用 C 盘。
.PARAMETER TestPackage
为本次测试单独保存校验清单及候选文件，避免正在运行的旧版占用目标路径。默认沿用固定候选目录。
#>
param(
    [string]$BuildRoot = $(if ($env:AGENT_TIPS_BUILD_ROOT) { $env:AGENT_TIPS_BUILD_ROOT } else { 'D:\builds\agent-tips' }),
    [string]$ToolchainRoot,
    [string]$RustBin,
    [switch]$TestPackage
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$root = Split-Path -Parent $PSScriptRoot
$originalLocation = Get-Location
$originalEnvironment = @{}
Get-ChildItem Env: | ForEach-Object { $originalEnvironment[$_.Name] = $_.Value }

function Invoke-BuildStep {
    param([string]$Name, [scriptblock]$Command)
    Write-Host "`n$Name"
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$Name failed ($LASTEXITCODE)" }
}

try {
    Set-Location -LiteralPath $root
    if (!$IsWindows) { throw 'Windows x64 host required' }
    $buildRoot = [IO.Path]::GetFullPath($BuildRoot)
    $requiredBuildRoot = [IO.Path]::GetFullPath('D:\builds')
    if (
        !$buildRoot.Equals($requiredBuildRoot, [StringComparison]::OrdinalIgnoreCase) -and
        !$buildRoot.StartsWith(
            "$requiredBuildRoot$([IO.Path]::DirectorySeparatorChar)",
            [StringComparison]::OrdinalIgnoreCase
        )
    ) {
        throw 'BuildRoot 必须位于 D:\builds 及其子目录中'
    }
    if (!$ToolchainRoot) { $ToolchainRoot = Join-Path $buildRoot 'vsbuildtools' }
    if (!$RustBin) {
        $rustToolchainRoot = Join-Path $buildRoot 'toolchain/rust'
        $rustToolchain = Get-ChildItem -LiteralPath $rustToolchainRoot -Directory -ErrorAction SilentlyContinue |
            Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'bin/rustc.exe') } |
            Sort-Object {
                try {
                    [version]($_.Name -replace '-x86_64-pc-windows-msvc$', '')
                } catch {
                    [version]'0.0'
                }
            } -Descending |
            Select-Object -First 1
        if (!$rustToolchain) { throw "D 盘 Rust MSVC 工具链未找到：$rustToolchainRoot" }
        $RustBin = Join-Path $rustToolchain.FullName 'bin'
    }
    foreach ($toolPath in @($ToolchainRoot, $RustBin)) {
        $resolvedToolPath = [IO.Path]::GetFullPath($toolPath)
        if (
            !$resolvedToolPath.Equals($requiredBuildRoot, [StringComparison]::OrdinalIgnoreCase) -and
            !$resolvedToolPath.StartsWith(
                "$requiredBuildRoot$([IO.Path]::DirectorySeparatorChar)",
                [StringComparison]::OrdinalIgnoreCase
            )
        ) {
            throw "构建工具必须位于 D:\builds 及其子目录中：$toolPath"
        }
    }
    $buildTemp = Join-Path $buildRoot 'temp'
    $cargoHome = Join-Path $buildRoot 'cargo-home'
    $cargoTarget = Join-Path $buildRoot 'cargo-target'
    $pnpmStore = Join-Path $buildRoot 'pnpm-store'
    New-Item -ItemType Directory -Force -Path $buildTemp, $cargoHome, $cargoTarget, $pnpmStore | Out-Null
    # 构建工具会通过 TEMP、Cargo 和 pnpm 写入缓存。仅改当前进程，退出时由下方 finally 恢复调用方环境。
    $env:TEMP = $buildTemp
    $env:TMP = $buildTemp
    $env:CARGO_HOME = $cargoHome
    $env:npm_config_store_dir = $pnpmStore
    # pnpm 11 读取独立的配置前缀。将元数据、状态和测试缓存一并隔离到构建盘。
    $env:pnpm_config_store_dir = $pnpmStore
    $env:pnpm_config_cache_dir = Join-Path $buildRoot 'cache'
    $env:pnpm_config_state_dir = Join-Path $buildRoot 'pnpm-state'
    $env:npm_config_cache = Join-Path $buildRoot 'npm-cache'
    $env:XDG_CACHE_HOME = $env:pnpm_config_cache_dir
    $env:AGENT_TIPS_BUILD_ROOT = $buildRoot
    # 测试候选程序不推进正式版本摘要的已读水位，并在关于页明确标注测试包。
    $env:VITE_TEST_PACKAGE = if ($TestPackage) { 'true' } else { 'false' }
    if ($env:RUSTFLAGS -or $env:CARGO_ENCODED_RUSTFLAGS) {
        throw 'Clear external RUSTFLAGS/CARGO_ENCODED_RUSTFLAGS to preserve static CRT configuration'
    }
    # 仅当前进程配置 D 盘工具，不依赖 C 盘安装或永久环境变量中的隐含设置。
    $vc = Get-ChildItem -LiteralPath "$ToolchainRoot/VC/Tools/MSVC" -Directory |
        Sort-Object Name -Descending | Select-Object -First 1
    $sdkRoot = "$ToolchainRoot/Windows Kits/10"
    if (!(Test-Path -LiteralPath $sdkRoot)) {
        $sdkRoot = "$ToolchainRoot/SDK/Windows Kits/10"
    }
    if (!(Test-Path -LiteralPath $sdkRoot)) {
        throw 'D 盘 Windows SDK 未找到，请检查 BuildRoot/vsbuildtools 下的工具目录'
    }
    $sdk = Get-ChildItem -LiteralPath "$sdkRoot/Lib" -Directory |
        Sort-Object Name -Descending | Select-Object -First 1
    $env:PATH = "$($vc.FullName)/bin/Hostx64/x64;$sdkRoot/bin/$($sdk.Name)/x64;$env:PATH"
    $env:INCLUDE = "$($vc.FullName)/include;$sdkRoot/Include/$($sdk.Name)/ucrt;$sdkRoot/Include/$($sdk.Name)/shared;$sdkRoot/Include/$($sdk.Name)/um;$sdkRoot/Include/$($sdk.Name)/winrt"
    $env:LIB = "$($vc.FullName)/lib/x64;$sdkRoot/Lib/$($sdk.Name)/ucrt/x64;$sdkRoot/Lib/$($sdk.Name)/um/x64"
    $env:VCToolsInstallDir = "$($vc.FullName)/"
    $env:WindowsSdkDir = "$sdkRoot/"
    $env:WindowsSDKVersion = "$($sdk.Name)/"

    $env:PATH = "$RustBin;$env:PATH"
    # 仅对本次显式指定的 MSVC 目标生效。编码参数保留含空格的路径，覆盖 Cargo 配置时仍须静态链接 CRT。
    # 同时处理正反斜杠，避免断言和错误信息携带构建者的工作区、用户名或依赖缓存目录。
    $flags = @('-C', 'target-feature=+crt-static')
    $prefixes = @($HOME, $env:CARGO_HOME, $root) | Where-Object { $_ } | Select-Object -Unique
    foreach ($prefix in $prefixes) {
        $flags += "--remap-path-prefix=$prefix=/build"
        $flags += "--remap-path-prefix=$($prefix.Replace('\', '/'))=/build"
    }
    $env:CARGO_ENCODED_RUSTFLAGS = $flags -join [char]31
    $env:CARGO_TARGET_DIR = $cargoTarget
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = (Get-Command link.exe -CommandType Application).Source
    $env:CC_x86_64_pc_windows_msvc = (Get-Command cl.exe -CommandType Application).Source
    $env:CXX_x86_64_pc_windows_msvc = $env:CC_x86_64_pc_windows_msvc
    $env:RC = (Get-Command rc.exe -CommandType Application).Source
    $evidence = Join-Path $buildRoot 'evidence'
    # 测试包和对应清单必须成对保存。独立目录只隔离构建产物，实际运行仍使用当前 Windows 账号的库。
    if ($TestPackage) {
        $evidence = Join-Path $evidence ("test-" + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    }
    New-Item -ItemType Directory -Force -Path $evidence | Out-Null
    # 每个候选的前端文件和 Tauri 合并配置都放在同一份证据目录，不写入仓库 dist。
    $rendererDist = Join-Path $evidence 'dist'
    $env:AGENT_TIPS_RENDERER_DIST = $rendererDist
    # Tauri 优先按 URL 解析 frontendDist，使用相对配置目录的路径，避免把盘符识别为协议。
    $frontendDist = [IO.Path]::GetRelativePath((Join-Path $root 'src-tauri'), $rendererDist)
    if ([IO.Path]::IsPathRooted($frontendDist)) { throw '源码与构建目录需位于同一盘符' }
    $tauriBuildConfig = Join-Path $evidence 'tauri-build-config.json'
    $tauriBuildConfigContent = @{
        build = @{ frontendDist = $frontendDist.Replace('\', '/') }
    } | ConvertTo-Json -Depth 3
    Set-Content -LiteralPath $tauriBuildConfig -Value $tauriBuildConfigContent -Encoding utf8NoBOM
    $candidate = Join-Path $evidence 'candidate'
    New-Item -ItemType Directory -Force -Path $candidate | Out-Null
    & rustc --version --verbose
    if ($LASTEXITCODE -ne 0) { throw 'Rust MSVC toolchain unavailable' }
    & link.exe /? | Select-Object -First 3
    Write-Host "LINKER=$env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER"

    # 源码快照可以不含独立测试和说明文档。有测试目录时保留完整校验，空目录也会触发测试失败。
    $formatPaths = @('src', 'scripts/verify-windows-artifact.mjs', '*.ts', '*.js', '*.json', 'index.html')
    $hasTests = Test-Path -LiteralPath 'tests' -PathType Container
    if ($hasTests) { $formatPaths += 'tests' }
    if (Test-Path -LiteralPath 'README.md' -PathType Leaf) { $formatPaths += 'README.md' }
    Invoke-BuildStep 'Frontend formatting' { & node node_modules/prettier/bin/prettier.cjs --check @formatPaths }
    Invoke-BuildStep 'TypeScript' { & node node_modules/typescript/bin/tsc --noEmit }
    if ($hasTests) {
        Invoke-BuildStep 'Frontend tests' { & node node_modules/vitest/vitest.mjs run }
    } else {
        Write-Warning 'No tests directory in this source snapshot. Frontend tests were not run.'
    }
    Invoke-BuildStep 'Rust formatting' { & cargo fmt --manifest-path src-tauri/Cargo.toml --check }
    Invoke-BuildStep 'Rust tests' { & cargo test --manifest-path src-tauri/Cargo.toml --locked --release --target x86_64-pc-windows-msvc }
    Invoke-BuildStep 'Clippy' { & cargo clippy --manifest-path src-tauri/Cargo.toml --locked --release --all-targets --target x86_64-pc-windows-msvc -- -D warnings }
    Invoke-BuildStep 'Tauri production build' { & pnpm exec tauri build --target x86_64-pc-windows-msvc --no-bundle --ci --config $tauriBuildConfig }

    $exe = Join-Path $env:CARGO_TARGET_DIR 'x86_64-pc-windows-msvc/release/agent-tips.exe'
    Invoke-BuildStep 'PE imports and embedded frontend resources' {
        Push-Location -LiteralPath $evidence
        try {
            & node (Join-Path $root 'scripts/verify-windows-artifact.mjs') $exe $env:CARGO_TARGET_DIR $evidence
        } finally {
            Pop-Location
        }
    }
    & dumpbin.exe /dependents $exe | Set-Content -Encoding utf8NoBOM (Join-Path $evidence 'dependents.txt')
    if ($LASTEXITCODE -ne 0) { throw 'dumpbin dependency check failed' }
    # 下载文件名固定，避免发布时手工改名导致 README 和 Latest 下载地址失效。
    $artifact = Join-Path $candidate 'AgentTips.exe'
    Copy-Item -LiteralPath $exe -Destination $artifact -Force
    $candidateHash = Get-FileHash -LiteralPath $artifact -Algorithm SHA256
    $manifest = Get-Content -LiteralPath (Join-Path $evidence 'artifact.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($candidateHash.Hash -ne $manifest.sha256) { throw '候选文件与构建清单中的 SHA-256 不一致' }
    $candidateHash
    Write-Host "CANDIDATE=$artifact"
    Write-Host 'Complete isolated single-file runtime acceptance before copying into release.'
} finally {
    # 还原调用进程环境。GNU 工具链与缓存从未被修改。
    Get-ChildItem Env: | Where-Object { !$originalEnvironment.ContainsKey($_.Name) } |
        ForEach-Object { [Environment]::SetEnvironmentVariable($_.Name, $null, 'Process') }
    foreach ($name in $originalEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $originalEnvironment[$name], 'Process')
    }
    Set-Location -LiteralPath $originalLocation
}
