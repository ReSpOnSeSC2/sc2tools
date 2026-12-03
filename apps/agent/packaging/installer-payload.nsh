!include "LogicLib.nsh"

!ifndef APP_EXECUTABLE
  !define APP_EXECUTABLE "sc2tools-agent.exe"
!endif

Var PayloadMarker
Var PayloadWorkspace
Var PayloadFailure

; Hold the named handle until the setup process exits, including the Finish page.
Function LockAgentInstaller
    System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\SC2ToolsAgentInstaller") p.r0 ?e'
    Pop $1
    ${If} $0 == 0
    ${OrIf} $1 == 183 ; ERROR_ALREADY_EXISTS
        IfSilent +2
        MessageBox MB_OK|MB_ICONSTOP "SC2 Tools setup could not lock the installation. Close any other SC2 Tools setup window and try again."
        SetErrorLevel 2
        Abort
    ${EndIf}
FunctionEnd

Function StageAgentPayload
    StrCpy $PayloadFailure "SC2 Tools could not prepare its new files. Check the destination's free space and permissions, then run setup again."
    ClearErrors
    SetOutPath "$INSTDIR"
    IfErrors stage_unavailable
    ; Reserve a unique path on the installation volume. Directory renames then
    ; use a single volume even when the user installs outside LocalAppData.
    GetTempFileName $PayloadMarker "$INSTDIR"
    IfErrors stage_unavailable
    StrCpy $PayloadWorkspace "$PayloadMarker.payload"
    IfFileExists "$PayloadWorkspace" stage_reservation_failed
    CreateDirectory "$PayloadWorkspace"
    IfErrors stage_reservation_failed

    SetOverwrite try
    SetOutPath "$PayloadWorkspace\new"
    IfErrors stage_failed
    File "..\dist\sc2tools-agent\${APP_EXECUTABLE}"
    IfErrors stage_failed
    SetOutPath "$PayloadWorkspace\new\_internal"
    IfErrors stage_failed
    File /r "..\dist\sc2tools-agent\_internal\*.*"
    IfErrors stage_failed
    SetOverwrite on
    SetOutPath "$PayloadWorkspace\previous"
    IfErrors stage_failed
    SetOutPath "$INSTDIR"
    IfErrors stage_failed
    Return

stage_failed:
    Call CleanAgentPayload
    Goto stage_unavailable
stage_reservation_failed:
    Delete "$PayloadMarker"
stage_unavailable:
    Call FailAgentPayload
FunctionEnd

Function CommitAgentPayload
    StrCpy $PayloadFailure "SC2 Tools could not replace its runtime files. Quit SC2 Tools from the notification area and close programs using its installation files, then run setup again. If the files stay locked, restart Windows and retry."
    ClearErrors
    ; Remove the launch target first. Publish the new executable only when its
    ; entire runtime is in place. Never overlay the previous runtime tree.
    IfFileExists "$INSTDIR\${APP_EXECUTABLE}\*.*" swap_failed
    IfFileExists "$INSTDIR\${APP_EXECUTABLE}" 0 check_old_runtime
    Rename "$INSTDIR\${APP_EXECUTABLE}" "$PayloadWorkspace\previous\${APP_EXECUTABLE}"
    IfErrors swap_failed

check_old_runtime:
    IfFileExists "$INSTDIR\_internal" 0 publish_runtime
    IfFileExists "$INSTDIR\_internal\*.*" 0 restore_executable
    Rename "$INSTDIR\_internal" "$PayloadWorkspace\previous\_internal"
    IfErrors restore_executable

publish_runtime:
    Rename "$PayloadWorkspace\new\_internal" "$INSTDIR\_internal"
    IfErrors restore_runtime
    Rename "$PayloadWorkspace\new\${APP_EXECUTABLE}" "$INSTDIR\${APP_EXECUTABLE}"
    IfErrors take_back_new_runtime
    Call CleanAgentPayload
    Delete "$INSTDIR\SC2ToolsAgent-setup-error.log"
    ClearErrors
    Return

