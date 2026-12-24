!macro NSIS_HOOK_POSTINSTALL
  CreateShortcut "$DESKTOP\ProfInst.lnk" "$INSTDIR\ProfInst.exe" 0 "$INSTDIR\ProfInst.exe" 0
  CreateDirectory "$SMPROGRAMS\ProfInst"
  CreateShortcut "$SMPROGRAMS\ProfInst\ProfInst.lnk" "$INSTDIR\ProfInst.exe" 0 "$INSTDIR\ProfInst.exe" 0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$DESKTOP\ProfInst.lnk"
  Delete "$SMPROGRAMS\ProfInst\ProfInst.lnk"
  RMDir "$SMPROGRAMS\ProfInst"
!macroend
