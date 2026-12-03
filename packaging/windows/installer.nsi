; Garmin Connect MCP for Windows: per-user installer (no administrator rights, no UAC prompt).
;
; Built by packaging/windows/build.sh, which passes:
;   VERSION (1.2.3 or 1.2.3-beta.1)  VERSION4 (1.2.3.0)  ARCH (x64|arm64)
;   APP_DIR (published app + engine)  BOOTSTRAPPER (MicrosoftEdgeWebview2Setup.exe)  ICON  OUTFILE
;
; Installs to %LOCALAPPDATA%\Programs\GarminConnectMCP (no spaces: some AI apps start servers unquoted):
;   Garmin Connect MCP.exe, garmin-connect-mcp.exe (engine), install.json {"kind":"windows-setup"},
;   Uninstall.exe; Start menu shortcut; uninstall entry under HKCU.
;
; Switches:
;   /S           silent
;   /UPDATE      in-place update used by the app and `--background-update`: closes the app, replaces
;                the files and reopens the app only if its window was open (or as told below).
;   /RELAUNCH    reopen the app afterwards     /NORELAUNCH   do not reopen it
; The app holds the mutex Local\GarminConnectMCP.App while its window is open, and this installer holds
; Local\GarminConnectMCP.Setup while it runs (see apps/windows/.../AppIdentity).

Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 64

!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!include WinVer.nsh
!include x64.nsh

!ifndef VERSION
  !error "Define VERSION (use packaging/windows/build.sh)"
!endif
!ifndef VERSION4
  !error "Define VERSION4"
!endif
!ifndef ARCH
  !error "Define ARCH (x64 or arm64)"
!endif
!ifndef APP_DIR
  !error "Define APP_DIR"
!endif
!ifndef BOOTSTRAPPER
  !error "Define BOOTSTRAPPER"
!endif
!ifndef ICON
  !error "Define ICON"
!endif
!ifndef OUTFILE
  !define OUTFILE "Garmin-Connect-MCP-${VERSION}-windows-${ARCH}-setup.exe"
!endif

!define PRODUCT "Garmin Connect MCP"
!define PUBLISHER "Garmin Connect MCP contributors"
!define APP_EXE "Garmin Connect MCP.exe"
!define ENGINE_EXE "garmin-connect-mcp.exe"
!define INSTALL_FOLDER "GarminConnectMCP"
!define LOCAL_DATA_FOLDER "Garmin Connect MCP"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\GarminConnectMCP"
!define UI_MUTEX "Local\GarminConnectMCP.App"
!define SETUP_MUTEX "Local\GarminConnectMCP.Setup"
!define WEBVIEW2_CLIENT "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define HOMEPAGE "https://github.com/lkeld/garmin-connect-mcp"

Name "${PRODUCT}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\${INSTALL_FOLDER}"
BrandingText "${PRODUCT} ${VERSION}"
ShowInstDetails hide
ShowUninstDetails hide

VIProductVersion "${VERSION4}"
VIFileVersion "${VERSION4}"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "CompanyName" "${PUBLISHER}"
VIAddVersionKey "LegalCopyright" "MIT License"
VIAddVersionKey "FileDescription" "${PRODUCT} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

Var UpdateMode
Var Relaunch
Var AppWasOpen
Var SessionFilter

; ---------------------------------------------------------------------------------------------
; Pages (Modern UI 2)

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Install ${PRODUCT}"
!define MUI_WELCOMEPAGE_TEXT "${PRODUCT} brings your Garmin data to Claude and other AI apps.$\r$\n$\r$\nIt installs just for you, needs no administrator rights and keeps itself up to date.$\r$\n$\r$\nUnofficial app · not affiliated with Garmin."
!define MUI_FINISHPAGE_TITLE "${PRODUCT} is installed"
!define MUI_FINISHPAGE_TEXT "Open ${PRODUCT} to sign in to Garmin and connect your AI apps."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open ${PRODUCT}"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchApp
!define MUI_UNCONFIRMPAGE_TEXT_TOP "${PRODUCT} will be removed from this computer, and Garmin will be removed from your AI apps. Your Garmin account is not affected."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

; ---------------------------------------------------------------------------------------------
; Helpers shared by the installer and the uninstaller

; Only this Windows session's processes: other signed-in users' copies are not ours to wait for or close.
!macro SESSION_FILTER_FUNCTION PREFIX
Function ${PREFIX}SetSessionFilter
  StrCpy $SessionFilter ""
  System::Call 'kernel32::GetCurrentProcessId() i .r0'
  System::Call 'kernel32::ProcessIdToSessionId(i r0, *i .r1) i .r2'
  ${If} $2 <> 0
    StrCpy $SessionFilter '/FI "SESSION eq $1"'
  ${EndIf}
FunctionEnd
!macroend
!insertmacro SESSION_FILTER_FUNCTION ""
!insertmacro SESSION_FILTER_FUNCTION "un."

