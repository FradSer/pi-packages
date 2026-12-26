---
"@fradser/pi-utils": patch
---

Avoid Unix socket startup errors on native Windows. The live-sessions command now explains the WSL requirement when invoked, and the client returns `unsupported_platform`. Unix transport permissions remain unchanged.
