' Dafeiyu Relay - stop the background instance
' The real work is done by scripts\stop-relay.ps1 (data\relay.pid + listening port).
Option Explicit
Dim fso, shell, root, ps, script
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = root

ps = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
If Not fso.FileExists(ps) Then ps = "powershell.exe"

script = fso.BuildPath(root, "scripts\stop-relay.ps1")
If Not fso.FileExists(script) Then
  MsgBox "scripts\stop-relay.ps1 is missing. The package may be incomplete.", 48, "Dafeiyu Relay"
  WScript.Quit 1
End If

shell.Run """" & ps & """ -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & script & """", 0, False
