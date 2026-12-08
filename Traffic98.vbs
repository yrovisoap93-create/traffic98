' Traffic98 launcher - the only way you need to start it.
' Stops any old Traffic98 server, starts a fresh one with NO window (nothing to close by accident),
' waits until it answers, then opens the map in your default browser.
Option Explicit
Dim sh, fso, dir, wmi, p, http, i, ok, node, url
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName) & "\sandbox"
url = "http://localhost:8098/map.html"

' 1. stop only Traffic98's own server (never other Node programs), so you always get the newest code
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
For Each p In wmi.ExecQuery("SELECT * FROM Win32_Process WHERE Name='node.exe'")
  If Not IsNull(p.CommandLine) Then
    If InStr(1, p.CommandLine, "serve.js", 1) > 0 Then p.Terminate
  End If
Next
WScript.Sleep 500

' 2. start it hidden; output goes to sandbox\_serve.log
node = "C:\Program Files\nodejs\node.exe"
If Not fso.FileExists(node) Then node = "node"
sh.CurrentDirectory = dir
sh.Run "cmd /c """"" & node & """ serve.js > _serve.log 2>&1""", 0, False

' 3. wait (up to 20 s) until it answers
ok = False
For i = 1 To 40
  WScript.Sleep 500
  On Error Resume Next
  Set http = CreateObject("MSXML2.XMLHTTP")
  http.Open "GET", "http://127.0.0.1:8098/ping", False
  http.Send
  If Err.Number = 0 Then If http.Status = 200 Then ok = True
  On Error GoTo 0
  If ok Then Exit For
Next
If Not ok Then
  MsgBox "Traffic98 could not start its server." & vbCrLf & vbCrLf & "Details are in:" & vbCrLf & dir & "\_serve.log", vbCritical, "Traffic98"
  WScript.Quit 1
End If

' 4. open the map
sh.Run url
