; 설치 창에서 고르는 파일 종류: (비트, 이름, 대표 확장자, 보일 이름, 창 안의 세로 자리). 비트와 이름은 src/assoc.rs 의 KINDS 와 같다.
!macro NVKIT_EACH_KIND DO
  !insertmacro ${DO} 1 pdf pdf "PDF" "PDF (.pdf)" 30u
  !insertmacro ${DO} 2 hwp hwp "한글" "한글 (.hwp, .hwpx)" 43u
  !insertmacro ${DO} 4 show show "한쇼" "한쇼 (.show)" 56u
  !insertmacro ${DO} 8 pptx pptx "PowerPoint" "PowerPoint (.pptx)" 69u
  !insertmacro ${DO} 16 docx docx "Word" "Word (.docx)" 82u
  !insertmacro ${DO} 32 xlsx xlsx "Excel" "Excel (.xlsx, .xlsm)" 95u
  !insertmacro ${DO} 64 photo jpg "사진" "사진 (JPG, PNG, GIF 등)" 108u
!macroend

Var KindsBefore ; 전에 고른 종류 "pdf hwp show", 처음이면 빈칸
Var KindsPicked ; 이번에 고른 종류의 비트
Var KindsText
Var KindsBlocked ; 다른 기본 앱이 정해져 있어 프로그램이 바꾸지 못하는 종류의 비트
Var KindsTold ; 그 가운데 Windows 가 다시 묻지 않아 Windows 설정에서 바꿔야 하는 종류의 비트

!macro KIND_KEPT BIT KIND EXT NAME LABEL TOP
  ReadRegStr $R1 HKCU "Software\Classes\.${EXT}" ""
  ${If} $R1 == "NVkit.${EXT}"
    StrCpy $KindsBefore "$KindsBefore ${KIND}"
  ${EndIf}
!macroend

; 새 판을 설치하면서 옛 판을 먼저 지우면 고른 것도 지워지므로 창이 뜰 때 읽어 둔다.
; 그사이 다른 프로그램이 가져간 종류는 되찾지 않는다.
!define MUI_CUSTOMFUNCTION_GUIINIT RememberKinds
Function RememberKinds
  ReadRegStr $R0 HKCU "Software\N-Vkit" "DefaultKinds"
  ${If} $R0 != ""
    StrCpy $KindsBefore "-"
    !insertmacro NVKIT_EACH_KIND KIND_KEPT
  ${EndIf}
FunctionEnd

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
  ${If} $KindsBefore != ""
    ExecWait '"$INSTDIR\n-vkit.exe" --defaults $KindsBefore'
  ${EndIf}
!macroend

!macro KIND_VAR BIT KIND EXT NAME LABEL TOP
  Var Kind_${KIND}
!macroend
!insertmacro NVKIT_EACH_KIND KIND_VAR

!macro KIND_BOX BIT KIND EXT NAME LABEL TOP
  StrCpy $R2 "${LABEL}"
  IntOp $R1 $KindsBlocked & ${BIT}
  IntOp $R3 $KindsTold & ${BIT}
  ${If} $R3 <> 0
    StrCpy $R2 "$R2 - Windows 설정에서 바꿔야 함"
  ${ElseIf} $R1 <> 0
    StrCpy $R2 "$R2 - Windows가 한 번 더 물음"
  ${EndIf}
  ${NSD_CreateCheckbox} 8u ${TOP} 90% 11u "$R2"
  Pop $Kind_${KIND}
  IntOp $R1 $KindsPicked & ${BIT}
  ${If} $R1 <> 0
    ${NSD_Check} $Kind_${KIND}
  ${EndIf}
!macroend

!macro KIND_READ BIT KIND EXT NAME LABEL TOP
  ${NSD_GetState} $Kind_${KIND} $R1
  ${If} $R1 = ${BST_CHECKED}
    IntOp $KindsPicked $KindsPicked | ${BIT}
    StrCpy $KindsText "$KindsText ${KIND}"
  ${EndIf}
!macroend

!macro KIND_NAME BIT KIND EXT NAME LABEL TOP
  IntOp $R1 $R0 & ${BIT}
  ${If} $R1 <> 0
    ${If} $KindsText != ""
      StrCpy $KindsText "$KindsText, "
    ${EndIf}
    StrCpy $KindsText "$KindsText${NAME}"
  ${EndIf}
!macroend

; 고른 것을 적용하고, 아직 고른 대로 되지 않은 종류의 비트를 $R0 에 담는다.
!macro KINDS_APPLY
  ClearErrors
  ExecWait '"$INSTDIR\n-vkit.exe" --defaults $KindsText' $R0
  ${If} ${Errors}
  ${OrIf} $R0 > 127
  ${OrIf} $R0 < 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "기본 앱을 정하지 못했습니다. 설치는 끝났으니, N-Vkit의 설정에서 다시 해 주세요."
    Return
  ${EndIf}
