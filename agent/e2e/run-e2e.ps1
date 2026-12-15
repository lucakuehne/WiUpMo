<#
.SYNOPSIS
  Ende-zu-Ende-Test des Selbst-Updates auf einem echten Windows - als Dienst,
  mit geplantem Task und Updater. Gedacht fuer den Windows-Runner von GitHub
  Actions (.github/workflows/agent-e2e.yml); braucht Administratorrechte und
  veraendert das System: Dienst, Task, Programm- und Datenverzeichnis.

.DESCRIPTION
  Gegen ein Test-Backend (fake-backend.mjs), mit drei Fassungen aus dem
  aktuellen Stand und einer alten aus dem Feld:

    1. Uebergang: die alte Fassung installieren, auf A heben (Dateitausch durch
       den alten Updater), dann auf B (Umstellen per binPath), dann auf die
       defekte C - die wird zurueckgenommen.
    2. Neuinstallation von A direkt im Versionsverzeichnis.
    3. Neustart auf Anforderung, simuliert.
    4. Windows Update nicht lesbar: Der Check-in kommt ohne Update-Daten an.
    5. Suchprozess: --wu-search antwortet mit JSON.
    Zum Schluss die Deinstallation.

  Bricht beim ersten Fehler ab. Protokolle und Zustand landen in -Artifacts.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Old,
  [Parameter(Mandatory)][string]$A,
  [Parameter(Mandatory)][string]$B,
  [Parameter(Mandatory)][string]$C,
  [string]$Artifacts = (Join-Path $PWD 'e2e-artifacts'),
  [int]$Port = 5080
)

$ErrorActionPreference = 'Stop'

$Backend = "http://127.0.0.1:$Port"
$Token = 'e2e-enrollment-token-0123456789abcdef'
$ServiceName = 'WiUpMoAgent'
$TaskName = 'WiUpMo Agent Updater'
$Root = Join-Path $env:ProgramFiles 'WiUpMo'
$Data = Join-Path $env:ProgramData 'WiUpMo'
$VerificationMinutes = 2

New-Item -ItemType Directory -Force $Artifacts | Out-Null

# --- Hilfen -------------------------------------------------------------------

$script:CurrentStep = 'Vorbereitung'

<#
  Eine Annotation am Lauf. Anders als Protokoll und Artefakt sind sie ohne
  Anmeldung ueber die API lesbar - so laesst sich ein gescheiterter Lauf auch
  von aussen nachvollziehen. Mehrzeilig ueber %0A, wie GitHub es verlangt.
#>
function Write-Annotation([string]$Level, [string]$Title, [string[]]$Lines) {
  if (-not $env:GITHUB_ACTIONS) { return }
  $text = ($Lines -join "`n") -replace '%', '%25' -replace "`r", '' -replace "`n", '%0A'
  Write-Host "::$Level title=$($Title -replace '[:,]', ' ')::$text"
}

function Write-Step([string]$Text) {
  $script:CurrentStep = $Text
  Write-Host ''
  Write-Host "== $Text" -ForegroundColor Cyan
  Write-Annotation 'notice' 'Schritt' @($Text)
}

<# Was beim Fehler zur Erklaerung gebraucht wird, knapp genug fuer eine Annotation. #>
function Write-FailureAnnotations([string]$Message) {
  Write-Annotation 'error' "Gescheitert bei: $script:CurrentStep" @($Message)

  $lines = @("Dienst: $(Get-ServiceState)", "binPath: $(Get-BinPath)")
  try {
    $state = Get-State
    $lines += "Letzter Check-in: $($state.lastCheckin.agentVersion) um $($state.lastCheckin.at)"
    $lines += "Auftrag: $($state.job.targetVersion) $($state.job.state)"
    $lines += $state.reports | ForEach-Object { "Meldung: $($_.state) $($_.agentVersion) $($_.error)" }
  }
  catch { $lines += "Test-Backend nicht erreichbar: $($_.Exception.Message)" }
  $marker = Join-Path $Data 'update.json'
  if (Test-Path $marker) { $lines += "update.json: $((Get-Content $marker -Raw) -replace '\s+', ' ')" }
  Write-Annotation 'error' 'Zustand' $lines

  $logs = Join-Path $Data 'logs'
  if (Test-Path $logs) {
    $updater = Get-ChildItem $logs -Filter 'updater-*.log' | Sort-Object Name | Get-Content -Tail 25
    if ($updater) { Write-Annotation 'error' 'Updater-Protokoll (Ende)' $updater }
    $agent = Get-ChildItem $logs -Filter 'agent-*.log' | Sort-Object Name | Get-Content |
      Where-Object { $_ -match '\[(WRN|ERR|FTL)\]' } | Select-Object -Last 25
    if ($agent) { Write-Annotation 'error' 'Agent-Protokoll (Warnungen und Fehler)' $agent }
  }

  $backendLog = Join-Path $Artifacts 'fake-backend.log'
  if (Test-Path $backendLog) {
    Write-Annotation 'error' 'Test-Backend (Ende)' (Get-Content $backendLog -Tail 25)
  }
}

