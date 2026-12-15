# Agent

.NET 10 Windows-Dienst, der den Windows-Update-Status des Rechners liest, offline
puffert und an das Backend meldet.

## Installation

Die EXE gibt es fertig im Backend: **Agents → Versionen**, dort das
Download-Symbol in der gewünschten Zeile. Sie wird mit dem Backend-Image
ausgeliefert und beim Start aufgenommen — selbst bauen muss man dafür nichts.

Ein einzelner Aufruf, unabhängig von jeder Verteilungslösung — verteilbar per
GPO-Startskript, von Hand oder über ein beliebiges Werkzeug:

```powershell
# Als Administrator, im Verzeichnis der heruntergeladenen Datei:
.\wiupmo-agent-0.4.0.exe --install `
  --backend-url https://wium.intern:3000 `
  --enrollment-token <Wert aus den Einstellungen>
```

Selbst übersetzen geht weiterhin, etwa für eine Vorabversion:

```powershell
dotnet publish agent/src/WiUpMo.Agent/WiUpMo.Agent.csproj -c Release -r win-x64 -o agent/publish
```

Das richtet ein:

| | |
|---|---|
| Programm | `%ProgramFiles%\WiUpMo\versions\<Version>\wiupmo-agent.exe`; daneben im Programmverzeichnis `appsettings.json` und die Updater-Kopie `wiupmo-updater.exe` |
| Dienst | `WiUpMoAgent`, Start **Automatisch (Verzögert)**, Konto `LocalSystem` |
| Wiederherstellung | Neustart nach 1 min / 2 min / danach alle 10 min, Zähler-Reset nach einem Tag |
| Daten | `%ProgramData%\WiUpMo` mit den von `%ProgramData%` geerbten Rechten |
| Ereignisquelle | `WiUpMo Agent` im Anwendungsprotokoll |

`--install` auf einem bereits eingerichteten Rechner hält den Dienst an, legt
die Version unter `versions\` ab, stellt den Dienst darauf um und startet ihn
wieder. Eine Installation vom alten Ort (vor 0.8.0) zieht dabei um.

### Deinstallation

```powershell
# Als Administrator, mit der Updater-Kopie — sie ist dieselbe EXE
& "$env:ProgramFiles\WiUpMo\wiupmo-updater.exe" --uninstall