take_back_new_runtime:
    ClearErrors
    Rename "$INSTDIR\_internal" "$PayloadWorkspace\new\_internal"
    IfErrors rollback_failed
restore_runtime:
    ClearErrors
    IfFileExists "$PayloadWorkspace\previous\_internal" 0 restore_executable
    Rename "$PayloadWorkspace\previous\_internal" "$INSTDIR\_internal"
    IfErrors rollback_failed
restore_executable:
    ClearErrors
    IfFileExists "$PayloadWorkspace\previous\${APP_EXECUTABLE}" 0 swap_failed
    Rename "$PayloadWorkspace\previous\${APP_EXECUTABLE}" "$INSTDIR\${APP_EXECUTABLE}"
    IfErrors rollback_failed
swap_failed:
    Call CleanAgentPayload
    Call FailAgentPayload

rollback_failed:
    ; Preserve the backup and keep the old executable out of the live path
    ; when we cannot guarantee that its corresponding runtime is back.
    StrCpy $PayloadFailure "$PayloadFailure The previous files are available at $PayloadWorkspace\previous. Setup did not launch the agent."
    Call FailAgentPayload
FunctionEnd

Function CleanAgentPayload
    SetOutPath "$INSTDIR"
    Delete "$PayloadWorkspace\new\${APP_EXECUTABLE}"
    RMDir /r "$PayloadWorkspace\new\_internal"
    RMDir "$PayloadWorkspace\new"
    Delete "$PayloadWorkspace\previous\${APP_EXECUTABLE}"
    Push "$PayloadWorkspace\previous\_internal"
    Call RemovePreviousAgentRuntime
    RMDir "$PayloadWorkspace\previous"
    RMDir "$PayloadWorkspace"
    Delete "$PayloadMarker"
    IfFileExists "$PayloadWorkspace" 0 +2
    DetailPrint "Some setup files could not be removed from $PayloadWorkspace."
FunctionEnd

; An existing runtime might contain junctions. Remove the links themselves
; rather than allowing a recursive removal to follow them outside the bundle.
Function RemovePreviousAgentRuntime
    Exch $0
    Push $1
    Push $2
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
    ${If} $1 != -1
        IntOp $1 $1 & 0x400 ; FILE_ATTRIBUTE_REPARSE_POINT
        ${If} $1 == 0
            FindFirst $1 $2 "$0\*"
            ${DoWhile} $2 != ""
                ${If} $2 != "."
                ${AndIf} $2 != ".."
                    IfFileExists "$0\$2\*.*" 0 remove_file
                    Push "$0\$2"
                    Call RemovePreviousAgentRuntime
                    Goto next_entry
                remove_file:
                    Delete "$0\$2"
                ${EndIf}
            next_entry:
                FindNext $1 $2
            ${Loop}
            FindClose $1
        ${EndIf}
        RMDir "$0"
    ${EndIf}
    Pop $2
    Pop $1
    Pop $0
FunctionEnd

Function FailAgentPayload
    DetailPrint "$PayloadFailure"
    ; Silent updater runs have no Finish page. Leave an actionable diagnostic
    ; next to the installer-managed files and return a failure exit code.
    System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\SC2ToolsAgent-setup-error.log") i.r0'
    IntOp $1 $0 & 0x410 ; Reparse point or directory
    ${If} $0 == -1
    ${OrIf} $1 == 0
        FileOpen $0 "$INSTDIR\SC2ToolsAgent-setup-error.log" w
        ${If} $0 != ""
            FileWrite $0 "$PayloadFailure$\r$\n"
            FileClose $0
        ${EndIf}
    ${EndIf}
    IfSilent +2
    MessageBox MB_OK|MB_ICONSTOP "$PayloadFailure"
    SetErrorLevel 2
    Abort
FunctionEnd
