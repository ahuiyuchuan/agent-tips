<#
.SYNOPSIS
构建并检查 Windows x64 单文件候选程序，验收资料与交付文件分开保存。
.DESCRIPTION
作者 ahui。使用已安装的官方 Build Tools，或通过 ToolchainRoot 指定含 VC 和 Windows Kits
的本地工具目录。本脚本不安装工具，不修改永久环境变量，不发布候选程序。
所有命令成功后，候选程序位于 .build/windows-msvc/candidate/AgentTips.exe。
完成独立目录运行验收后，再将候选程序复制到 release 下对应版本的目录。
.PARAMETER ToolchainRoot
可选的工具根目录，需同时包含 VC/Tools/MSVC 和 Windows Kits/10。
.PARAMETER RustBin
可选的 Rust MSVC 工具链 bin 目录。默认使用 rustup 安装的 stable MSVC 工具链。
#>
param(
    [string]$ToolchainRoot,
    [string]$RustBin = "$HOME/.rustup/toolchains/stable-x86_64-pc-windows-msvc/bin"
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
    if ($env:RUSTFLAGS -or $env:CARGO_ENCODED_RUSTFLAGS) {
        throw 'Clear external RUSTFLAGS/CARGO_ENCODED_RUSTFLAGS to preserve static CRT configuration'
    }
    if ($ToolchainRoot) {
        # 仅当前进程配置工具，不依赖开发机永久 PATH 或注册表中的隐含设置。
        $vc = Get-ChildItem -LiteralPath "$ToolchainRoot/VC/Tools/MSVC" -Directory |
            Sort-Object Name -Descending | Select-Object -First 1
        $sdkRoot = "$ToolchainRoot/Windows Kits/10"
        $sdk = Get-ChildItem -LiteralPath "$sdkRoot/Lib" -Directory |
            Sort-Object Name -Descending | Select-Object -First 1
        $env:PATH = "$($vc.FullName)/bin/Hostx64/x64;$sdkRoot/bin/$($sdk.Name)/x64;$env:PATH"
        $env:INCLUDE = "$($vc.FullName)/include;$sdkRoot/Include/$($sdk.Name)/ucrt;$sdkRoot/Include/$($sdk.Name)/shared;$sdkRoot/Include/$($sdk.Name)/um;$sdkRoot/Include/$($sdk.Name)/winrt"
        $env:LIB = "$($vc.FullName)/lib/x64;$sdkRoot/Lib/$($sdk.Name)/ucrt/x64;$sdkRoot/Lib/$($sdk.Name)/um/x64"
        $env:VCToolsInstallDir = "$($vc.FullName)/"
        $env:WindowsSdkDir = "$sdkRoot/"
        $env:WindowsSDKVersion = "$($sdk.Name)/"
    } else {
        $vswhere = "${env:ProgramFiles(x86)}/Microsoft Visual Studio/Installer/vswhere.exe"
        if (!(Test-Path -LiteralPath $vswhere)) { throw 'Visual Studio Build Tools discovery unavailable' }
        $installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
        if (!$installation) { throw 'Install C++ Build Tools and Windows SDK, or specify ToolchainRoot' }
        $developerCommand = Join-Path $installation 'Common7/Tools/VsDevCmd.bat'
        $environmentLines = & $env:ComSpec /d /s /c "`"`"$developerCommand`" -no_logo -arch=x64 -host_arch=x64 >nul && set`""
        if ($LASTEXITCODE -ne 0) { throw 'Failed to initialize MSVC environment' }
        foreach ($line in $environmentLines) {
            if ($line -match '^([^=]+)=(.*)$') {
                [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
            }
        }
    }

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
    $env:CARGO_TARGET_DIR = Join-Path $root 'src-tauri/target/msvc'
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = (Get-Command link.exe -CommandType Application).Source
    $env:CC_x86_64_pc_windows_msvc = (Get-Command cl.exe -CommandType Application).Source
    $env:CXX_x86_64_pc_windows_msvc = $env:CC_x86_64_pc_windows_msvc
    $env:RC = (Get-Command rc.exe -CommandType Application).Source
    $evidence = Join-Path $root '.build/windows-msvc'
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
    Invoke-BuildStep 'Tauri production build' { & pnpm exec tauri build --target x86_64-pc-windows-msvc --no-bundle --ci }

    $exe = Join-Path $env:CARGO_TARGET_DIR 'x86_64-pc-windows-msvc/release/agent-tips.exe'
    Invoke-BuildStep 'PE imports and embedded frontend resources' {
        & node scripts/verify-windows-artifact.mjs $exe $env:CARGO_TARGET_DIR $evidence
    }
    & dumpbin.exe /dependents $exe | Set-Content -Encoding utf8NoBOM (Join-Path $evidence 'dependents.txt')
    if ($LASTEXITCODE -ne 0) { throw 'dumpbin dependency check failed' }
    # 下载文件名固定，避免发布时手工改名导致 README 和 Latest 下载地址失效。
    $artifact = Join-Path $candidate 'AgentTips.exe'
    Copy-Item -LiteralPath $exe -Destination $artifact -Force
    Get-FileHash -LiteralPath $artifact -Algorithm SHA256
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
