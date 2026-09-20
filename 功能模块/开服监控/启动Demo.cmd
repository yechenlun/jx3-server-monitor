@echo off
rem 剑网三开服监控 Demo 启动器（双击即可运行）
rem 第一次运行前请先在本目录执行一次 npm install
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 剑网三开服监控 Demo ...
if not exist "node_modules\electron\dist\electron.exe" (
  echo.
  echo [提示] 未检测到 Electron 二进制，正在执行 npm install ...
  call npm install
  if errorlevel 1 goto fail
  if not exist "node_modules\electron\dist\electron.exe" (
    echo.
    echo [错误] Electron 二进制缺失，请参考 README.md 第七节手动解压缓存。
    pause
    exit /b 1
  )
)
call npm start
goto end

:fail
echo.
echo [错误] npm install 失败。
pause

:end
