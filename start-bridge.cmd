@echo off
setlocal
cd /d "%~dp0"

if "%1"=="--rebuild" (
  shift
  call npm run build
  if errorlevel 1 goto :fail
)

if not exist "packages\server\dist\daemon.js" (
  echo Compilando shared e server pela primeira vez...
  call npm run build -w packages/shared
  if errorlevel 1 goto :fail
  call npm run build -w packages/server
  if errorlevel 1 goto :fail
)

node packages\server\dist\daemon.js %*
if errorlevel 1 goto :fail
goto :eof

:fail
echo.
echo [ERRO] Nao foi possivel subir o Gemini Local Bridge. Veja a mensagem acima.
pause
exit /b 1
