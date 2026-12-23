; 0.7.0 까지는 N-office 라는 이름이었다. 새 이름으로 설치한 뒤 옛 프로그램을 지운다.
; 노트와 기록은 두 이름이 같은 폴더(identifier)를 쓰므로 그대로 이어진다.
!macro NSIS_HOOK_POSTINSTALL
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\N-office" "InstallLocation"
  ${If} $R0 != ""
    StrCpy $R0 $R0 -1 1 ; 앞뒤 따옴표를 뗀다
    ${If} ${FileExists} "$R0\uninstall.exe"
      ExecWait '"$R0\uninstall.exe" /S _?=$R0'
      Delete "$R0\uninstall.exe"
      RMDir "$R0"
    ${EndIf}
  ${EndIf}
  ; 기본 앱으로 골라도 파일이 형식마다 제 아이콘으로 보이게 등록한다.
  ExecWait '"$INSTDIR\n-vkit.exe" --register'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\n-vkit.exe" --unregister'
  ${EndIf}
!macroend
