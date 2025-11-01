@echo off
REM GCE VM SSH Wrapper for Windows
REM This script ensures a GCE VM is running before attempting SSH connection
REM Usage: gcevm-ssh-wrapper.bat <full-hostname>
REM Where hostname format is: <vm-name>.<zone>.<project-id>

setlocal enabledelayedexpansion

set FULL_HOST=%1

if "%FULL_HOST%"=="" goto usage

REM Parse the hostname format: <vm-name>.<zone>.<project-id>
REM Split by dots and handle project IDs that may contain dots
for /f "tokens=1,2,* delims=." %%a in ("%FULL_HOST%") do (
    set VM_NAME=%%a
    set ZONE=%%b
    set PROJECT=%%c
)

if "%VM_NAME%"=="" goto invalid_format
if "%ZONE%"=="" goto invalid_format
if "%PROJECT%"=="" goto invalid_format

echo Checking if VM %VM_NAME% is running... >&2

REM Get instance status
for /f "delims=" %%i in ('gcloud compute instances describe "%VM_NAME%" --zone="%ZONE%" --project="%PROJECT%" --format="value(status)" 2^>nul') do set STATUS=%%i

if "%STATUS%"=="" (
    echo ERROR: VM %VM_NAME% not found in zone %ZONE% >&2
    exit /b 1
)

if "%STATUS%"=="RUNNING" (
    echo VM %VM_NAME% is already running >&2
    exit /b 0
)

echo VM %VM_NAME% is %STATUS%. Starting... >&2

REM Start the instance
gcloud compute instances start "%VM_NAME%" --zone="%ZONE%" --project="%PROJECT%" 2>&1

if errorlevel 1 (
    echo ERROR: Failed to start VM %VM_NAME% >&2
    exit /b 1
)

REM Wait for VM to be RUNNING
echo Waiting for VM to be ready... >&2
set MAX_ATTEMPTS=60
set ATTEMPT=0

:wait_loop
if %ATTEMPT% geq %MAX_ATTEMPTS% goto timeout

for /f "delims=" %%i in ('gcloud compute instances describe "%VM_NAME%" --zone="%ZONE%" --project="%PROJECT%" --format="value(status)" 2^>nul') do set STATUS=%%i

if "%STATUS%"=="RUNNING" (
    echo VM %VM_NAME% is now running! >&2
    REM Wait additional time for SSH to be ready
    timeout /t 30 /nobreak >nul
    exit /b 0
)

timeout /t 5 /nobreak >nul
set /a ATTEMPT+=1
goto wait_loop

:timeout
echo ERROR: Timeout waiting for VM %VM_NAME% to start >&2
exit /b 1

:invalid_format
echo ERROR: Invalid hostname format. Expected: ^<vm-name^>.^<zone^>.^<project-id^> >&2
echo Received: %FULL_HOST% >&2
exit /b 1

:usage
echo Usage: %0 ^<vm-name^>.^<zone^>.^<project-id^> >&2
exit /b 1
