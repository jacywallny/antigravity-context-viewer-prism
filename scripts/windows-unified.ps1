[CmdletBinding()]
param(
    [ValidateSet('Install','Check','Status','RemoveLauncher','StageRuntime')][string]$Action = 'Install',
    [string]$AntigravityExe = (Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'),
    [string]$PrismSource,
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'AntigravityPrismUnified')
)

$ErrorActionPreference = 'Stop'
$sourceRoot = Split-Path -Parent $PSScriptRoot
$root = [IO.Path]::GetFullPath($InstallRoot)
$statusPath = Join-Path $root 'status.json'
$stopRequest = Join-Path $root 'stop-requested'
$taskName = 'Antigravity Prism Unified Recovery'
$programs = [Environment]::GetFolderPath('Programs')
$shortcutPath = Join-Path $programs 'Antigravity Prism.lnk'
$statusShortcutPath = Join-Path $programs 'Antigravity Prism Recovery Status.lnk'

function New-UnifiedRuntime {
    $runtime = Join-Path $root ('runtime-' + [guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($runtime) | Out-Null
    Get-ChildItem -LiteralPath $sourceRoot -File -Filter '*.js' | Where-Object Name -NotLike '*.test.js' | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination $runtime
    }
    $runtimeAssets = @('package.json','attachment_scan.py','LICENSE','THIRD_PARTY_NOTICES.md','AGENTS.md','README.md','README.en.md',
        'README.es.md','README.ko.md','README.ja.md','i18n','rehydrate','unlock')
    foreach ($asset in $runtimeAssets) { Copy-Item -LiteralPath (Join-Path $sourceRoot $asset) -Destination $runtime -Recurse }
    $runtimeScripts = Join-Path $runtime 'scripts'
    [IO.Directory]::CreateDirectory($runtimeScripts) | Out-Null
    foreach ($helper in @('cli-window-helper.exe','cli-window-helper.cs','package-release.js','check-release-manifest.js')) {
        $inputFile = Join-Path $PSScriptRoot $helper
        if (Test-Path -LiteralPath $inputFile -PathType Leaf) { Copy-Item -LiteralPath $inputFile -Destination $runtimeScripts }
    }
    return $runtime
}

function Stop-UnifiedRecovery {
    $existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if (-not $existing -or $existing.State -ne 'Running') { return }
    $existingRoot = $root
    # A reinstall can move the runtime. Signal the previously registered watch process.
    if ($existing.Actions[0].Arguments -match '"([^"]+\\runtime-[0-9a-f]+)\\config\.json"\s*$') {
        $existingRoot = Split-Path -Parent $Matches[1]
    }
    Set-Content -LiteralPath (Join-Path $existingRoot 'stop-requested') -Value 'stop' -Encoding ASCII
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    do {
        $state = (Get-ScheduledTask -TaskName $taskName).State
        if ($state -ne 'Running') { return }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw 'The existing recovery task is finishing its current operation. Re-run this command shortly.'
}

if ($Action -eq 'Status') {
    Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue | Select-Object TaskName, State
    if (Test-Path -LiteralPath $statusPath) { Get-Content -LiteralPath $statusPath -Raw }
    return
}
if ($Action -eq 'RemoveLauncher') {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Stop-UnifiedRecovery
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($link in @($shortcutPath, $statusShortcutPath)) {
        if (Test-Path -LiteralPath $link -PathType Leaf) {
            $saved = $shell.CreateShortcut($link)
            if ($saved.Arguments.Contains($root + '\')) { Remove-Item -LiteralPath $link }
        }
    }
    Write-Output 'Unified launcher removed. Existing Prism, Context Viewer and account data were kept.'
    return
}

$nodePath = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$nodeVersionOutput = ((& $nodePath --version) | Out-String).Trim()
$nodeExit = $LASTEXITCODE
$nodeVersionMatch = [regex]::Match($nodeVersionOutput, '(?m)^\s*v(?<Version>\d+\.\d+\.\d+)\s*$')
if ($nodeExit -ne 0 -or -not $nodeVersionMatch.Success -or [version]$nodeVersionMatch.Groups['Version'].Value -lt [version]'22.4.0') {
    throw "Node.js 22.4 or newer is required. Detected '$nodeVersionOutput' (exit $nodeExit) at '$nodePath'."
}
if ($Action -eq 'Check') { Write-Output "Node.js $($nodeVersionMatch.Groups['Version'].Value)"; return }
# Stage the same runtime as Install without registering a task or touching a profile.
if ($Action -eq 'StageRuntime') { New-UnifiedRuntime; return }
$exe = (Get-Item -LiteralPath $AntigravityExe).FullName
if ([IO.Path]::GetFileName($exe) -ne 'Antigravity.exe') { throw 'Select Antigravity.exe, not Antigravity IDE.' }
$asar = Join-Path (Split-Path -Parent $exe) 'resources\app.asar'
if (-not (Test-Path -LiteralPath $asar -PathType Leaf)) { throw 'Antigravity resources\app.asar was not found.' }
[IO.Directory]::CreateDirectory($root) | Out-Null
$probeFile = Join-Path $root ('write-test-' + [guid]::NewGuid().ToString('N'))
try {
    & $nodePath -e 'const f=require(`node:fs`),p=process.argv[1];f.writeFileSync(p,`Prism recovery status write test`);f.renameSync(p,p+`.done`)' $probeFile
    if ($LASTEXITCODE -ne 0) { throw 'Node could not rename a file in the installation directory.' }
} catch {
    throw "Could not atomically write to '$root'. Choose another local directory with -InstallRoot. $($_.Exception.Message)"
} finally {
    foreach ($probe in @($probeFile, "$probeFile.done")) {
        if ([IO.File]::Exists($probe)) { Remove-Item -LiteralPath $probe }
    }
}

$theme = Join-Path $env:USERPROFILE '.gemini\config\plugins\obsidian-prism\plugin.json'
if (-not (Test-Path -LiteralPath $theme -PathType Leaf)) {
    if (-not $PrismSource) {
        $bundled = Join-Path $sourceRoot 'vendor\obsidian-prism-source.zip'
        if (Test-Path -LiteralPath $bundled -PathType Leaf) {
            $vendor = Join-Path $root ('prism-source-' + [guid]::NewGuid().ToString('N'))
            Expand-Archive -LiteralPath $bundled -DestinationPath $vendor
            $PrismSource = Join-Path $vendor 'obsidian-prism'
        } else {
            $PrismSource = Join-Path $sourceRoot 'vendor\obsidian-prism'
        }
    }
    $themeInstaller = Join-Path $PrismSource 'tools\install-plugin.cjs'
    if (-not (Test-Path -LiteralPath $themeInstaller -PathType Leaf)) {
        throw 'Install Obsidian Prism first, or supply a trusted matching Prism source tree with -PrismSource.'
    }
    & $nodePath $themeInstaller --install --defer-relaunch-prompt
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $theme -PathType Leaf)) {
        throw 'The upstream Prism installer did not complete.'
    }
}
$themeVersion = (Get-Content -LiteralPath $theme -Raw | ConvertFrom-Json).version

$runtime = New-UnifiedRuntime

$profilePath = Join-Path $env:APPDATA 'Antigravity'
$meterData = Join-Path $env:LOCALAPPDATA 'AntigravityContextMeter'
$configPath = Join-Path $runtime 'config.json'
[ordered]@{exe=$exe;asarPath=$asar;stateDir=$meterData;profile=$profilePath;statusPath=$statusPath} |
    ConvertTo-Json | Set-Content -LiteralPath $configPath -Encoding UTF8
$bridge = Join-Path $runtime 'hidden.vbs'
@'
Option Explicit
Dim cmd, i, shell
cmd = ""
For i = 0 To WScript.Arguments.Count - 1
  cmd = cmd & " " & Chr(34) & WScript.Arguments(i) & Chr(34)
Next
Set shell = CreateObject("WScript.Shell")
WScript.Quit shell.Run(Trim(cmd), 0, True)
'@ | Set-Content -LiteralPath $bridge -Encoding ASCII
$runner = Join-Path $runtime 'windows-unified.js'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$baseArgs = '//B //Nologo "' + $bridge + '" "' + $nodePath + '" "' + $runner + '" '
$configArg = ' "' + $configPath + '"'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$taskAction = New-ScheduledTaskAction -Execute $wscript -Argument ($baseArgs + 'watch' + $configArg)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Stop-UnifiedRecovery
Register-ScheduledTask -TaskName $taskName -Action $taskAction -Trigger $trigger -Principal $principal `
    -Settings $settings -Description 'Restores the Context Viewer patch after a compatible Antigravity update.' -Force | Out-Null
if (Test-Path -LiteralPath $stopRequest -PathType Leaf) { Remove-Item -LiteralPath $stopRequest }
Start-ScheduledTask -TaskName $taskName

$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($shortcutPath)
$link.TargetPath = $wscript
$link.Arguments = $baseArgs + 'launch' + $configArg
$link.WorkingDirectory = $runtime
$link.IconLocation = "$exe,0"
$link.Description = 'Open Antigravity with Obsidian Prism and Context Viewer'
$link.Save()
$statusLink = $shell.CreateShortcut($statusShortcutPath)
$statusLink.TargetPath = Join-Path $env:SystemRoot 'System32\notepad.exe'
$statusLink.Arguments = '"' + $statusPath + '"'
$statusLink.Save()

[pscustomobject]@{Theme=$themeVersion;Shortcut=$shortcutPath;RecoveryTask=$taskName;StatusFile=$statusPath}