!macroend

; 파일을 다 옮긴 뒤 마지막 화면 앞에 넣는다. 고른 것을 방금 설치한 프로그램이 바로 적용한다.
; 자동 업데이트(/P)와 조용한 설치(/S)에서는 보이지 않고, 전에 고른 것이 그대로 남는다.
!macro NSIS_HOOK_PREFINISHPAGE
  Page custom PageKinds PageLeaveKinds

  Function PageKinds
    ${If} $PassiveMode = 1
      Abort
    ${EndIf}
    ; 뒤로 갔다 오면 방금 고른 것을 그대로 보인다.
    ${If} $KindsPicked == ""
      ClearErrors
      ExecWait '"$INSTDIR\n-vkit.exe" --kinds $KindsBefore' $KindsPicked
      ${If} ${Errors}
      ${OrIf} $KindsPicked > 127
      ${OrIf} $KindsPicked < 0
        StrCpy $KindsPicked 7
      ${EndIf}
    ${EndIf}
    ClearErrors
    ExecWait '"$INSTDIR\n-vkit.exe" --blocked' $KindsBlocked
    ${If} ${Errors}
    ${OrIf} $KindsBlocked > 127
    ${OrIf} $KindsBlocked < 0
      StrCpy $KindsBlocked 0
    ${EndIf}
    ClearErrors
    ExecWait '"$INSTDIR\n-vkit.exe" --told' $KindsTold
    ${If} ${Errors}
    ${OrIf} $KindsTold > 127
    ${OrIf} $KindsTold < 0
      StrCpy $KindsTold 0
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "기본 앱으로 쓸 파일 고르기" "두 번 눌렀을 때 N-Vkit로 열 파일 종류를 골라 주세요."
    nsDialogs::Create 1018
    Pop $R0
    ${If} $R0 == error
      Abort
    ${EndIf}
    ${If} $KindsBlocked = 0
      StrCpy $R0 "고르지 않은 종류는 지금 쓰는 프로그램으로 계속 열리고, 파일 아이콘은 종류마다 그대로 보입니다. 나중에 N-Vkit의 설정에서도 바꿀 수 있습니다."
    ${ElseIf} $KindsBlocked = $KindsTold
      StrCpy $R0 "이미 다른 앱이 정해진 종류는 Windows 설정에서만 바꿀 수 있습니다. 골라 두면 [다음]을 누른 뒤 설정 화면을 열어 드립니다. 나머지는 바로 적용됩니다."
    ${Else}
      StrCpy $R0 "이미 다른 앱이 정해진 종류는 Windows가 본인이 맞는지 한 번 더 묻습니다. [다음]을 누른 뒤 창이 뜨면 N-Vkit를 고르고 [항상]을 눌러 주세요. 나머지는 바로 적용됩니다."
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 26u "$R0"
    Pop $R0
    !insertmacro NVKIT_EACH_KIND KIND_BOX
    nsDialogs::Show
  FunctionEnd

  Function PageLeaveKinds
    StrCpy $KindsPicked 0
    StrCpy $KindsText ""
    !insertmacro NVKIT_EACH_KIND KIND_READ
    ${If} $KindsText == ""
      StrCpy $KindsText "-"
    ${EndIf}
    !insertmacro KINDS_APPLY
    ; 막힌 종류는 다시 물어보지 않고 바로 Windows 의 "앱 선택" 창을 띄운다.
    ${If} $R0 <> 0
    ${AndIf} $KindsText != "-"
      ExecWait '"$INSTDIR\n-vkit.exe" --ask $KindsText'
      !insertmacro KINDS_APPLY
    ${EndIf}
    ${If} $R0 <> 0
      StrCpy $KindsText ""
      !insertmacro NVKIT_EACH_KIND KIND_NAME
      MessageBox MB_YESNO|MB_ICONINFORMATION "아직 고른 대로 되지 않은 파일이 있습니다.$\n$\n$KindsText$\n$\n이 파일의 기본 앱은 Windows 설정에서만 바꿀 수 있습니다. 설정 화면을 열면 목록에서 확장자를 누르고 원하는 앱을 골라 주세요.$\n$\n지금 열까요?" IDNO later
      ExecShell "open" "ms-settings:defaultapps?registeredAppUser=N-Vkit"
      later:
    ${EndIf}
  FunctionEnd
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\n-vkit.exe" --unregister'
  ${EndIf}
!macroend
