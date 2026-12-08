; Before uninstalling, hand Win+V back to Windows.
!macro NSIS_HOOK_PREUNINSTALL
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --release-winv'
!macroend

