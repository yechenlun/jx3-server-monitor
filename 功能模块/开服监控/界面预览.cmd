@echo off
rem 界面预览（纯 HTML 模式）
rem 直接用系统默认浏览器打开界面文件，不经过任何本机端口 / HTTP 服务，
rem 因此不会被"不允许访问本机或内部地址"之类的安全策略拦截。
chcp 65001 >nul
cd /d "%~dp0"
start "" "%~dp0src\renderer\index.html"