# Restlos, samt Identität und Protokollen
& "$env:ProgramFiles\WiUpMo\wiupmo-updater.exe" --uninstall --purge
```

`--uninstall` entfernt den geplanten Task, den Dienst, die Ereignisquelle und das
Programmverzeichnis. Das Datenverzeichnis bleibt bewusst stehen: Dort liegt die
Geräteidentität, und eine erneute Installation ist damit wieder **dasselbe**
Gerät statt eines zweiten Eintrags im Backend. `--purge` entfernt es mit.

Die gerade laufende EXE kann sich nicht selbst löschen — ruft man die
Deinstallation mit der installierten Datei auf, bleibt genau diese liegen. Der
Aufruf sagt dann, mit welchem Befehl der Rest wegkommt.

Im Backend bleibt das Gerät bestehen und fällt nach einigen Tagen unter „meldet
sich nicht mehr". Wer das vermeiden will, archiviert es dort von Hand.

> Das Konto `LocalSystem` ist nicht verhandelbar: WUApi und die
> Richtlinien-Registrierungsschlüssel sind für normale Benutzer nicht lesbar.

## Betriebsarten

| Aufruf | Verhalten |
|---|---|
| *(ohne Argumente)* | Dauerlauf im Vordergrund — praktisch zum Beobachten |
| `--once` | Ein Durchlauf, dann beenden. Zum Prüfen einer Installation. |
| `--install` / `--uninstall` | Dienst und Updater-Task einrichten bzw. entfernen (Administratorrechte) |
| `--uninstall --purge` | Zusätzlich das Datenverzeichnis mit Identität, Warteschlange und Protokollen |
| `--updater` | Ein Updater-Lauf. Wird vom geplanten Task aufgerufen, nicht von Hand. |
| `--install-probe` | Geht den Installationsweg bis vor Download und Installation: zeigt die angebotenen Updates und ob Windows bereit ist. Installiert nichts. |
| `--sessions` | Wer gerade angemeldet ist, wie `query user`, als JSON (ab 0.11.1, als Administrator für die SID). |
| `--logons` | Was der Agent als Anmeldungen der letzten 14 Tage melden würde, als JSON (ab 0.11.1, als Administrator). |

> `--once` greift auf dieselbe Warteschlange zu wie der Dienst. Läuft der
> Dienst, sind zwei gleichzeitige Durchläufe zwar unschädlich — SQLite
> serialisiert die Schreibzugriffe —, aber unnötig. Zum Prüfen genügt ein Blick
> ins Protokoll.

Im Dienstbetrieb läuft ein Durchlauf:

- **im zentral eingestellten Abstand** (Voreinstellung 5 Minuten, mindestens 2)
  — der Wert kommt aus den Einstellungen des Backends und geht mit jeder
  Check-in-Antwort mit; `CheckIntervalMinutes` (ebenfalls 5 Minuten) ist nur
  der Rückfall, bis sich das Gerät zum ersten Mal gemeldet hat,
- **einmalig 90 Sekunden nach Dienststart** (`StartupDelaySeconds`) — nicht
  sofort, weil eine Update-Suche während des Systemhochlaufs mit allem anderen um
  Platte und Netz konkurriert,
- **bei Netzwerkwechseln**, entprellt auf mindestens 5 Minuten Abstand
  (`NetworkDebounceMinutes`).

Der Netzwerk-Trigger ist der Grund, warum es ein Dienst ist und keine geplante
Aufgabe: Baut ein Laptop das VPN auf, sollen die gepufferten Meldungen sofort
nachgereicht werden statt bis zum nächsten Intervall zu warten. Die Entprellung
ist dabei kein Detail — ein einzelner VPN-Aufbau erzeugt eine ganze Reihe von
Ereignissen, und ohne Mindestabstand liefe der Agent mehrfach hintereinander los.

## Ablauf eines Durchlaufs

1. Ist die Update-Suche fällig (siehe unten), startet der Dienst den
   Suchprozess `wiupmo-agent.exe --wu-search`. Der sucht über WUApi nach
   `IsInstalled=0 and IsHidden=0`, liest per `QueryHistory` die Historie seit
   dem letzten gemeldeten Zeitstempel und sucht ohne Verbindung zur
   Update-Quelle nach `IsInstalled=1`. Das Ergebnis kommt als JSON zurück.
   Ist die Suche nicht fällig, geht der Snapshot ohne Update-Daten hinaus
2. Die installierten Updates gehen mit Typ und Einstufung mit, wenn die
   Historie Neues meldet oder es einen Tag her ist und sich ihre Menge
   geändert hat (ab 0.8.2) — die Historie selbst nennt nur das Produkt
3. Hängt der Suchprozess, beendet ihn der Dienst nach `ComTimeoutSeconds` plus
   zwei Minuten; der nächste Versuch startet frisch
4. Update-Quelle, Richtlinien, Neustart-Status und zuletzt angemeldeten Benutzer
   erfassen (`LogonUI\LastLoggedOnUser` in der Registry, ab 0.7.1), dazu den
   letzten Neustart (Laufzeit seit dem Systemstart, ab 0.8.0). Ab 0.11.0 mit
   der Quelle des ausstehenden Neustarts (siehe unten)
5. Ab 0.10.0 höchstens einmal pro Stunde die Hardware lesen (siehe unten); sie
   geht mit, wenn sich etwas geändert hat, und sonst einmal am Tag. Ab 0.11.0
   alle 15 Minuten die neuen Anmeldungen (ab 0.11.1: Sitzungsanmeldungen), dazu mit jedem Durchlauf, wer gerade angemeldet ist
6. Snapshot mit `snapshotId` und `collectedAt` (UTC) in die SQLite-Warteschlange
7. Gesamte Warteschlange per `/checkin/batch` senden
8. Quittierte Snapshots löschen — auch abgelehnte, die werden durch Wiederholen
   nicht besser und blockierten die Warteschlange sonst dauerhaft

### Wann gesucht wird

Ab 0.10.1 nicht mehr bei jedem Check-in. Der Abstand steht unter
Einstellungen → Betrieb → „Update-Suche alle (Minuten)“ (Vorgabe 60, von 5
Minuten bis zu einem Tag) und kommt mit jeder Check-in-Antwort. Sofort gesucht
wird nach dem Start des Agents — also nach jedem Neustart des Geräts — und
nach einer Installation. Scheitert eine Suche, folgt der nächste Versuch nach
einer Viertelstunde. Die Check-ins dazwischen tragen keine Update-Liste; das
Backend behält den letzten Stand.

Bis 0.10.0 suchte jeder Agent bei jedem Durchlauf online, bei fünf Minuten
Melde-Intervall also zwölfmal pro Stunde und Gerät.

Erfassen und Senden sind getrennt. Nach Schritt 6 liegt der Snapshot dauerhaft
vor; ob das Backend gerade erreichbar ist, spielt für die Erfassung keine Rolle
mehr. Genau das macht den Offline-Betrieb aus.

### Hardware

Ab 0.10.0, über WMI und die Registry. Jeder Bereich für sich: Was sich nicht
lesen lässt — auf einer VM etwa das TPM —, fehlt einfach. Die Abfrage läuft mit
Zeitlimit (`HangGuard`), ein hängender WMI-Anbieter hält den Durchlauf nicht auf.

| Bereich | Quelle |
|---|---|
| Gerät | `Win32_ComputerSystem`, `Win32_BIOS`, `Win32_SystemEnclosure`: Hersteller, Modell, Produktfamilie, SKU, Seriennummer, Gerätetyp, BIOS-Version und -Datum |
| Leistung | `Win32_Processor`, `Win32_PhysicalMemory`: Prozessor mit Kernen, Threads und Takt, Arbeitsspeicher mit Modulen |
| Datenträger | `MSFT_PhysicalDisk` (ohne USB, SD und virtuelle Platten), feste Laufwerke mit Grösse und freiem Platz, BitLocker aus `Win32_EncryptableVolume` |
| Sicherheit | `Win32_Tpm`, Secure Boot aus der Registry, Firmware-Typ über `GetFirmwareType` |
| Weiteres | `Win32_VideoController`, `MSFT_NetAdapter` (nur echte Adapter, ohne VPN und virtuelle), `WmiMonitorID`, Akku aus `BatteryStaticData` und `BatteryFullChargedCapacity` |

Gelesen wird höchstens einmal pro Stunde. Mitgeschickt wird die Hardware, wenn
sich ihr Fingerabdruck geändert hat, und sonst einmal am Tag. Der Fingerabdruck
lässt den freien Platz, den Verbindungszustand und die Geschwindigkeit der
Netzwerkadapter aus — die wechseln ständig. Der tägliche Versand bringt den
freien Platz trotzdem nach. Externe Monitore stehen nur drin, wenn sie beim
Erfassen angeschlossen waren.

### Neustart ausstehend

„Neustart ausstehend“ ist gesetzt, sobald eine dieser Quellen einen verlangt.
Ab 0.11.0 gehen die Quellen einzeln mit (`pendingRebootSources`):

| Quelle | Gelesen aus | Wer sie setzt |
|---|---|---|
| `windowsUpdate` | `WindowsUpdate\Auto Update\RebootRequired`, sonst WUApi `SystemInfo.RebootRequired` | nur Windows Update, auch Installationen über WiUpMo |
| `componentServicing` | `Component Based Servicing\RebootPending` | Windows-Updates, aber auch Windows-Features, optionale Komponenten, Sprachpakete, DISM |

`PendingFileRenameOperations` zählt bewusst nicht: Den setzt fast jede
Software-Installation, „Neustart ausstehend“ wäre damit fast immer wahr.

### Anmeldungen

Ab 0.11.1 meldet der Agent jede neue Sitzung an der Konsole oder per
Remotedesktop als Anmeldung. Massgeblich ist Ereignis 21 der Sitzungsverwaltung
(`TerminalServices-LocalSessionManager/Operational`, „Sitzungsanmeldung
erfolgreich“). Entsperren und das Wiederverbinden einer getrennten Sitzung
erzeugen es nicht.

Konto-SID und Art kommen aus dem Ereignis 4624 im Sicherheitsprotokoll, das bis
zu fünf Minuten vor der Sitzungsanmeldung für dasselbe Konto steht:
- **Anmeldetypen:** 2 (Konsole), 10 (Remotedesktop) und 11 (Konsole mit
  zwischengespeicherten Anmeldedaten, etwa unterwegs ohne Domänencontroller).
- **Anmeldeprozess:** `User32`.
- **Konten:** lokale und Domänenkonten (`S-1-5-21-…`) sowie Entra ID
  (`S-1-12-1-…`).

Eine Sitzung ohne passendes 4624 fällt weg.

0.11.0 las nur Ereignis 4624. Windows schreibt es aber auch beim Entsperren,
etwa mit Windows Hello, mit Typ 2 oder 11; es standen deshalb Dutzende
„Anmeldungen“ am Tag da. Das Backend verwirft, was 0.11.0 meldet. 0.11.1 liest
mit einer neuen Stelle in der Warteschlange (`session_logons_read_until`)
noch einmal von vorn und baut den Verlauf neu auf.

Gelesen wird beim Start und dann alle 15 Minuten, jeweils ab der zuletzt
gelesenen Sitzungsanmeldung. Beim ersten Mal reicht der Blick 90 Tage zurück,
soweit beide Protokolle so weit reichen. Pro Snapshot gehen höchstens 500
Anmeldungen mit, der Rest folgt mit den nächsten Durchläufen. Das Lesen läuft
mit Zeitlimit (`HangGuard`). Ist ein Protokoll nicht lesbar, warnt der Agent
einmal und versucht es beim nächsten Mal wieder.

### Angemeldete Benutzer

Ab 0.11.1 geht mit jedem Snapshot mit, wer gerade angemeldet ist, wie bei
`query user`: Sitzung, Konto mit SID, Konsole oder Remotedesktop, aktiv oder
getrennt, gesperrt, Anmeldezeit und letzte Eingabe. Die Angaben kommen aus
`WTSEnumerateSessions` und `WTSSessionInfoEx`, die SID aus dem Anmeldetoken
der Sitzung. Die letzte Eingabe führt Windows nur für Remotedesktop-Sitzungen.
An der Konsole liefert `WTSSessionInfoEx` einen veralteten Wert, oft älter als
die Anmeldung. Der Agent schickt ihn mit, das Backend verwirft ihn; der
Leerlauf bleibt an der Konsole leer, wie bei `query user`.

Zum Nachsehen von Hand, als Administrator:

```powershell
.\wiupmo-agent.exe --sessions   # wer gerade angemeldet ist
.\wiupmo-agent.exe --logons     # was als Anmeldung der letzten 14 Tage gemeldet würde
```

## Konfiguration

Drei Quellen, die einander in dieser Reihenfolge überschreiben:

1. `appsettings.json` neben der EXE
2. Umgebungsvariablen mit Präfix `WIUPMO_`, z. B. `WIUPMO_Agent__BackendUrl`
3. Aufrufparameter

| Schlüssel | Aufrufparameter | Standard | Bedeutung |
|---|---|---|---|
| `Agent:BackendUrl` | `--backend-url` | — | Basisadresse des Backends. Pflicht. |
| `Agent:EnrollmentToken` | `--enrollment-token` | — | Nur bis zur erstmaligen Registrierung nötig. |
| `Agent:DataDirectory` | `--data-directory` | `%ProgramData%\WiUpMo` | |
| `Agent:CheckIntervalMinutes` | `--interval-minutes` | 5 | Abstand regulärer Durchläufe. Wird vom Wert aus den Backend-Einstellungen überstimmt, sobald einer vorliegt. |
| `Agent:StartupDelaySeconds` | — | 90 | Wartezeit nach Dienststart. |
| `Agent:NetworkDebounceMinutes` | — | 5 | Mindestabstand netzwerkausgelöster Durchläufe. |
| `Agent:QueueMaxSnapshots` | — | 200 | Obergrenze der Warteschlange. |
| `Agent:QueueMaxAgeDays` | — | 30 | Höchstalter in der Warteschlange. |
| `Agent:SearchOnline` | `--search-online` | true | `false` liest nur den lokalen Zwischenspeicher. |
| `Agent:ComTimeoutSeconds` | — | 300 | Obergrenze der Update-Suche; der Suchprozess bekommt zwei Minuten dazu für Historie und installierte Updates. Kurze Abfragen an Windows Update und die Aufgabenplanung haben fest 60 s. |
| `Agent:SearchIntervalMinutes` | — | 60 | Abstand der Update-Suche, solange das Backend keinen vorgibt (ab 0.10.1). |
| `Agent:DownloadTimeoutMinutes` | — | 30 | Obergrenze für das Herunterladen einer neuen Fassung, Inhalt eingeschlossen. |
| `Agent:InstallTimeoutMinutes` | — | 180 | Obergrenze für einen Installationsauftrag, Download und Installation zusammen. |
| `Agent:UpdateVerificationMinutes` | — | 20 | Frist, in der sich eine neue Fassung bestätigen muss, sonst stellt der Updater zurück. |
| `Agent:SimulateWindowsUpdate` | — | false | **Nur für den Ende-zu-Ende-Test:** fragt Windows Update nicht ab. Im Betrieb nie setzen. |
| `Agent:SimulateWindowsUpdateFailure` | — | false | **Nur für den Ende-zu-Ende-Test:** Windows Update gilt als nicht lesbar, der Check-in geht ohne Update-Daten hinaus. Im Betrieb nie setzen. |
| `Agent:SimulateRestart` | — | false | **Nur für den Ende-zu-Ende-Test:** startet nicht neu, sondern legt `restart-simulated.txt` ab, und behandelt das Gerät als Arbeitsplatz, an dem niemand angemeldet ist — der Runner ist ein Windows Server. Im Betrieb nie setzen. |
| `Agent:InitialHistoryDays` | — | 90 | Rückblick beim allerersten Check-in. |
| `Agent:LogRetentionDays` | — | 14 | Aufbewahrung der Protokolldateien. |

## Ablage auf dem Gerät

Unter `%ProgramData%\WiUpMo`:

| Datei | Inhalt |
|---|---|
| `identity.dat` | Geräte-ID und Secret, mit DPAPI im Maschinenkontext verschlüsselt |
| `queue.db` | Offline-Warteschlange und Fortschrittsmarker der Historie |
| `install.json` | Stand eines Installationsauftrags, bis das Backend das Ergebnis hat |
| `restart.json` | Stand eines Neustart-Auftrags: Frist, Verschiebungen, noch nicht gemeldete Rückmeldungen |
| `update.json` | Stand eines Selbst-Updates, geteilt zwischen Dienst und Updater |
| `logs\agent-*.log` | Tagesrotierendes Protokoll des Dienstes |
| `logs\updater-*.log` | Protokoll des Updaters, nur wenn er etwas zu tun hatte |

Geht `identity.dat` verloren, registriert sich der Agent neu. Das Backend erkennt
das Gerät am Hostnamen wieder, die Historie bleibt erhalten.

Der Fortschrittsmarker liegt bewusst **in** `queue.db` und wird in derselben
Transaktion fortgeschrieben wie der Snapshot. Läge er daneben, könnte ein
Absturz zwischen beiden Schreibvorgängen dazu führen, dass Historieneinträge ein
zweites Mal gemeldet werden — und weil `device_update_events` im Backend rein
anhängend ist, entstünden daraus doppelte Ereignisse in der Zeitreihe.

## Protokollierung

Rollierende Tagesdatei unter `%ProgramData%\WiUpMo\logs\`. Zusätzlich gehen im
Dienstbetrieb **Warnungen und Fehler** ins Windows-Anwendungsprotokoll (Quelle
`WiUpMo Agent`). Bewusst nur diese: Das Ereignisprotokoll ist der Ort, an dem
ein Administrator nachsieht, der vom Agent nichts weiss — mit jedem
Vier-Stunden-Durchlauf vollgeschrieben wäre es dafür wertlos.

### Wenn Windows nicht antwortet

Ein hängender Aufruf wirft keinen Fehler, er kommt einfach nicht zurück. Bis
0.9.1 endete das Protokoll dann nach „Erfasse Update-Zustand", ohne Fehler und
ohne Hinweis, und das Gerät meldete sich nie wieder. Ab 0.9.2:

- Die Update-Suche läuft ab 0.10.1 in einem eigenen Prozess, den der Dienst
  nach dem Zeitlimit beendet. Jede Suche beginnt frisch. In 0.9.2 bis 0.10.0
  lief sie im Dienst, und ein einziger Aufruf, der nie zurückkam, sperrte jede
  weitere Suche bis zum Neustart des Agents — obwohl Windows Update neue
  Anfragen längst wieder beantwortete.
- Die kurzen Abfragen im Dienst (Neustart-Status, registrierte Update-Dienste,
  Aufgabenplanung, WMI) haben ein Zeitlimit von 60 s. Hängt eine, scheitern
  weitere an denselben Dienst sofort, mit einer Warnung, seit wann; nach einer
  halben Stunde darf ein neuer Versuch los, höchstens drei bleiben hängen.
- Ein Durchlauf, der nach 60 Minuten nicht fertig ist, schreibt einen Fehler
  ins Protokoll, einmal pro Stunde, solange er läuft.
- Der Download einer neuen Fassung hat ein Zeitlimit über den ganzen Inhalt,
  nicht nur bis zur ersten Antwort.

- Ist Windows Update nicht lesbar, geht der Check-in ab 0.9.3 trotzdem hinaus,
  nur ohne Update-Daten (`availableUpdates` fehlt). 0.9.2 legte diesen Snapshot
  zwar an, verwarf ihn aber beim Lesen aus der Warteschlange als unlesbar. Das Backend lässt die Update-Zustände
  dann, wie sie waren, und die Warnung „Update-Zustand nicht lesbar …“ steht
  ab dem nächsten Check-in unter „Agent-Zustand“ und bei den Störungen. Der
  Fortschritt der Historie bleibt stehen; der nächste vollständige Snapshot
  holt den Zeitraum nach.

Abhilfe auf dem Gerät: den Dienst `wuauserv` neu starten, sonst den Rechner.
Hilft beides nicht, die Windows-Update-Komponenten zurücksetzen.

## Rückgabewerte

| Wert | Bedeutung |
|---|---|
| 0 | Erfolgreich beendet |
| 1 | Fehler |
| 2 | Konfigurationsfehler bzw. fehlende Administratorrechte bei `--install` |

## Aufbau

| Datei | Aufgabe |
|---|---|
| `Program.cs` | Kommandos, Host, Serilog, Abhängigkeiten |
| `Worker.cs` | Dienstschleife: Intervall, Trigger, Fehlerbehandlung |
| `AgentCycle.cs` | Ein Durchlauf: erfassen, ablegen, übermitteln |
| `CheckinTrigger.cs` | Netzwerkereignisse mit Entprellung |
| `SnapshotCollector.cs` | Setzt den Snapshot aus den Einzelteilen zusammen |
| `Storage/SnapshotQueue.cs` | SQLite-Warteschlange und Fortschrittsmarker |
| `Storage/DeviceIdentityStore.cs` | Identität (DPAPI) |
| `Install/ServiceInstaller.cs` | `--install` / `--uninstall` |
| `Windows/Com.cs` | Späte Bindung an COM über IDispatch |
| `Windows/HangGuard.cs` | Zeitlimit für COM-Aufrufe an Windows-Dienste, höchstens ein hängender je Dienst |
| `Windows/WindowsUpdateReader.cs` | Offene Updates und Installationshistorie, über WUApi |
| `Windows/UpdateSearchProcess.cs` | Der Suchprozess `--wu-search`: sucht und antwortet als JSON |
| `Windows/UpdateScanner.cs` | Startet den Suchprozess, wartet und beendet ihn notfalls |
| `UpdateSearchSchedule.cs` | Wann gesucht wird: Abstand aus dem Backend, sofort nach Start und Installation |
| `Windows/WindowsUpdateInstaller.cs` | Suchen, Lizenz annehmen, herunterladen, installieren |
| `Installation/InstallJobRunner.cs` | Installationsaufträge annehmen, im Hintergrund ausführen, melden |
| `Installation/InstallMarker.cs` | Stand eines Auftrags in `install.json` |
| `Windows/UpdateSourceInspector.cs` | WSUS / Microsoft Update / Intune / Dual Scan |
| `Windows/HostInspector.cs` | Stammdaten und Neustart-Status mit Quellen |
| `Windows/HardwareInspector.cs` | Hardware über WMI und Registry |
| `HardwareReporter.cs` | Wann die Hardware mitgeht: bei Änderung und einmal am Tag |
| `Windows/LogonReader.cs` | Anmeldungen: Sitzungsanmeldung (Ereignis 21) mit SID und Art aus Ereignis 4624 |
| `LogonReporter.cs` | Wann Anmeldungen gelesen werden und ab wo |
| `Backend/BackendClient.cs` | HTTP gegen `/api/agent/v1/...` |
| `Contracts/` | Gegenstücke zu den Backend-DTOs, gemeinsame JSON-Einstellungen |

### Warum späte Bindung statt `COMReference`

Der typisierte Weg über `<COMReference>` scheidet aus: die MSBuild-Aufgabe
`ResolveComReference` gibt es nur im .NET-Framework-MSBuild aus Visual Studio,
nicht unter `dotnet build`. Das wäre eine Visual-Studio-Abhängigkeit für jeden
Build und jede CI.

Innerhalb der späten Bindung fiel die Wahl auf `Type.InvokeMember` statt
`dynamic` — der Aufruf ist damit eindeutig, vor allem bei indizierten
Eigenschaften wie `Item`, und das Publish zieht den C#-Laufzeitbinder nicht mit.

## Selbst-Update

Ab 0.8.0 liegt jede Version in einem eigenen Verzeichnis, und ein Update stellt
den Dienst nur noch um:

```
C:\Program Files\WiUpMo\
  appsettings.json          gemeinsame Einstellungen aller Versionen
  wiupmo-updater.exe        Kopie, die umstellt und notfalls zurückstellt
  versions\0.8.0\wiupmo-agent.exe
  versions\0.8.1\wiupmo-agent.exe   ← binPath des Dienstes