; One setup or uninstall at a time. The app checks this mutex before it starts an installer, so closing
; it from here never starts a pending update.
!macro SETUP_MUTEX_FUNCTION PREFIX
Function ${PREFIX}TakeSetupMutex
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "${SETUP_MUTEX}") p .r0 ?e'
  Pop $1
  ${If} $1 = 183
    MessageBox MB_OK|MB_ICONINFORMATION "${PRODUCT} Setup is already running." /SD IDOK
    SetErrorLevel 5
    Abort
  ${EndIf}
FunctionEnd
!macroend
!insertmacro SETUP_MUTEX_FUNCTION ""
!insertmacro SETUP_MUTEX_FUNCTION "un."

; $R9 = 1 when "Garmin Connect MCP.exe" is running. tasklist's CSV rows start with a quote; its
; "no tasks" message (localised) does not.
!macro IS_APP_RUNNING_FUNCTION PREFIX
Function ${PREFIX}IsAppRunning
  nsExec::ExecToStack '"$SYSDIR\tasklist.exe" /FI "IMAGENAME eq ${APP_EXE}" $SessionFilter /FO CSV /NH'
  Pop $R8
  Pop $R7
  StrCpy $R7 $R7 1
  ${If} $R7 == '"'
    StrCpy $R9 1
  ${Else}
    StrCpy $R9 0
  ${EndIf}
FunctionEnd
!macroend
!insertmacro IS_APP_RUNNING_FUNCTION ""
!insertmacro IS_APP_RUNNING_FUNCTION "un."

; Ask the app to close (WM_CLOSE), wait up to 10 s, then end it (and its web view processes).
!macro CLOSE_APP_FUNCTION PREFIX
Function ${PREFIX}CloseApp
  Call ${PREFIX}IsAppRunning
  ${If} $R9 = 0
    Return
  ${EndIf}
  DetailPrint "Closing ${PRODUCT}…"
  nsExec::Exec '"$SYSDIR\taskkill.exe" /IM "${APP_EXE}" $SessionFilter'
  Pop $R0
  StrCpy $R1 0
  ${Do}
    Sleep 250
    Call ${PREFIX}IsAppRunning
    ${If} $R9 = 0
      Return
    ${EndIf}
    IntOp $R1 $R1 + 1
  ${LoopUntil} $R1 >= 40
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXE}" $SessionFilter'
  Pop $R0
  StrCpy $R1 0
  ${Do}
    Sleep 250
    Call ${PREFIX}IsAppRunning
    ${If} $R9 = 0
      Return
    ${EndIf}
    IntOp $R1 $R1 + 1
  ${LoopUntil} $R1 >= 20
FunctionEnd
!macroend
!insertmacro CLOSE_APP_FUNCTION ""
!insertmacro CLOSE_APP_FUNCTION "un."

; ---------------------------------------------------------------------------------------------
; Installer

Function .onInit
  SetShellVarContext current
  ; Always the fixed per-user folder (also ignores /D=, so no other folder is ever emptied).
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${INSTALL_FOLDER}"

  Call TakeSetupMutex
  Call SetSessionFilter

  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "${PRODUCT} needs Windows 10 or Windows 11." /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
!if "${ARCH}" == "arm64"
  ${IfNot} ${IsNativeARM64}
    MessageBox MB_OK|MB_ICONSTOP "This installer is for Windows on Arm. Download the x64 version of ${PRODUCT} for this PC." /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
!else
  ${IfNot} ${RunningX64}
  ${AndIfNot} ${IsNativeARM64}
    MessageBox MB_OK|MB_ICONSTOP "${PRODUCT} needs 64-bit Windows." /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
!endif

  StrCpy $UpdateMode 0
  StrCpy $Relaunch ""
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/NORELAUNCH" $R1
  ${IfNot} ${Errors}
    StrCpy $Relaunch 0
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/RELAUNCH" $R1
  ${IfNot} ${Errors}
    StrCpy $Relaunch 1
  ${EndIf}
FunctionEnd

; $AppWasOpen = 1 when the app's window is open (it holds the UI mutex).
Function DetectOpenApp
  StrCpy $AppWasOpen 0
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "${UI_MUTEX}") p .r0'
  ${If} $0 <> 0
    StrCpy $AppWasOpen 1
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
FunctionEnd

