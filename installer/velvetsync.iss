; VelvetSync Windows Installer (Inno Setup)
#define MyAppName "VelvetSync"
#define MyAppVersion "1.1.0"
#define MyAppPublisher "HABEICM"
#define MyAppURL "https://habeicm.rf.gd/portfolio/#velvetsync"
#define MyAppExeName "VelvetSync.exe"

[Setup]
AppId={{8E9A54F1-7B2C-4E1A-9D6B-3F5C1E8A0700}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL=https://github.com/HABEICM/VelvetSync
AppUpdatesURL=https://github.com/HABEICM/VelvetSync/releases/latest
DefaultDirName={localappdata}\{#MyAppName}
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=..\release
OutputBaseFilename=VelvetSync-Setup-{#MyAppVersion}
SetupIconFile=..\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Создать ярлык на Рабочем столе"; GroupDescription: "Дополнительные значки:"; Flags: checkedonce

[Files]
Source: "..\release\VelvetSync_v1.1.0.exe"; DestDir: "{app}"; DestName: "VelvetSync.exe"; Flags: ignoreversion
Source: "..\release\WebView2Loader.dll"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\release\yt-dlp.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "Запустить {#MyAppName}"; Flags: nowait postinstall skipifsilent