function Assert-That([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw "Pruefung gescheitert: $Message" }
  Write-Host "   ok    $Message" -ForegroundColor Green
}

function Wait-Until([string]$What, [int]$Seconds, [scriptblock]$Check) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $result = & $Check
    if ($result) {
      Write-Host "   ok    $What" -ForegroundColor Green
      return $result
    }
    Start-Sleep -Seconds 5
  }
  throw "Zeitueberschreitung nach $Seconds s: $What"
}

function Get-State { Invoke-RestMethod "$Backend/control/state" }

function Get-Events([string]$Log, [string]$Query) {
  try {
    @(Get-WinEvent -LogName $Log -FilterXPath $Query -ErrorAction Stop)
  } catch [System.Exception] {
    if ($_.FullyQualifiedErrorId -like 'NoMatchingEventsFound*') { return @() }
    throw
  }
}

# Was der Agent als Anmeldung zaehlen muesste, nach derselben Regel: eine
# Sitzungsanmeldung (Ereignis 21 der Sitzungsverwaltung) mit einem 4624 fuer
# dasselbe Konto bis zu fuenf Minuten davor — ueber den Anmeldebildschirm, von
# einem echten Konto. Entsperren erzeugt kein Ereignis 21 und zaehlt nicht.
function Get-InteractiveLogonCount {
  $since = (Get-Date).ToUniversalTime().AddDays(-90).ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'")
  $sessions = Get-Events 'Microsoft-Windows-TerminalServices-LocalSessionManager/Operational' `
    "*[System[EventID=21 and TimeCreated[@SystemTime>='$since']]]"
  if ($sessions.Count -eq 0) { return 0 }

  $credentials = @(Get-Events 'Security' (
      "*[System[EventID=4624 and TimeCreated[@SystemTime>='$since']]] and " +
      "*[EventData[Data[@Name='LogonType']='2' or Data[@Name='LogonType']='10' or Data[@Name='LogonType']='11']]") |
    ForEach-Object {
      $data = @{}
      foreach ($node in ([xml]$_.ToXml()).Event.EventData.Data) { $data[$node.Name] = $node.'#text' }
      if ("$($data.LogonProcessName)".Trim() -eq 'User32' -and "$($data.TargetUserSid)" -match '^S-1-(5-21|12-1)-') {
        [pscustomobject]@{ At = $_.TimeCreated; User = "$($data.TargetDomainName)\$($data.TargetUserName)" }
      }
    })

  @($sessions | Where-Object {
    $at = $_.TimeCreated
    $user = "$((([xml]$_.ToXml()).Event.UserData.EventXML.User))".Trim()
    @($credentials | Where-Object {
      $_.User -eq $user -and $_.At -ge $at.AddMinutes(-5) -and $_.At -le $at.AddSeconds(10)
    }).Count -gt 0
  }).Count
}

function Get-ExeVersion([string]$Path) {
  if (-not (Test-Path $Path)) { return $null }
  return ((Get-Item $Path).VersionInfo.ProductVersion -split '\+')[0]
}

function Get-BinPath { (Get-CimInstance Win32_Service -Filter "Name='$ServiceName'").PathName }

<#
  Ueber CIM, nicht ueber Get-Service: Dessen Objekte halten einen Handle auf den
  Dienst, und ein Dienst mit offenem Handle bleibt nach "sc delete" als "zum
  Loeschen markiert" stehen - die anschliessende Neuinstallation scheiterte.
  'Running', 'Stopped' usw., oder $null, wenn es ihn nicht gibt.
#>
function Get-ServiceState {
  $service = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'"
  if ($service) { return [string]$service.State }
  return $null
}

<#
  Neu starten ueber sc.exe, aus demselben Grund. Wartet, bis er wieder laeuft.

  Solange der Dienst noch startet, lehnt er das Anhalten ab (sc.exe: 1061), und
  ein einzelnes "stop" ginge verloren. Es wird deshalb wiederholt, bis er steht.
#>
function Restart-Agent {
  Wait-Until 'Dienst angehalten' 120 {
    if ((Get-ServiceState) -eq 'Running') { & sc.exe stop $ServiceName | Out-Null }
    (Get-ServiceState) -eq 'Stopped'
  } | Out-Null
  & sc.exe start $ServiceName | Out-Null
  Wait-Until 'Dienst laeuft' 90 { (Get-ServiceState) -eq 'Running' } | Out-Null
}

function Get-Report([string]$JobId, [string]$State) {
  (Get-State).reports | Where-Object { $_.jobId -eq $JobId -and $_.state -eq $State } | Select-Object -First 1
}

<# Die Einstellungen fuer den Test: keine Startverzoegerung, keine echte Update-Suche, kurze Frist. #>
function Set-TestSettings {
  $file = Join-Path $Root 'appsettings.json'
  $json = Get-Content $file -Raw | ConvertFrom-Json
  $json.Agent | Add-Member -Force -NotePropertyName StartupDelaySeconds -NotePropertyValue 0
  $json.Agent | Add-Member -Force -NotePropertyName SimulateWindowsUpdate -NotePropertyValue $true
  # Auf dem Runner wird nicht neu gestartet; der Agent legt nur eine Datei ab.
  $json.Agent | Add-Member -Force -NotePropertyName SimulateRestart -NotePropertyValue $true
  $json.Agent | Add-Member -Force -NotePropertyName UpdateVerificationMinutes -NotePropertyValue $VerificationMinutes
  # Fuer die alte Fassung, die den Schalter oben nicht kennt: lokal suchen, kurz warten.
  $json.Agent | Add-Member -Force -NotePropertyName SearchOnline -NotePropertyValue $false
  $json.Agent | Add-Member -Force -NotePropertyName ComTimeoutSeconds -NotePropertyValue 60
  $json | ConvertTo-Json -Depth 5 | Set-Content $file -Encoding utf8
}

<# Bietet ein Update an und startet den Dienst neu - der naechste Durchlauf kommt dann sofort. #>
function Submit-Update([string]$Version, [string]$File) {
  $body = @{ version = $Version; file = (Resolve-Path $File).Path } | ConvertTo-Json
  $job = Invoke-RestMethod "$Backend/control/offer" -Method Post -Body $body -ContentType 'application/json'
  Restart-Agent
  return $job
}

function Invoke-UpdaterTask {
  & schtasks.exe /Run /TN $TaskName | Out-Null
}

function Save-Evidence([string]$Label) {
  $target = Join-Path $Artifacts $Label
  New-Item -ItemType Directory -Force $target | Out-Null
  if (Test-Path (Join-Path $Data 'logs')) {
    Copy-Item (Join-Path $Data 'logs\*') $target -Force -ErrorAction SilentlyContinue
  }
  foreach ($name in 'update.json', 'install.json') {
    $path = Join-Path $Data $name
    if (Test-Path $path) { Copy-Item $path $target -Force }
  }
  & sc.exe qc $ServiceName *> (Join-Path $target 'sc-qc.txt')
  & schtasks.exe /Query /TN $TaskName /XML *> (Join-Path $target 'task.xml')
  if (Test-Path $Root) {
    Get-ChildItem $Root -Recurse | Select-Object FullName, Length, LastWriteTime |
      Format-Table -AutoSize | Out-String -Width 300 | Set-Content (Join-Path $target 'programm.txt')
  }
  Get-State | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $target 'backend-state.json')
}

function Uninstall-Agent {
  $exe = @((Join-Path $Root 'wiupmo-updater.exe'), (Join-Path $Root 'wiupmo-agent.exe')) |
    Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($exe) { & $exe --uninstall --purge | Out-Host }
  if (Test-Path $Root) { Remove-Item $Root -Recurse -Force -ErrorAction SilentlyContinue }
}

# --- Ablauf -------------------------------------------------------------------

$versionOld = Get-ExeVersion $Old
$versionA = Get-ExeVersion $A
$versionB = Get-ExeVersion $B
$versionC = Get-ExeVersion $C
Write-Host "Alt $versionOld, A $versionA, B $versionB, C $versionC (defekt)"

$backendLog = Join-Path $Artifacts 'fake-backend.log'
$backendProcess = Start-Process node -ArgumentList @((Join-Path $PSScriptRoot 'fake-backend.mjs'), $Port) `
  -RedirectStandardOutput $backendLog -RedirectStandardError (Join-Path $Artifacts 'fake-backend.err') `
  -PassThru -NoNewWindow

try {
  Wait-Until 'Test-Backend antwortet' 30 { try { Get-State } catch { $null } } | Out-Null

  # Die alte Fassung sucht wirklich; dafuer muss der Dienst starten koennen.
  Set-Service wuauserv -StartupType Manual -ErrorAction SilentlyContinue
  Start-Service wuauserv -ErrorAction SilentlyContinue

  # --- 1. Uebergang ------------------------------------------------------------

  Write-Step "Alte Fassung $versionOld installieren"
  Uninstall-Agent
  & $Old --install --backend-url $Backend --enrollment-token $Token | Out-Host
  Set-TestSettings
  Restart-Agent
  Wait-Until "Check-in von $versionOld" 300 { (Get-State).lastCheckin.agentVersion -eq $versionOld } | Out-Null
  Assert-That ((Get-BinPath) -like "*\WiUpMo\wiupmo-agent.exe*") 'Dienst am alten Ort'

  Write-Step "Update auf ${versionA}: Dateitausch durch den alten Updater"
  $jobA = Submit-Update $versionA $A
  Wait-Until 'A bereitgelegt (installing)' 300 { Get-Report $jobA.jobId 'installing' } | Out-Null
  # Der alte Updater kennt keinen Sofortstart; er laeuft sonst erst mit dem Task.
  Invoke-UpdaterTask
  Wait-Until "A bestaetigt und gemeldet (done)" 600 { Get-Report $jobA.jobId 'done' } | Out-Null
  Assert-That ((Get-ExeVersion (Join-Path $Root 'wiupmo-agent.exe')) -eq $versionA) 'A liegt am alten Ort'
  Wait-Until 'Updater-Kopie auf A nachgezogen' 120 {
    (Get-ExeVersion (Join-Path $Root 'wiupmo-updater.exe')) -eq $versionA
  } | Out-Null
  $taskXml = (& schtasks.exe /Query /TN $TaskName /XML) -join "`n"
  Assert-That ($taskXml -match '<DisallowStartIfOnBatteries>false') 'Task laeuft auch im Akkubetrieb'
  Assert-That ($taskXml -match '<StartWhenAvailable>true') 'Task holt verpasste Laeufe nach'
  Save-Evidence '1-nach-A'

  Write-Step "Update auf ${versionB}: Umstellen per binPath"
  $jobB = Submit-Update $versionB $B
  Wait-Until 'B bestaetigt und gemeldet (done)' 300 { Get-Report $jobB.jobId 'done' } | Out-Null
  Assert-That ((Get-BinPath) -like "*\versions\$versionB\wiupmo-agent.exe*") 'Dienst zeigt auf versions\B'
  Assert-That ((Get-ServiceState) -eq 'Running') 'Dienst laeuft'
  Assert-That (Test-Path (Join-Path $Root 'wiupmo-agent.exe')) 'Vorige Fassung (A am alten Ort) bleibt als Rueckweg'
  Assert-That (-not (Test-Path (Join-Path $Data 'update.json'))) 'Marker aufgeraeumt'
  Wait-Until 'Updater-Kopie auf B nachgezogen' 120 {
    (Get-ExeVersion (Join-Path $Root 'wiupmo-updater.exe')) -eq $versionB
  } | Out-Null
  $updaterLog = Get-ChildItem (Join-Path $Data 'logs') -Filter 'updater-*.log' | Get-Content -Raw
  Assert-That ($updaterLog -match 'Umgestellt auf') 'Updater-Protokoll haelt die Umstellung fest'
  Wait-Until 'Check-in von B mit Task-Zustand' 300 {
    $last = (Get-State).lastCheckin
    $last.agentVersion -eq $versionB -and $last.diagnostics.updaterTaskEnabled -eq $true
  } | Out-Null
  Save-Evidence '2-nach-B'

  Write-Step "Update auf $versionC (defekt): wird zurueckgenommen"
  $jobC = Submit-Update $versionC $C
  Wait-Until 'C bereitgelegt (installing)' 300 { Get-Report $jobC.jobId 'installing' } | Out-Null
  Wait-Until 'Dienst auf C umgestellt' 120 { (Get-BinPath) -like "*\versions\$versionC\*" } | Out-Null
  # C scheitert im ersten Durchlauf und bestaetigt sich nie. Nach Ablauf der
  # Frist nimmt der Updater zurueck; der Task wird hier angestossen, statt auf
  # seinen 5-Minuten-Takt zu warten.
  Start-Sleep -Seconds ($VerificationMinutes * 60 + 15)
  Invoke-UpdaterTask
  Wait-Until 'C zurueckgenommen und gemeldet (failed)' 300 { Get-Report $jobC.jobId 'failed' } | Out-Null
  Assert-That ((Get-BinPath) -like "*\versions\$versionB\*") 'Dienst zeigt wieder auf B'
  Assert-That ((Get-ServiceState) -eq 'Running') 'Dienst laeuft'
  $failed = Get-Report $jobC.jobId 'failed'
  Assert-That ($failed.error -match 'bestaetigte sich nicht') "Begruendung: $($failed.error)"
  Wait-Until 'versions\C aufgeraeumt' 120 { -not (Test-Path (Join-Path $Root "versions\$versionC")) } | Out-Null
  Save-Evidence '3-nach-C'

  # --- 2. Neuinstallation und Deinstallation -----------------------------------

  Write-Step 'Deinstallation'
  Uninstall-Agent
  Wait-Until 'Dienst entfernt' 120 { $null -eq (Get-ServiceState) } | Out-Null
  & schtasks.exe /Query /TN $TaskName *> $null
  Assert-That ($LASTEXITCODE -ne 0) 'Task entfernt'
  Assert-That (-not (Test-Path $Data)) 'Datenverzeichnis entfernt'

  Write-Step "Neuinstallation von $versionA"
  $enrolledBefore = (Get-State).enrollments
  $hardwareBefore = (Get-State).hardwareReports
  & $A --install --backend-url $Backend --enrollment-token $Token | Out-Host
  Set-TestSettings
  Restart-Agent
  Assert-That ((Get-BinPath) -like "*\versions\$versionA\wiupmo-agent.exe*") 'Dienst zeigt auf versions\A'
  Assert-That ((Get-ExeVersion (Join-Path $Root 'wiupmo-updater.exe')) -eq $versionA) 'Updater-Kopie ist A'
  Assert-That (-not (Test-Path (Join-Path $Root 'wiupmo-agent.exe'))) 'Nichts am alten Ort'
  Wait-Until "Neu registriert, Check-in von $versionA" 300 {
    $state = Get-State
    $state.enrollments -gt $enrolledBefore -and $state.lastCheckin.agentVersion -eq $versionA
  } | Out-Null
  # Ohne Datenverzeichnis kennt der Agent keinen gesendeten Stand: Die Hardware
  # geht mit dem ersten Check-in hinaus.
  Wait-Until 'Hardware gemeldet' 120 { (Get-State).hardwareReports -gt $hardwareBefore } | Out-Null
  $hardware = (Get-State).hardware
  Assert-That (-not [string]::IsNullOrEmpty($hardware.processor.name)) "Prozessor gemeldet: $($hardware.processor.name)"
  Assert-That ($hardware.memoryBytes -gt 0) 'Arbeitsspeicher gemeldet'
  Assert-That (@($hardware.volumes).Count -gt 0) 'Laufwerke gemeldet'

  # Ab 0.11.0: Woher ein ausstehender Neustart kommt, getrennt gemeldet.
  $last = (Get-State).lastCheckin
  $sources = @($last.pendingRebootSources)
  Assert-That ($null -ne $last.pendingRebootSources) "Neustart-Quellen gemeldet: [$($sources -join ', ')]"
  Assert-That ($last.pendingReboot -eq ($sources.Count -gt 0)) 'Neustart ausstehend passt zu den Quellen'
  Assert-That (@($sources | Where-Object { $_ -notin 'windowsUpdate', 'componentServicing' }).Count -eq 0) 'Nur bekannte Quellen'

  # Ab 0.11.1: wer gerade angemeldet ist, mit jedem Snapshot - auf dem Runner
  # womoeglich niemand, die Liste kommt trotzdem.
  Assert-That ($null -ne $last.sessions) "Sitzungen gemeldet: $(@($last.sessions).Count)"
  Assert-That (@($last.sessions | Where-Object { $_.state -notin 'active', 'disconnected' }).Count -eq 0) 'Nur bekannte Zustaende'

  # Ab 0.11.1: Anmeldungen = Sitzungsanmeldungen mit passendem 4624. Der
  # Runner hat nicht unbedingt welche; gibt es welche, muessen sie kommen, und
  # mehr als es gibt, darf es nie sein - das waere das Entsperren aus 0.11.0.
  $expectedLogons = Get-InteractiveLogonCount
  Write-Host "   info  Sitzungsanmeldungen mit passendem 4624: $expectedLogons"
  if ($expectedLogons -gt 0) {
    Wait-Until 'Anmeldungen gemeldet' 120 { @((Get-State).logons).Count -gt 0 } | Out-Null
  }
  $logons = @((Get-State).logons)
  # Die Neuinstallation ohne Datenverzeichnis liest die Protokolle von vorn und
  # meldet dieselben Anmeldungen noch einmal; das Backend verwirft die Doppel.
  $distinct = @($logons | Group-Object { "$($_.sid)|$($_.at)" }).Count
  Assert-That ($distinct -le $expectedLogons) "Nicht mehr als Sitzungsanmeldungen: $distinct von $expectedLogons"
  Assert-That (@($logons | Where-Object { $_.kind -notin 'console', 'remote', 'cached' -or $_.sid -notmatch '^S-1-(5-21|12-1)-' }).Count -eq 0) 'Nur echte Konten, bekannte Arten'
  # Die Warnung stuende erst im naechsten Check-in; im Protokoll steht sie sofort.
  $agentLogNow = Get-ChildItem (Join-Path $Data 'logs') -Filter 'agent-*.log' | Get-Content -Raw
  Assert-That ($agentLogNow -notmatch 'Anmeldungen nicht lesbar') 'Sicherheitsprotokoll lesbar'
  Save-Evidence '4-neu-installiert'

  # --- 3. Neustart auf Anforderung ---------------------------------------------
  # Simuliert: Auf dem Runner ist niemand angemeldet, also wird ohne Meldung
  # "neu gestartet" - an Stelle des Neustarts legt der Agent eine Datei ab.

  Write-Step 'Neustart auf Anforderung (simuliert)'
  $restartJob = Invoke-RestMethod -Method Post "$Backend/control/restart"
  # Ab 0.11.3: Den Auftrag hat schon ein aelterer Agent angenommen und ohne
  # "BitLocker aussetzen" gespeichert - wie bei einem Agent-Update mitten im
  # Neustart nach einer Installation. Der neue nimmt die Angaben aus dem
  # naechsten Check-in, statt beim gespeicherten Stand zu bleiben.
  Wait-Until 'Dienst angehalten' 120 {
    if ((Get-ServiceState) -eq 'Running') { & sc.exe stop $ServiceName | Out-Null }
    (Get-ServiceState) -eq 'Stopped'
  } | Out-Null
  $olderState = @{
    request    = @{ jobId = $restartJob.jobId; reason = 'Ende-zu-Ende-Test'; deferralMinutes = @(60); maxDeferrals = 1; deadlineHours = 1; countdownMinutes = 1 }
    receivedAt = (Get-Date).ToUniversalTime().ToString('o')
    deferrals  = 0
    closed     = $false
    unreported = @()
  }
  [IO.File]::WriteAllText((Join-Path $Data 'restart.json'), ($olderState | ConvertTo-Json -Depth 5))
  & sc.exe start $ServiceName | Out-Null
  Wait-Until 'Dienst laeuft' 90 { (Get-ServiceState) -eq 'Running' } | Out-Null
  Wait-Until 'Neustart eingeleitet und gemeldet' 180 {
    @((Get-State).restartReports | Where-Object { $_.state -eq 'restarting' }).Count -gt 0
  } | Out-Null
  $restart = @((Get-State).restartReports | Where-Object { $_.state -eq 'restarting' })[0]
  # Ab 0.11.2 mit BitLocker: Der Runner hat keinen Schutz auf C: (oder keine BitLocker-Schnittstelle), also
  # wird nichts ausgesetzt — die Notiz sagt warum. Ausgesetzt wird in der Simulation ohnehin nie.
  Assert-That ($restart.note -like 'niemand angemeldet; BitLocker*') "Begruendung: $($restart.note)"
  Assert-That ($restart.note -notlike '*für 1 Neustart ausgesetzt') 'In der Simulation nichts ausgesetzt'
  Assert-That (Test-Path (Join-Path $Data 'restart-simulated.txt')) 'Simulierter Neustart abgelegt'
  Assert-That (-not (Test-Path (Join-Path $Data 'restart.json'))) 'Auftrag danach abgelegt'
  Save-Evidence '5-neustart'

  # --- 4. Windows Update nicht lesbar ------------------------------------------
  # Der Weg eines Geraets mit haengendem Update-Dienst: Der Check-in geht ohne
  # Update-Daten hinaus. In 0.9.2 verwarf der Agent genau diesen Snapshot beim
  # Lesen aus der Warteschlange und meldete nie.

  Write-Step 'Windows Update nicht lesbar: Check-in ohne Update-Daten'
  $file = Join-Path $Root 'appsettings.json'
  $json = Get-Content $file -Raw | ConvertFrom-Json
  $json.Agent | Add-Member -Force -NotePropertyName SimulateWindowsUpdateFailure -NotePropertyValue $true
  $json | ConvertTo-Json -Depth 5 | Set-Content $file -Encoding utf8
  $checkinsBefore = (Get-State).checkins
  Restart-Agent
  Wait-Until 'Check-in ohne Update-Daten' 180 {
    $state = Get-State
    $state.checkins -gt $checkinsBefore -and $state.lastCheckin.hasAvailableUpdates -eq $false
  } | Out-Null
  $agentLog = Get-ChildItem (Join-Path $Data 'logs') -Filter 'agent-*.log' | Get-Content -Raw
  Assert-That ($agentLog -match 'Check-in ohne Update-Daten') 'Warnung im Protokoll'
  Assert-That ($agentLog -notmatch 'unlesbaren Warteschlangeneintrag') 'Kein Snapshot verworfen'
  Save-Evidence '6-ohne-update-daten'

  # --- 5. Suchprozess ------------------------------------------------------------
  # Die Update-Suche laeuft ab 0.10.1 in einem eigenen Prozess, den der Dienst
  # notfalls beendet. Die Tests oben simulieren Windows Update; hier laeuft der
  # Suchprozess einmal echt, oertlich ohne Update-Quelle. Ob der Runner dabei
  # Updates kennt, zaehlt nicht - nur, dass Aufruf und Antwort zusammenpassen.

  Write-Step 'Suchprozess: --wu-search antwortet mit JSON'
  $searchOut = Join-Path $Artifacts 'wu-search.json'
  $since = (Get-Date).AddDays(-7).ToUniversalTime().ToString('o')
  $search = Start-Process -FilePath $A -ArgumentList @('--wu-search', '--since', $since, '--offline') `
    -RedirectStandardOutput $searchOut -PassThru -NoNewWindow
  if (-not $search.WaitForExit(600000)) {
    $search.Kill()
    throw 'Der Suchprozess endete nicht innert 10 Minuten.'
  }
  $searchResult = Get-Content $searchOut -Raw | ConvertFrom-Json
  $searchOk = $search.ExitCode -eq 0 -and $null -ne $searchResult.available
  $searchFailedCleanly = $search.ExitCode -eq 3 -and -not [string]::IsNullOrEmpty($searchResult.error)
  Assert-That ($searchOk -or $searchFailedCleanly) "Exit-Code $($search.ExitCode), Fehler: $($searchResult.error)"

  Write-Step 'Deinstallation'
  Uninstall-Agent
  Wait-Until 'Dienst entfernt' 120 { $null -eq (Get-ServiceState) } | Out-Null
  Assert-That (-not (Test-Path $Data)) 'Datenverzeichnis entfernt'

  Write-Host ''
  Write-Host 'Ende-zu-Ende-Test bestanden.' -ForegroundColor Green
}
catch {
  Write-Host ''
  Write-Host "Ende-zu-Ende-Test gescheitert: $($_.Exception.Message)" -ForegroundColor Red
  Write-FailureAnnotations $_.Exception.Message
  Save-Evidence 'beim-fehler'
  throw
}
finally {
  if ($backendProcess -and -not $backendProcess.HasExited) { $backendProcess.Kill() }
}