; Removes the previous version's files. An engine that an AI app is still running cannot be deleted,
; but Windows allows renaming it: it keeps serving that AI app and is cleaned up later (by the app or
; the next update). Folders (for example runtimes\) are removed.
Function ClearInstallDir
  FindFirst $0 $1 "$INSTDIR\*.*"
  ${DoWhile} $1 != ""
    ${If} $1 != "."
    ${AndIf} $1 != ".."
      ${If} ${FileExists} "$INSTDIR\$1\*.*"
        RMDir /r "$INSTDIR\$1"
      ${Else}
        Delete "$INSTDIR\$1"
        StrCpy $2 $1 "" -4
        ${If} ${FileExists} "$INSTDIR\$1"
        ${AndIf} $2 != ".old"
          System::Call 'kernel32::GetTickCount() i .r3'
          Rename "$INSTDIR\$1" "$INSTDIR\$1.$3.old"
          DetailPrint "$1 is in use by an AI app; it keeps running until that app restarts."
        ${EndIf}
      ${EndIf}
    ${EndIf}
    FindNext $0 $1
  ${Loop}
  FindClose $0
FunctionEnd

; Microsoft Edge WebView2 (Evergreen) hosts Garmin's sign-in page. Installed per user when missing.
Function EnsureWebView2
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_CLIENT}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKCU "Software\Microsoft\EdgeUpdate\Clients\${WEBVIEW2_CLIENT}" "pv"
  ${EndIf}
  ${If} $0 != ""
  ${AndIf} $0 != "0.0.0.0"
    DetailPrint "Microsoft Edge WebView2 $0 is installed."
    Return
  ${EndIf}
  DetailPrint "Installing Microsoft Edge WebView2…"
  InitPluginsDir
  File "/oname=$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" "${BOOTSTRAPPER}"
  ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" /silent /install' $1
  ${If} $1 = 0
    DetailPrint "Microsoft Edge WebView2 installed."
  ${Else}
    ; Not fatal: the app explains how to get it, and email sign-in works without it.
    DetailPrint "Microsoft Edge WebView2 could not be installed now (code $1)."
  ${EndIf}
FunctionEnd

Function LaunchApp
  Exec '"$INSTDIR\${APP_EXE}"'
FunctionEnd

Section "Install"
  SetShellVarContext current
  Call DetectOpenApp
  ${If} $Relaunch == ""
    StrCpy $Relaunch $AppWasOpen
  ${EndIf}
  Call CloseApp

  CreateDirectory "$INSTDIR"
  Call ClearInstallDir
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${APP_DIR}\*.*"

  ; Tells the engine how it was installed, so updates use this installer.
  FileOpen $0 "$INSTDIR\install.json" w
  FileWrite $0 '{"kind":"windows-setup"}$\r$\n'
  FileClose $0

  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "Bring your Garmin data to your AI"

  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${APP_EXE},0"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "URLInfoAbout" "${HOMEPAGE}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "HelpLink" "${HOMEPAGE}#readme"
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "EstimatedSize" "$0"

  Call EnsureWebView2

  ; Background agent: a per-user scheduled task running the keep-alive at logon and hourly (no console
  ; window). The app creates it, unless the person switched it off in the app.
  nsExec::Exec /TIMEOUT=60000 '"$INSTDIR\${APP_EXE}" --register-background-agent'
  Pop $0

  ; Silent installs (updates) reopen the app only if it was open, unless told otherwise.
  ${If} ${Silent}
  ${AndIf} $Relaunch = 1
    ${If} $UpdateMode = 1
      Exec '"$INSTDIR\${APP_EXE}" --after-update'
    ${Else}
      Exec '"$INSTDIR\${APP_EXE}"'
    ${EndIf}
  ${EndIf}
SectionEnd

; ---------------------------------------------------------------------------------------------
; Uninstaller

Function un.onInit
  SetShellVarContext current
  Call un.TakeSetupMutex
  Call un.SetSessionFilter
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  Call un.CloseApp

  ; Remove the background agent (scheduled task).
  ${If} ${FileExists} "$INSTDIR\${APP_EXE}"
    nsExec::Exec /TIMEOUT=60000 '"$INSTDIR\${APP_EXE}" --unregister-background-agent'
    Pop $0
  ${EndIf}

  ; Take Garmin out of every AI app while the engine is still here.
  ${If} ${FileExists} "$INSTDIR\${ENGINE_EXE}"
    DetailPrint "Removing Garmin from your AI apps…"
    nsExec::ExecToLog /TIMEOUT=120000 '"$INSTDIR\${ENGINE_EXE}" disconnect all'
    Pop $0
  ${EndIf}

  ; AI apps may still be running the engine; stop it so its files can be removed.
  nsExec::Exec '"$SYSDIR\taskkill.exe" /F /IM "${ENGINE_EXE}" $SessionFilter'
  Pop $0
  Sleep 500

  Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"

  ; Only ever remove our own folder.
  ${GetFileName} "$INSTDIR" $0
  ${If} $0 == "${INSTALL_FOLDER}"
    RMDir /r "$INSTDIR"
  ${EndIf}
  ; The app's own data: logs, app state and the sign-in web view (Garmin's "trust this browser" cookie).
  ; Engine settings in %APPDATA%\Garmin Connect MCP are kept, like most apps keep user data.
  RMDir /r "$LOCALAPPDATA\${LOCAL_DATA_FOLDER}"
SectionEnd