```

Umgestellt wird per `sc config binPath`. Es werden keine Dateien mehr
getauscht: Eine gesperrte Datei, ein halber Tausch oder ein Virenscanner, der
die neue EXE gerade liest, können nichts mehr kaputt machen. Die vorige Version
bleibt unangetastet daneben liegen; der Rücktausch ist nur der Pfad zurück.
Nach einer bestätigten Umstellung bleiben die laufende und die vorige Version,
alles Ältere wird entfernt.

Der Updater ist eine **Kopie** (`wiupmo-updater.exe`), weil er den Dienst
anhalten muss und dabei nicht selbst der Dienst sein kann. Er läuft auf zwei
Wegen als SYSTEM:

- **sofort**: Der Dienst startet ihn, sobald die neue Fassung bereitliegt;
- **alle 5 Minuten** über den geplanten Task `WiUpMo Agent Updater` — als
  Rückfall und als Wächter, der eine nicht bestätigte Fassung zurücknimmt.

Ein globaler Mutex sorgt dafür, dass nie zwei Updater gleichzeitig arbeiten.
Netzwerkzugriff hat der Updater keinen.

### Ablauf

Dienst und Updater reden ausschliesslich über `%ProgramData%\WiUpMo\update.json`
miteinander.

| Zustand | Wer handelt | Was passiert |
|---|---|---|
| — | Dienst | Auftrag in der Check-in-Antwort: Binary nach `versions\<Version>\` laden, SHA-256 prüfen, Marker `pendingSwap` mit Ziel- und Herkunftspfad, `installing` melden, Updater starten |
| `pendingSwap` | Updater | Dienst anhalten, Marker `verifying` mit Frist (20 min), `binPath` auf die neue EXE, Dienst starten. Startet sie nicht: sofort zurück |
| `verifying` | Dienst | Nach dem **ersten vollständigen Durchlauf** in der Zielversion: Marker `verified` |
| `verifying`, Frist abgelaufen | Updater | `binPath` zurück, Dienst starten, Marker `rolledBack` mit Begründung |
| `verified` / `rolledBack` | Dienst | Ergebnis ans Backend melden, Marker entfernen, aufräumen, Updater-Kopie nachziehen |

### Regeln, die aus Fehlern im Feld kommen

- **Der Dienst wird nie angehalten zurückgelassen.** Ein Fehler zwischen
  Anhalten und Starten ließ ein Gerät früher verstummen, bis jemand von Hand
  eingriff. Jeder Ausgang des Updaters startet den Dienst wieder.
- **Kurze Sperren werden ausgesessen.** Dateioperationen werden bis zu 30
  Sekunden lang wiederholt; ein Schritt höchstens sechsmal, dann wird mit dem
  letzten Fehler als Grund aufgegeben.
- **Der Updater schreibt ein eigenes Protokoll** (`logs\updater-*.log`). Die
  Aufgabenplanung zeichnet die Konsole nicht auf; ein gescheiterter Tausch
  hinterließ früher keine Spur. Warnungen und Fehler daraus gehen mit der
  Selbstauskunft ans Backend und stehen im Agent-Protokoll als „Updater: …“.
- **Bestätigt wird nach dem ersten Durchlauf, nicht beim Start.** Eine
  Fassung, die startet, aber im Durchlauf scheitert, nimmt der Updater zurück.
  Solange eine Bestätigung aussteht, entfällt die Startverzögerung.
- **Die Updater-Kopie wird nachgezogen.** Bis 0.8.0 blieb sie auf dem Stand der
  Installation, und ihre Fehler waren nicht zu beheben. Jetzt ersetzt eine
  bestätigte neuere Version sie — nur aufwärts, und nur unter dem Mutex.
- **Die Selbstauskunft enthält den Task**: eingeschaltet, letzter Lauf,
  Ergebnis. Fehlt er oder scheitert er, steht das im Gerätedetail.

### Übergang von älteren Versionen

Geräte vor 0.8.0 haben die EXE im Programmverzeichnis und einen Updater, der
nur Dateien tauschen kann. Der Dienst nutzt den neuen Weg deshalb nur, wenn
die Updater-Kopie ihn beherrscht (ab 0.8.0). Ein älterer Updater fände die
bereitgelegte Datei nicht am alten Ort und würde den Auftrag verwerfen.

Das Update **auf** 0.8.0 läuft also noch als Dateitausch durch den alten
Updater. Danach zieht 0.8.0 die Updater-Kopie nach, und ab dem nächsten Update
gilt der neue Weg — dabei zieht der Dienst in `versions\` um. Der Updater ab
0.8.0 beherrscht den alten Dateitausch weiterhin, mit denselben Regeln wie
oben, etwa nach einem Rücktausch auf eine ältere Version. `--install` legt
neue Installationen gleich unter `versions\` an und stellt bestehende um.

### Warum `verified` ein eigener Zustand ist

Die lokale Bestätigung ist bewusst vom Melden ans Backend getrennt. Wäre sie es
nicht, würde ein unerreichbares Backend dazu führen, dass der Updater nach
Ablauf der Frist eine einwandfrei laufende neue Version zurückdreht — bei einem
Laptop im Homeoffice der Normalfall, nicht die Ausnahme. Der Dienst setzt
`verified` deshalb ohne jeden Netzwerkzugriff, und der Updater lässt ab diesem
Zustand die Finger davon.

### Der Task auf Notebooks

Bis 0.7.1 legte `--install` den Task mit `schtasks /SC MINUTE` an. Damit
übernimmt er die Voreinstellungen der Aufgabenplanung: Er startet nicht im
Akkubetrieb, und ein Lauf, der in den Ruhezustand fällt, wird nicht
nachgeholt. Auf Notebooks blieben Selbst-Updates deshalb in `pendingSwap`
stehen, bis der Dienst sie nach zwei Stunden aufgab („Vermutlich läuft der
Updater-Task nicht“). Am Netzteil tauschte derselbe Updater in Minuten.

Ab 0.7.2:

- Der Task entsteht aus einer XML-Definition (`Install/UpdaterTask.cs`): läuft
  auch am Akku, holt verpasste Läufe nach (`StartWhenAvailable`), höchstens
  30 Minuten je Lauf, keine zweite Instanz.
- Der Dienst prüft den Task bei jedem Start und ersetzt ihn, wenn er fehlt
  oder noch die alten Bedingungen hat. Installationen von vor 0.7.2 werden so
  ohne erneutes `--install` korrigiert.
- Ein überfälliger Marker (älter als zwei Stunden) wird erst aufgegeben, wenn
  der laufende Dienst ihn in sechs Durchläufen gesehen hat. Nach dem
  Aufwachen bekommt der Task so zuerst seine Gelegenheit.

Geräte mit älterem Agent brauchen dafür **einen** erfolgreichen Tausch nach
den alten Regeln: wach und am Netzteil, bis der Task gelaufen ist.

### Bei einer nicht passenden Prüfsumme

wird abgebrochen, nicht getauscht. Eine Datei unbekannter Herkunft als Dienst
unter `LocalSystem` zu starten wäre der schlimmste denkbare Ausgang dieses
Vorgangs.

## Ende-zu-Ende-Test

Das Selbst-Update lässt sich nur auf echtem Windows prüfen: als Dienst, mit
geplantem Task, mit Dateisperren und Virenscanner. Der Workflow
`.github/workflows/agent-e2e.yml` tut das auf einem Windows-Runner von GitHub,
bei jeder Änderung unter `agent/` und von Hand.

Er baut drei Fassungen aus dem aktuellen Stand — A, B und eine absichtlich
defekte C (`-p:WiUpMoE2EBroken=true`, nur beim Bauen setzbar) — und eine alte
aus dem Feld (0.6.0, Commit `2c66f06`). `e2e/run-e2e.ps1` spielt dann gegen
ein Test-Backend (`e2e/fake-backend.mjs`) durch:

| Schritt | Geprüft |
|---|---|
| Alte Fassung installieren | Dienst am alten Ort, Check-in |
| Update auf A | Dateitausch durch den alten Updater, Updater-Kopie nachgezogen, Task läuft auch am Akku |
| Update auf B | Umstellen per `binPath` nach `versions\`, vorige Fassung bleibt, Updater-Protokoll |
| Update auf C (defekt) | bestätigt sich nicht, wird nach der Frist zurückgenommen, `failed` mit Begründung |
| Deinstallation, Neuinstallation von A | gleich unter `versions\`, nichts am alten Ort, neue Registrierung |
| Neustart auf Anforderung | simuliert: ohne angemeldeten Benutzer sofort, `restarting` gemeldet, Auftrag abgelegt |
| Windows Update nicht lesbar | mit `SimulateWindowsUpdateFailure`: Check-in kommt ohne `availableUpdates` an, Warnung im Protokoll, kein Snapshot verworfen |
| Hardware | nach der Neuinstallation mit dem ersten Check-in: Prozessor, Arbeitsspeicher, Laufwerke |
| Neustart-Quellen | gemeldet, nur bekannte Werte, „Neustart ausstehend“ passt dazu |
| Anmeldungen | Protokolle lesbar; nie mehr als Sitzungsanmeldungen mit passendem 4624, nur echte Konten |
| Angemeldete Benutzer | Liste kommt mit, nur bekannte Zustände |
| Suchprozess | `--wu-search --offline` echt auf dem Runner: Antwort als JSON, mit Liste oder mit Fehlermeldung |

Die Protokolle von Agent und Updater, `sc qc`, die Task-Definition und der
Zustand des Test-Backends hängen am Lauf als Artefakt `agent-e2e`.

Für den Test setzt das Skript vier Einstellungen in die `appsettings.json`:
keine Startverzögerung, `SimulateWindowsUpdate`, `SimulateRestart` und eine
Bestätigungsfrist von 2 Minuten. Die Meldung beim Benutzer prüft der Test nicht —
auf dem Runner ist niemand angemeldet; dafür gibt es die Vorschau (siehe unten). Echte Update-Installationen prüft der Test nicht — dafür braucht es
ein Gerät mit offenen Updates.

## Installationsaufträge

Ab 0.7.0 installiert der Agent offene Updates auf Auftrag aus der Oberfläche.
Der Auftrag kommt wie das Selbst-Update mit der Check-in-Antwort
(`installRequest`), und zwar erst ab dem gewählten Zeitpunkt — was ankommt, ist
fällig.

Installiert wird über Windows Update aus der Quelle des Geräts. Der Agent sucht
unmittelbar davor noch einmal und nimmt nur, was Windows dann anbietet; am WSUS
also nur Freigegebenes. **Der Agent startet dabei nie selbst neu.** Verlangt
ein Update einen Neustart, steht das im Ergebnis und im nächsten Snapshot. Hat
die Installation „Neustart danach anfordern“ gesetzt, legt das Backend mit dem
Ergebnis sofort einen Neustart-Auftrag an (siehe unten). Der kommt wie jeder
andere mit dem nächsten Check-in, mit Verschieben und Frist.

| Schritt | Was passiert |
|---|---|
| Annehmen | Nur, wenn kein anderer Auftrag läuft, kein Selbst-Update ansteht und Windows nicht selbst installiert. Sonst bleibt der Auftrag im Backend „zugestellt" und kommt beim nächsten Check-in wieder. |
| Neustart ausstehend | Verlangt Windows vor weiteren Installationen einen Neustart, scheitert der Auftrag sofort mit dieser Begründung. |
| Start | `install.json` anlegen, `running` melden. Antwortet das Backend mit 404 — inzwischen abgebrochen —, wird nicht installiert. |
| Ausführen | Im Hintergrund: suchen, Lizenz annehmen, herunterladen, installieren (`AllowSourcePrompts` aus, `ForceQuiet` an). Zeitlimit `InstallTimeoutMinutes`. |
| Melden | `done`, wenn alles Angebotene installiert ist, sonst `failed` — mit dem Ergebnis je Update. Danach sofort ein Durchlauf, damit der neue Stand im Backend steht. |

Während einer Installation sucht der Agent nicht — die Suche wartete auf Windows
und liefe ins Zeitlimit —, meldet aber weiter. Ein Selbst-Update wartet bis zum
Ende.

`install.json` ist der Grund, warum kein Auftrag verloren geht: Wird der Dienst
mittendrin beendet, meldet er ihn beim nächsten Start als unterbrochen. Ist das
Backend beim Abschluss nicht erreichbar, holt der nächste Durchlauf die Meldung
nach.

Vor dem ersten Auftrag auf einem Gerät zeigt `wiupmo-agent.exe --install-probe`
(als Administrator), ob der Weg trägt. Mit `--once` bleibt der Prozess bis zum
Ende einer angenommenen Installation offen.


## Neustart auf Anforderung

Ab 0.9.0 startet der Agent auf Anforderung aus der Oberfläche neu — für ein Gerät
oder eine Auswahl, nie für Server. Der Auftrag kommt mit der Check-in-Antwort
(`restartRequest`) samt den Regeln, nach denen der Benutzer verschieben darf; sie
stehen unter Einstellungen → Betrieb und gelten so, wie sie beim Anlegen waren.

| Lage | Was passiert |
|---|---|
| Niemand angemeldet | Sofort neu starten. Ab 0.11.2 erst 5 Minuten nach dem Systemstart: Wer den Rechner eben eingeschaltet hat, meldet sich in der Zeit an und bekommt die Meldung statt eines Neustarts am Anmeldebildschirm. |
| Angemeldet, Sitzung getrennt | Dort lässt sich nichts zeigen. Die Frist läuft; die Meldung kommt, sobald jemand zurück ist, an ihrem Ende wird neu gestartet. |
| Jemand aktiv | Meldung mit „Jetzt neu starten" und den Wahlen zum Verschieben. Sind die Verschiebungen aufgebraucht oder ist die Frist um, nur noch der letzte Countdown. |
| Server | Abgelehnt mit Begründung — das Backend legt für Server gar keinen Auftrag an, der Agent prüft den Produkttyp ein zweites Mal. |

Die Frist beginnt mit der ersten Meldung. Wahlen, die über sie hinausgingen,
fallen weg; bleibt keine, wird bis zur Frist verschoben.

Ausserdem fordert das Backend den Neustart selbst an, wenn eine Installation
„Neustart danach anfordern“ gesetzt hat und ein installiertes Update einen
verlangt:
- **Anforderung:** Grund „Updates abschliessen“. Die Neustarts einer
  Installation teilen sich eine Anforderung.
- **Ausnahmen:** Server und Agents vor 0.9.0 bekommen keinen Auftrag; der
  Grund steht am Installationsauftrag. Steht schon ein Neustart offen, verweist
  der Installationsauftrag auf diesen.
- **Erledigt** ist der Auftrag mit jedem Systemstart nach dem Beginn der
  Installation, auch wenn das Gerät neu startet, bevor es den Auftrag abholt.
  Für den Agent selbst ändert sich nichts.

#### BitLocker (ab 0.11.2)

Beim Neustart nach einer Installation setzt der Agent BitLocker auf dem
Systemlaufwerk für genau einen Neustart aus, wenn es für die Installation
gewählt ist (vorbelegt aus Einstellungen → Betrieb → Neustarts, Vorgabe an).
- **Aussetzen:** Über WMI (`Win32_EncryptableVolume.DisableKeyProtectors`, `RebootCount = 1`),
  unmittelbar vor `shutdown.exe`. Das Gerät startet ohne PIN; danach schaltet Windows den
  Schutz selbst wieder ein.
- **Nachkontrolle:** Was er ausgesetzt hat, merkt sich der Agent in
  `bitlocker-suspended.json`. Nach dem Start prüft er, ob der Schutz wieder an ist, schaltet
  ihn sonst selbst ein und meldet beides in den Verlauf des Auftrags (Rückmeldung `info`).
- **Scheitert der Neustart** nach dem Aussetzen, schaltet er den Schutz sofort wieder ein.
- **Im Verlauf** steht in der Notiz zu „startet neu“, ob ausgesetzt wurde oder warum nicht.
- **Agent-Update mitten im Auftrag (ab 0.11.3):** Die Angaben des Auftrags gelten in der Fassung
  des jüngsten Check-ins, nicht in der gespeicherten des Vorgängers — der kannte „aussetzen“
  vielleicht noch nicht. Nach dem Start eines Agents wird erst nach dem ersten Check-in gezeigt
  oder neu gestartet.
- **Abwägung:** Solange der Schutz ausgesetzt ist, liegt der Schlüssel unverschlüsselt auf
  der Platte — vom Einleiten des Neustarts bis Windows fertig ist.

Die Meldung beim Benutzer sagt, ob nach dem Neustart der BitLocker-PIN nötig ist
oder diesmal nicht. Sie tut das nur, wenn das Laufwerk mit TPM und PIN geschützt ist.

Der Dienst läuft als LocalSystem in Sitzung 0 und kann selbst nichts zeigen. Er
startet deshalb dieselbe EXE mit `--restart-prompt` im Konto des Benutzers, in
dessen Sitzung, und spricht mit ihr über eine Named Pipe, die nur dieser
Benutzer und das System öffnen dürfen. Die Meldung hat keine Adminrechte und
meldet nur die Wahl; neu startet ausschliesslich der Dienst, über
`shutdown.exe /r /t 30 /d p:2:17` mit einem Kommentar — im Ereignisprotokoll
als Ereignis 1074 nachvollziehbar.

### Die Meldung

Überschrift, der Satz zur Frist und die Schaltflächen sind fest. Den Text
dazwischen legt man unter Einstellungen → Betrieb fest (ab 0.9.1), mit
Platzhaltern:

| Platzhalter | Wird zu |
|---|---|
| `{grund}` | Grund aus dem Auftrag |
| `{frist}` | „heute um 14:00 Uhr", „morgen um 08:00 Uhr" oder „am Fr., 07.11. um 14:00 Uhr" |
| `{verschiebungen}` | wie oft noch verschoben werden darf |
| `{computer}` | Computername |
| `{benutzer}` | Anmeldename des Benutzers |

Eine Zeile, deren Platzhalter alle leer bleiben — etwa `Grund: {grund}` ohne
Grund —, fällt weg. Unbekannte Platzhalter bleiben stehen, wie sie sind.
Agents vor 0.9.1 zeigen ihren festen Text.

Die Meldung bleibt im Vordergrund und lässt sich weder schliessen noch
minimieren, nimmt aber nicht den Fokus: Wer gerade tippt, würde sonst mit Leer-
oder Eingabetaste ungewollt neu starten. Stattdessen blinkt sie in der
Taskleiste, und nach dem Aktivieren zählen Tasten erst nach einer Sekunde. Der
Fokus liegt auf der Auswahl zum Verschieben, nicht auf „Jetzt neu starten".
Hell oder dunkel folgt der Einstellung für Apps; der letzte Countdown zeigt die
Restzeit gross mit Balken, in der letzten Minute in Warnfarbe, und kündigt sich
mit einem Signalton an.

### Rückmeldungen

Jeder Schritt geht ans Backend (`/restart-result`): gezeigt, verschoben bis wann
und von wem, eingeleitet, gescheitert. Ob der Neustart geklappt hat, entscheidet
das Backend am nächsten gemeldeten Systemstart. Wird der Auftrag im Backend
abgebrochen, schliesst sich eine offene Meldung beim nächsten Check-in.

Wie die Meldung aussieht, zeigt die Vorschau — ohne Dienst und ohne Folgen,
auch ohne Adminrechte:

```powershell
.\wiupmo-agent.exe --restart-prompt-preview          # mit Verschieben
.\wiupmo-agent.exe --restart-prompt-preview --final  # letzter Countdown
```
