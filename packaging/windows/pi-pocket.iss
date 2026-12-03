; Pi Pocket's Windows installer (Inno Setup), for the current user only, without admin rights. It installs a portable
; Node.js in {app}\node and the pi-pocket package in a private npm prefix, {app}\app, which the user owns, so in-app
; updates work (a newer package that the app updated to stays), the desktop app, and pi-pocket.cmd.
; build.ps1 compiles it with NodeDir, DesktopDir, AppDir and WebView2RuntimeDir for a full Setup.

#ifndef AppVersion
  #error Define AppVersion, such as /DAppVersion=0.30.0
#endif
#ifndef DesktopDir
  #error Define DesktopDir, the folder of the compiled Pi Pocket.exe
#endif
#ifndef DesktopUpdate
  #ifndef NodeDir
    #error Define NodeDir, the folder of the unpacked Node.js zip
  #endif
  #ifndef AppDir
    #error Define AppDir, the npm prefix with the pi-pocket package that bundle-app.mjs made
  #endif
  #ifndef WebView2RuntimeDir
    #error Define WebView2RuntimeDir, the folder of the Microsoft Evergreen Standalone installers
  #endif
#endif
#ifndef OutputDir
  #define OutputDir "out"
#endif

[Setup]
AppId={{6D3A0E52-7C1B-4F7E-9B8E-2A4C5D9F1E37}
AppName=Pi Pocket
AppVersion={#AppVersion}
AppVerName=Pi Pocket {#AppVersion}
AppPublisher=Tanner Middleton
AppPublisherURL=https://tannermidd.github.io/pi-pocket/
AppSupportURL=https://github.com/TannerMidd/pi-pocket/issues
AppUpdatesURL=https://github.com/TannerMidd/pi-pocket/releases
DefaultDirName={localappdata}\Pi Pocket
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=no
PrivilegesRequired=lowest
ChangesAssociations=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir={#OutputDir}
#ifdef DesktopUpdate
OutputBaseFilename=Pi-Pocket-Desktop-Update-{#AppVersion}
AppMutex=Local\Pi Pocket desktop app
Uninstallable=no
CreateUninstallRegKey=no
#else
OutputBaseFilename=Pi-Pocket-Setup-{#AppVersion}
; Startup may have changed in the app or Windows since Setup last ran.
UsePreviousTasks=no
#endif
SetupIconFile=..\desktop\icons\pi-pocket.ico
UninstallDisplayIcon={app}\Pi Pocket.exe
UninstallDisplayName=Pi Pocket
LicenseFile=..\..\LICENSE
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; Setup stops a running Pi Pocket itself (StopPiPocket below), with the user's yes.
CloseApplications=no
#ifdef Sign
SignTool=signtool
SignedUninstaller=yes
#endif

#ifndef DesktopUpdate
[Tasks]
Name: startup; Description: "Start Pi Pocket when I sign in to Windows"; Flags: unchecked

[InstallDelete]
Type: files; Name: "{autostartup}\Pi Pocket.lnk"; Check: RemoveStartupShortcut
; An older Node.js must not leave files behind in the new one.
Type: filesandordirs; Name: "{app}\node"
; The package goes in whole, unless a newer one that the app updated to stays. An install that stops after this leaves
; no package, never an older one: the app then says to run Setup again.
Type: filesandordirs; Name: "{app}\app"; Check: ReplaceApp
Type: files; Name: "{app}\install-app.mjs"
Type: files; Name: "{app}\install.log"
#endif

[Files]
#ifndef DesktopUpdate
; Extract only the native, already compressed redist into {tmp}, and only if the Runtime is missing.
Source: "{#WebView2RuntimeDir}\MicrosoftEdgeWebView2RuntimeInstallerX64.exe"; Flags: dontcopy nocompression
Source: "{#WebView2RuntimeDir}\MicrosoftEdgeWebView2RuntimeInstallerARM64.exe"; Flags: dontcopy nocompression
Source: "{#NodeDir}\*"; DestDir: "{app}\node"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#AppDir}\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs createallsubdirs; Check: ReplaceApp
#endif
Source: "{#DesktopDir}\Pi Pocket.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#DesktopDir}\runner-host.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#DesktopDir}\Microsoft.Web.WebView2.Core.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#DesktopDir}\Microsoft.Web.WebView2.WinForms.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#DesktopDir}\WebView2Loader.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#DesktopDir}\WebView2-License.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#DesktopDir}\desktop-assets\*"; DestDir: "{app}\desktop-assets"; Flags: ignoreversion recursesubdirs createallsubdirs
; The windows and the console shortcut use the same artwork as the executable.
Source: "..\desktop\icons\pi-pocket.ico"; DestDir: "{app}"; Flags: ignoreversion
#ifndef DesktopUpdate
Source: "pi-pocket.cmd"; DestDir: "{app}"; Flags: ignoreversion
Source: "stop-pi-pocket.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Pi Pocket"; Filename: "{app}\Pi Pocket.exe"; WorkingDir: "{%USERPROFILE}"; Comment: "Open Pi Pocket"; AppUserModelID: "PiPocket.Desktop"; AppUserModelToastActivatorCLSID: "3482E279-4BAB-4932-BF9D-CE95126FE324"
Name: "{autoprograms}\Pi Pocket (console)"; Filename: "{app}\pi-pocket.cmd"; WorkingDir: "{%USERPROFILE}"; IconFilename: "{app}\pi-pocket.ico"; Comment: "Start Pi Pocket in a console window, to choose how other devices reach it"
Name: "{autostartup}\Pi Pocket"; Filename: "{app}\Pi Pocket.exe"; Parameters: "--login"; WorkingDir: "{%USERPROFILE}"; Check: InstallStartupShortcut

[Registry]
; Selecting startup also enables a shortcut that Windows previously disabled.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder"; ValueType: none; ValueName: "Pi Pocket.lnk"; Flags: deletevalue; Check: InstallStartupShortcut
; Shell activation and the URL association both belong to this user, not to an administrator's machine.
Root: HKCU; Subkey: "Software\Classes\CLSID\{{3482E279-4BAB-4932-BF9D-CE95126FE324}\LocalServer32"; ValueType: string; ValueData: """{app}\Pi Pocket.exe"" --toast-server"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\CLSID\{{3482E279-4BAB-4932-BF9D-CE95126FE324}"; Flags: uninsdeletekeyifempty
Root: HKCU; Subkey: "Software\Classes\PiPocket.Desktop.URL"; ValueType: string; ValueData: "Pi Pocket Desktop link"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\PiPocket.Desktop.URL"; ValueType: string; ValueName: "URL Protocol"; ValueData: ""
Root: HKCU; Subkey: "Software\Classes\PiPocket.Desktop.URL\shell\open\command"; ValueType: string; ValueData: """{app}\Pi Pocket.exe"" ""%1"""
Root: HKCU; Subkey: "Software\PiPocket.Desktop\Capabilities"; ValueType: string; ValueName: "ApplicationName"; ValueData: "Pi Pocket Desktop"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\PiPocket.Desktop\Capabilities"; ValueType: string; ValueName: "ApplicationDescription"; ValueData: "Open Pi Pocket in a native window"
Root: HKCU; Subkey: "Software\PiPocket.Desktop\Capabilities\URLAssociations"; ValueType: string; ValueName: "pi-pocket"; ValueData: "PiPocket.Desktop.URL"
Root: HKCU; Subkey: "Software\RegisteredApplications"; ValueType: string; ValueName: "PiPocket.Desktop"; ValueData: "Software\PiPocket.Desktop\Capabilities"; Flags: uninsdeletevalue

[Run]
Filename: "{app}\Pi Pocket.exe"; WorkingDir: "{%USERPROFILE}"; Description: "Open Pi Pocket now"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
; In-app updates change the package, and npm made the cache, so Inno Setup does not know all their files.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\npm-cache"
Type: filesandordirs; Name: "{app}\node"
Type: files; Name: "{app}\install.log"
Type: files; Name: "{app}\launcher.log"
Type: files; Name: "{app}\launcher.old.log"
Type: files; Name: "{app}\window-bounds.txt"
Type: files; Name: "{app}\desktop-upgrade.txt"
Type: filesandordirs; Name: "{localappdata}\Pi Pocket\desktop"
Type: files; Name: "{autostartup}\Pi Pocket.lnk"
Type: filesandordirs; Name: "{localappdata}\Pi Pocket\WebView2 profile"
; Also remove the separate profile that older installs and the missing-Runtime fallback use.
Type: filesandordirs; Name: "{app}\Edge profile"
Type: filesandordirs; Name: "{app}\desktop-update-cache"
Type: dirifempty; Name: "{app}"
Type: dirifempty; Name: "{localappdata}\Pi Pocket"
#endif

[Code]
#ifdef DesktopUpdate
{ The update cannot install a runtime, change startup shortcuts, or stop Pi Pocket. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not FileExists(ExpandConstant('{app}\Pi Pocket.exe')) or
    not FileExists(ExpandConstant('{app}\app\setup-finished.txt')) then
    Result := 'This desktop update needs an existing Pi Pocket install.';
end;
#else
const
  { Microsoft's documented Evergreen Runtime registration uses the 32-bit registry view, independent of Setup's bitness. }
  WebView2Client = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

var
  KeepApp: Boolean;
  UpgradingDesktop: Boolean;
  LegacyStartup: Boolean;
  StartupDefaultShown: Boolean;
  InstallStartup: Boolean;

function NextPart(var Text: String): String;
var
  Dot: Integer;
begin
  Dot := Pos('.', Text);
  if Dot = 0 then
  begin
    Result := Text;
    Text := '';
  end
  else
  begin
    Result := Copy(Text, 1, Dot - 1);
    Delete(Text, 1, Dot);
  end;
end;

function IsDigits(const Text: String): Boolean;
var
  Index: Integer;
begin
  Result := Text <> '';
  for Index := 1 to Length(Text) do
    if (Text[Index] < '0') or (Text[Index] > '9') then
      Result := False;
end;

function SignOf(Value: Int64): Integer;
begin
  if Value < 0 then
    Result := -1
  else if Value > 0 then
    Result := 1
  else
    Result := 0;
end;

{ Same order as CompareVersions in PiPocket.cs. }
function CompareVersions(A, B: String): Integer;
var
  PreA, PreB, X, Y: String;
  Index, At: Integer;
begin
  At := Pos('+', A);
  if At > 0 then
    A := Copy(A, 1, At - 1);
  At := Pos('+', B);
  if At > 0 then
    B := Copy(B, 1, At - 1);
  PreA := '';
  At := Pos('-', A);
  if At > 0 then
  begin
    PreA := Copy(A, At + 1, Length(A));
    A := Copy(A, 1, At - 1);
  end;
  PreB := '';
  At := Pos('-', B);
  if At > 0 then
  begin
    PreB := Copy(B, At + 1, Length(B));
    B := Copy(B, 1, At - 1);
  end;

  for Index := 1 to 3 do
  begin
    Result := SignOf(StrToInt64Def(NextPart(A), 0) - StrToInt64Def(NextPart(B), 0));
    if Result <> 0 then
      exit;
  end;

  if (PreA = '') or (PreB = '') then
  begin
    if (PreA = '') and (PreB <> '') then
      Result := 1
    else if (PreA <> '') and (PreB = '') then
      Result := -1;
    exit;
  end;

  while (PreA <> '') or (PreB <> '') do
  begin
    if PreA = '' then
    begin
      Result := -1;
      exit;
    end;
    if PreB = '' then
    begin
      Result := 1;
      exit;
    end;
    X := NextPart(PreA);
    Y := NextPart(PreB);
    if IsDigits(X) and IsDigits(Y) then
      Result := SignOf(StrToInt64Def(X, 0) - StrToInt64Def(Y, 0))
    else
      Result := SignOf(CompareStr(X, Y));
    if Result <> 0 then
      exit;
  end;
end;

function InstalledAppVersion: String;
var
  Folder: String;
  Text: AnsiString;
  Rest: String;
  At: Integer;
begin
  Result := '';
  Folder := ExpandConstant('{app}\app\node_modules\pi-pocket');

  if not FileExists(Folder + '\bin\pi-pocket.js') or not LoadStringFromFile(Folder + '\package.json', Text) then
    exit;

  Rest := String(Text);
  At := Pos('"version"', Rest);
  if At = 0 then
    exit;
  Delete(Rest, 1, At + Length('"version"') - 1);
  At := Pos('"', Rest);
  if At = 0 then
    exit;
  Delete(Rest, 1, At);
  At := Pos('"', Rest);
  if At = 0 then
    exit;
  Result := Copy(Rest, 1, At - 1);
end;

function ReplaceApp: Boolean;
begin
  Result := not KeepApp;
end;

{ Setup runs its own copy from its temporary folder; the uninstaller the one in the install folder, which it deletes after. }
function RunStopScript(const Arguments: String): Integer;
var
  Script: String;
  Code, Index: Integer;
  Output: TExecOutput;
begin
  if IsUninstaller then
    Script := ExpandConstant('{app}\stop-pi-pocket.ps1')
  else
  begin
    ExtractTemporaryFile('stop-pi-pocket.ps1');
    Script := ExpandConstant('{tmp}\stop-pi-pocket.ps1');
  end;

  if not ExecAndCaptureOutput(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ' + AddQuotes(Script) + ' -App ' +
    AddQuotes(ExpandConstant('{app}')) + Arguments, '', SW_HIDE, ewWaitUntilTerminated, Code, Output) then
    Code := -1;

  for Index := 0 to GetArrayLength(Output.StdOut) - 1 do
    Log(Output.StdOut[Index]);

  for Index := 0 to GetArrayLength(Output.StdErr) - 1 do
    Log(Output.StdErr[Index]);

  Log('stop-pi-pocket.ps1' + Arguments + ' exited with ' + IntToStr(Code));
  Result := Code;
end;

function PiPocketRunning: Boolean;
begin
  Result := RunStopScript(' -Check') = 1;
end;

procedure StopPiPocket;
begin
  RunStopScript('');
end;

{ A folder that Setup may install into: none yet, an empty one, or an earlier install. With /DIR= pointed at another
  folder, Setup's and the uninstaller's deletes of node, app, and npm-cache would hit files that are not Pi Pocket's. }
function FolderIsSafe(const Folder: String): Boolean;
var
  Find: TFindRec;
  Found: Boolean;
begin
  Result := True;

  if not DirExists(Folder) or FileExists(AddBackslash(Folder) + 'unins000.dat') or
    FileExists(AddBackslash(Folder) + 'pi-pocket.cmd') then
    exit;

  if FindFirst(AddBackslash(Folder) + '*', Find) then
  begin
    try
      Found := True;
      while Found and Result do
      begin
        if (Find.Name <> '.') and (Find.Name <> '..') then
          Result := False;
        Found := FindNext(Find);
      end;
    finally
      FindClose(Find);
    end;
  end;
end;

function MayStopPiPocket(const Action: String): Boolean;
begin
  Result := True;

  if not PiPocketRunning then
    exit;

  if SuppressibleMsgBox('Pi Pocket is running. ' + Action + ' must stop it first.' + #13#10#13#10 +
    'Work in progress continues when Pi Pocket starts again.', mbConfirmation, MB_OKCANCEL, IDOK) <> IDOK then
  begin
    Result := False;
    exit;
  end;

  StopPiPocket;
end;

function StartupEnabled: Boolean;
var
  State: AnsiString;
begin
  Result := FileExists(ExpandConstant('{autostartup}\Pi Pocket.lnk'));
  if not Result then
    exit;
  if RegQueryBinaryValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder',
    'Pi Pocket.lnk', State) and (Length(State) > 0) then
    Result := (Ord(State[1]) and 1) = 0;
end;

function StartupTasksSupplied: Boolean;
var
  I: Integer;
  Arg: String;
begin
  Result := True;
  for I := 1 to ParamCount do
  begin
    Arg := Uppercase(ParamStr(I));
    if (Pos('/TASKS=', Arg) = 1) or (Pos('/MERGETASKS=', Arg) = 1) or (Pos('/LOADINF=', Arg) = 1) then
      exit;
  end;
  Result := False;
end;

function InstallStartupShortcut: Boolean;
begin
  Result := InstallStartup;
end;

function RemoveStartupShortcut: Boolean;
begin
  Result := not InstallStartup;
end;

function ReadWebView2Version(RootKey: Integer; var Version: String): Boolean;
var
  PackedVersion: Int64;
begin
  Result := False;
  if RegQueryStringValue(RootKey, WebView2Client, 'pv', Version) then
    if StrToVersion(Version, PackedVersion) then
      Result := PackedVersion > 0;
end;

function FindWebView2Runtime(var Version: String): Boolean;
begin
  Result := ReadWebView2Version(HKLM32, Version);
  if not Result then
    Result := ReadWebView2Version(HKCU32, Version);
end;

function PrepareWebView2: String;
var
  Version, Installer: String;
  Code: Integer;
begin
  Result := '';
  if FindWebView2Runtime(Version) then
  begin
    Log('Keeping existing WebView2 Runtime ' + Version + '.');
    exit;
  end;

  { Microsoft installs the Runtime per machine if its installer runs elevated. Do not do that from per-user Setup. }
  if IsAdmin then
  begin
    Result := 'The WebView2 Runtime is missing. Close Setup and run it without administrator rights to install the Runtime for your account.';
    exit;
  end;

  if IsArm64 then
    Installer := 'MicrosoftEdgeWebView2RuntimeInstallerARM64.exe'
  else
    Installer := 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe';
  Log('Installing the bundled WebView2 Runtime: ' + Installer);
  ExtractTemporaryFile(Installer);
  if not Exec(ExpandConstant('{tmp}\') + Installer, '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, Code) then
    Log('Could not start the WebView2 Runtime installer: ' + SysErrorMessage(Code))
  else
  begin
    Log('The WebView2 Runtime installer exited with ' + IntToStr(Code) + '.');
    if (Code = 0) and FindWebView2Runtime(Version) then
    begin
      Log('Installed WebView2 Runtime ' + Version + '.');
      exit;
    end;
  end;
  Result := 'Setup could not install the Microsoft WebView2 Runtime. Check whether your Windows policy permits it, then run Setup again.';
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Installed: String;
begin
  Result := '';

  if not FolderIsSafe(ExpandConstant('{app}')) then
  begin
    Result := ExpandConstant('{app}') + ' is not empty and holds no Pi Pocket install. Choose an empty folder.';
    exit;
  end;

  Result := PrepareWebView2;
  if Result <> '' then
    exit;

  if not MayStopPiPocket('Setup') then
  begin
    Result := 'Pi Pocket is still running. Quit it (Pi Pocket''s icon in the notification area, then Quit), then run Setup again.';
    exit;
  end;

  UpgradingDesktop := FileExists(ExpandConstant('{app}\Pi Pocket.exe'));
  LegacyStartup := UpgradingDesktop and StartupEnabled;
  { Silent Setup does not show the task page. Unless it got an explicit choice, keep the Windows state. }
  if WizardSilent and not StartupTasksSupplied then
    InstallStartup := LegacyStartup
  else
    InstallStartup := WizardIsTaskSelected('startup');
  if UpgradingDesktop and not FileExists(ExpandConstant('{app}\desktop-assets\settings\index.html')) then
    SaveStringToFile(ExpandConstant('{app}\desktop-upgrade.txt'), 'Previous desktop install.', False);

  Installed := InstalledAppVersion;
  KeepApp := (Installed <> '') and (CompareVersions(Installed, '{#AppVersion}') > 0);

  if KeepApp then
    Log('pi-pocket ' + Installed + ' is newer than {#AppVersion}: it stays.')
  else if Installed <> '' then
    Log('pi-pocket {#AppVersion} replaces ' + Installed + '.');
end;

function GitBashFound: Boolean;
begin
  Result := FileExists(ExpandConstant('{commonpf64}\Git\bin\bash.exe')) or
    FileExists(ExpandConstant('{commonpf32}\Git\bin\bash.exe'));
end;

{ Last of all: the mark that the package in the app folder is whole. Pi Pocket.exe refuses a package without it, which
  an install that stopped while it copied the package leaves. }
function ProtocolCommand: String;
begin
  Result := '"' + ExpandConstant('{app}\Pi Pocket.exe') + '" "%1"';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Folder, State: String;
begin
  if CurStep <> ssPostInstall then
    exit;

  Folder := ExpandConstant('{localappdata}\Pi Pocket\desktop');
  State := AddBackslash(Folder) + 'window.json';
  if not FileExists(State) and ForceDirectories(Folder) then
  begin
    if LegacyStartup then
      SaveStringToFile(State, '{"titleBar":"seamless","startHidden":true}', False)
    else
      SaveStringToFile(State, '{"titleBar":"seamless"}', False);
  end;

  SaveStringToFile(ExpandConstant('{app}\app\setup-finished.txt'),
    'Pi Pocket Setup {#AppVersion} put the package in this folder in place.' + #13#10, False);
  { Do not replace an existing handler, for example Pi Pocket GUI. The native app is in Default apps either way. }
  if not RegKeyExists(HKCR, 'pi-pocket') then
  begin
    RegWriteStringValue(HKCU, 'Software\Classes\pi-pocket', '', 'URL:Pi Pocket Desktop link');
    RegWriteStringValue(HKCU, 'Software\Classes\pi-pocket', 'URL Protocol', '');
    RegWriteStringValue(HKCU, 'Software\Classes\pi-pocket\shell\open\command', '', ProtocolCommand);
  end;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpSelectTasks) and not StartupDefaultShown then
  begin
    StartupDefaultShown := True;
    if not StartupTasksSupplied and FileExists(AddBackslash(WizardDirValue) + 'Pi Pocket.exe') and StartupEnabled then
      WizardSelectTasks('startup');
  end;

  if (CurPageID = wpFinished) and not GitBashFound then
    WizardForm.FinishedLabel.Caption := WizardForm.FinishedLabel.Caption + #13#10#13#10 +
      'Pi''s bash tool needs Git for Windows (https://git-scm.com/download/win), unless bash.exe is on your PATH.';
end;

{ The data folder holds sessions, sign-ins, and settings: keep it unless the user says yes. }
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Data, LinkCommand: String;
begin
  if (CurUninstallStep = usUninstall) and
    RegQueryStringValue(HKCU, 'Software\Classes\pi-pocket\shell\open\command', '', LinkCommand) and
    (LinkCommand = ProtocolCommand) then
  begin
    RegDeleteValue(HKCU, 'Software\Classes\pi-pocket\shell\open\command', '');
    RegDeleteKeyIfEmpty(HKCU, 'Software\Classes\pi-pocket\shell\open\command');
    RegDeleteKeyIfEmpty(HKCU, 'Software\Classes\pi-pocket\shell\open');
    RegDeleteKeyIfEmpty(HKCU, 'Software\Classes\pi-pocket\shell');
    RegDeleteValue(HKCU, 'Software\Classes\pi-pocket', 'URL Protocol');
    RegDeleteValue(HKCU, 'Software\Classes\pi-pocket', '');
    RegDeleteKeyIfEmpty(HKCU, 'Software\Classes\pi-pocket');
  end;

  if (CurUninstallStep = usUninstall) and PiPocketRunning then
  begin
    SuppressibleMsgBox('Pi Pocket is running. Uninstall stops it now.', mbInformation, MB_OK, IDOK);
    StopPiPocket;
  end;

  if CurUninstallStep <> usPostUninstall then
    exit;

  Data := ExpandConstant('{%USERPROFILE}\.pi-pocket');

  if not DirExists(Data) then
    exit;

  if SuppressibleMsgBox('Also delete your Pi Pocket data?' + #13#10#13#10 + Data + #13#10#13#10 +
    'It holds your sessions, sign-ins, settings, extensions, and the git worktrees of sessions, with any work in them ' +
    'that is not committed. Another Pi Pocket install on this account uses it too. ' +
    'Choose No to keep it.', mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES then
    DelTree(Data, True, True, True);
end;
#endif
