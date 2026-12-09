' Dafeiyu Relay - hidden start (double-click; this is the daily entry point)
' The real work is done by scripts\start-hidden.ps1, which prefers the bundled
' node\bin\node.exe and falls back to PATH / Program Files.
Option Explicit
Dim fso, shell, root, ps, script
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = root

ps = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
If Not fso.FileExists(ps) Then ps = "powershell.exe"

script = fso.BuildPath(root, "scripts\start-hidden.ps1")
If Not fso.FileExists(script) Then
  MsgBox "scripts\start-hidden.ps1 is missing. The package may be incomplete.", 48, "Dafeiyu Relay"
  WScript.Quit 1
End If

' 0 = hidden window, False = do not wait
shell.Run """" & ps & """ -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & script & """", 0, False
