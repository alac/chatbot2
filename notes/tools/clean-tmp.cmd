@echo off
rem Agent temp cleaner — thin wrapper so setup can whitelist one path.
node "%~dp0clean-tmp.mjs" %*