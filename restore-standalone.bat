@echo off
setlocal EnableExtensions

set "VERSION=0.9.7"
set "PACKAGE=antigravity-context-viewer_0.9.7_windows_amd64.zip"
set "SHA256=6b335d27dc7121a52a63ae7fc715e39ec2de49ae1ef09f7cdf14690512286419"
set "DOWNLOAD=%USERPROFILE%Downloads"
set "ZIP=%DOWNLOAD%%PACKAGE%"
set "DIR=%DOWNLOAD%antigravity-context-viewer-0.9.7"
set "URL=https://github.com/jacywallny/antigravity-context-viewer-prism/releases/download/v0.9.7/%PACKAGE%"

echo.
echo Antigravity Context Viewer %VERSION% standalone recovery
echo This script does not switch accounts or close Antigravity.
echo.

if not exist "%DOWNLOAD%" mkdir "%DOWNLOAD%"

if not exist "%ZIP%" (
  echo Downloading %PACKAGE% ...
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; Invoke-WebRequest -UseBasicParsing -Uri '%URL%' -OutFile '%ZIP%'"
  if errorlevel 1 goto :fail
)

for /f "skip=1 tokens=1" %%H in ('certutil -hashfile "%ZIP%" SHA256 ^| findstr /r /v "^$ ^CertUtil"') do if not defined HASH set "HASH=%%H"
if /I not "%HASH%"=="%SHA256%" (
  echo ERROR: SHA-256 mismatch.
  echo Expected: %SHA256%
  echo Actual:   %HASH%
  goto :fail
)
echo Package checksum OK.

if not exist "%DIR%" mkdir "%DIR%"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath '%ZIP%' -DestinationPath '%DIR%' -Force"
if errorlevel 1 goto :fail

pushd "%DIR%"
where node.exe >nul 2>&1
if errorlevel 1 (
  echo ERROR: Node.js was not found. Install Node.js 22 or newer, then run this file again.
  popd
  goto :fail
)

echo.
echo Running environment check...
node cli.js check
if errorlevel 1 (
  echo Environment check failed. No changes were made by this script after the check.
  popd
  goto :fail
)

echo.
echo Save your work and fully close Antigravity now.
pause

echo Reinstalling the plugin backend and recovering the host...
node cli.js install --disk-only
if errorlevel 1 goto :fail_in_dir

echo.
echo Final status:
node cli.js status
set "RC=%ERRORLEVEL%"
popd
echo.
if "%RC%"=="0" (
  echo Recovery finished. Start Antigravity normally. Do not click account switching until the status is confirmed.
) else (
  echo Recovery finished with status code %RC%.
)
pause
exit /b %RC%

:fail_in_dir
popd
:fail
echo.
echo Recovery did not complete. No account switch was requested.
pause
exit /b 1
