using System.Globalization;
using Microsoft.Extensions.Logging;
using Microsoft.Win32;
using WiUpMo.Agent.Contracts;

namespace WiUpMo.Agent.Windows;

/// <summary>
/// Stammdaten des Rechners und der Neustart-Status.
/// </summary>
public sealed class HostInspector(ILogger<HostInspector> logger)
{
    private const string CurrentVersion = @"SOFTWARE\Microsoft\Windows NT\CurrentVersion";

    private const string ComponentBasedServicing =
        @"SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending";

    private const string AutoUpdateReboot =
        @"SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired";

    /// <summary>
    /// Wer sich zuletzt am Anmeldebildschirm angemeldet hat, ob an der Konsole
    /// oder per Remotedesktop. Windows haelt es fuer die Vorbelegung des
    /// Anmeldebildschirms fest.
    /// </summary>
    private const string LogonUi = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Authentication\LogonUI";

    /// <summary>Ab diesem Build heisst das System Windows 11.</summary>
    private const int FirstWindows11Build = 22000;

    public HostInfo Read()
    {
        // Ausdruecklich die 64-Bit-Sicht: unter einem 32-Bit-Prozess landete
        // man sonst in der WOW6432Node-Umleitung und laese veraltete Werte.
        using RegistryKey hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        using RegistryKey? key = hklm.OpenSubKey(CurrentVersion);

        string? productName = key?.GetValue("ProductName") as string;
        string? displayVersion = key?.GetValue("DisplayVersion") as string
            ?? key?.GetValue("ReleaseId") as string;
        string? currentBuild = key?.GetValue("CurrentBuild") as string;
        int? ubr = key?.GetValue("UBR") as int?;

        int build = int.TryParse(currentBuild, CultureInfo.InvariantCulture, out int parsed) ? parsed : 0;

        (string? logonUser, string? logonDisplayName) = ReadLastLogon(hklm);

        return new HostInfo
        {
            Hostname = Limits.Truncate(Environment.MachineName, Limits.Hostname),
            OsName = Limits.TruncateOrNull(CorrectProductName(productName, build), Limits.OsName),
            OsVersion = Limits.TruncateOrNull(displayVersion, Limits.OsVersion),
            OsBuild = Limits.TruncateOrNull(FormatBuild(currentBuild, ubr), Limits.OsBuild),

            // Bleibt in Phase 1 leer; die Zuordnung zum AD-Computerkonto stellt
            // der AD-Abgleich des Backends her (Phase 3).
            AdObjectGuid = null,

            LastLogonUser = Limits.TruncateOrNull(logonUser, Limits.LogonUser),
            LastLogonDisplayName = Limits.TruncateOrNull(logonDisplayName, Limits.LogonUser),
            LastBootAt = ReadLastBoot(),
        };
    }

    /// <summary>
    /// Aus der Laufzeit seit dem Systemstart (<c>GetTickCount64</c>). Sie zaehlt
    /// Schlaf- und Ruhezustand mit und ergibt deshalb denselben Zeitpunkt wie
    /// <c>Win32_OperatingSystem.LastBootUpTime</c> — ohne WMI. Ein Hochfahren
    /// mit Schnellstart setzt sie nicht zurueck; fuer Windows Update ist das
    /// auch kein Neustart. Auf die Sekunde gekuerzt, damit der Wert zwischen
    /// zwei Durchlaeufen nicht um Millisekunden springt.
    /// </summary>
    private static DateTimeOffset ReadLastBoot()
    {
        DateTimeOffset boot = DateTimeOffset.UtcNow - TimeSpan.FromMilliseconds(Environment.TickCount64);
        return new DateTimeOffset(boot.Ticks - (boot.Ticks % TimeSpan.TicksPerSecond), TimeSpan.Zero);
    }

    /// <summary>
    /// <c>LastLoggedOnUser</c> traegt das Konto mit Domaene, bei lokalen Konten
    /// mit <c>.\</c>. Fehlt es, steht derselbe Wert oft noch unter
    /// <c>LastLoggedOnSAMUser</c>. Ohne Anmeldung seit der Installation gibt es
    /// beides nicht — dann bleibt die Angabe leer.
    /// </summary>
    private (string? User, string? DisplayName) ReadLastLogon(RegistryKey hklm)
    {
        try
        {
            using RegistryKey? key = hklm.OpenSubKey(LogonUi);
            string? user = key?.GetValue("LastLoggedOnUser") as string
                ?? key?.GetValue("LastLoggedOnSAMUser") as string;
            string? displayName = key?.GetValue("LastLoggedOnDisplayName") as string;

            return string.IsNullOrWhiteSpace(user) ? (null, null) : (user, displayName);
        }
        catch (Exception ex) when (ex is System.Security.SecurityException or UnauthorizedAccessException or IOException)
        {
            logger.LogDebug("Der zuletzt angemeldete Benutzer liess sich nicht lesen: {Fehler}", ex.Message);
            return (null, null);
        }
    }

    /// <summary>
    /// Auf Windows 11 steht in <c>ProductName</c> weiterhin "Windows 10" — ein
    /// bekannter Fehler von Microsoft, der nie korrigiert wurde. Ohne diese
    /// Korrektur waere die Auswertung "Verteilung OS-Build" unbrauchbar.
    /// </summary>
    private static string? CorrectProductName(string? productName, int build)
    {
        if (string.IsNullOrWhiteSpace(productName))
        {
            return null;
        }

        return build >= FirstWindows11Build
            ? productName.Replace("Windows 10", "Windows 11", StringComparison.OrdinalIgnoreCase)
            : productName;
    }

    /// <summary>
    /// Build und Revision zusammen, etwa <c>26100.2314</c>. Erst die Revision
    /// macht sichtbar, wer beim monatlichen kumulativen Update haengengeblieben
    /// ist — die reine Build-Nummer aendert sich dabei nicht.
    /// </summary>
    private static string? FormatBuild(string? currentBuild, int? ubr)
    {
        if (string.IsNullOrWhiteSpace(currentBuild))
        {
            return null;
        }

        return ubr is null
            ? currentBuild
            : $"{currentBuild}.{ubr.Value.ToString(CultureInfo.InvariantCulture)}";
    }

    /// <summary>
    /// Server werden nicht auf Anforderung neu gestartet — das Backend legt fuer
    /// sie keinen Auftrag an, der Agent prueft es hier ein zweites Mal, falls die
    /// gemeldete Betriebssystem-Angabe fehlt oder nicht stimmt. Gelesen wird der
    /// Produkttyp: <c>WinNT</c> ist ein Arbeitsplatz, alles andere ein Server
    /// oder Domaenencontroller.
    /// </summary>
    public bool IsServer()
    {
        using RegistryKey hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        using RegistryKey? key = hklm.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\ProductOptions");
        string? productType = key?.GetValue("ProductType") as string;
        return productType is not null && !productType.Equals("WinNT", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Wer einen Neustart verlangt, getrennt nach Herkunft; leer, wenn keiner
    /// aussteht. "Neustart ausstehend" ist, sobald eine Quelle da ist.
    ///
    /// <list type="bullet">
    /// <item><see cref="PendingRebootSource.WindowsUpdate"/>: der Schluessel des
    /// automatischen Updates oder die WUApi. Beides setzt nur Windows Update —
    /// auch fuer Installationen ueber WiUpMo.</item>
    /// <item><see cref="PendingRebootSource.ComponentServicing"/>: der
    /// Wartungsstack (CBS). Den setzen Windows-Updates, aber auch Windows-Features,
    /// optionale Komponenten, Sprachpakete und DISM.</item>
    /// </list>
    ///
    /// Die WUApi wird nur gefragt, wenn der Schluessel fehlt: Sie kann haengen,
    /// der Schluessel nicht.
    ///
    /// <c>PendingFileRenameOperations</c> bleibt bewusst aussen vor: den setzt
    /// nahezu jede Softwareinstallation, das Ergebnis waere fast immer "true"
    /// und die Auswertung damit wertlos.
    /// </summary>
    public IReadOnlyList<string> ReadPendingRebootSources()
    {
        using RegistryKey hklm = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);

        var sources = new List<string>(2);
        if (KeyExists(hklm, AutoUpdateReboot) || IsRebootRequiredByWindowsUpdate())
        {
            sources.Add(PendingRebootSource.WindowsUpdate);
        }

        if (KeyExists(hklm, ComponentBasedServicing))
        {
            sources.Add(PendingRebootSource.ComponentServicing);
        }

        return sources;
    }

    private bool IsRebootRequiredByWindowsUpdate()
    {
        try
        {
            return HangGuard.WindowsUpdate.Run(
                ReadRebootRequired, HangGuard.Quick, "Die Abfrage des Neustart-Status");
        }
        catch (WindowsUpdateException ex)
        {
            logger.LogWarning("Neustart-Status nicht ueber WUApi ermittelbar: {Fehler}", ex.Message);
            return false;
        }
    }

    private static bool ReadRebootRequired()
    {
        object? systemInfo = null;
        try
        {
            systemInfo = Com.Create("Microsoft.Update.SystemInfo");
            return Com.TryGetBool(systemInfo, "RebootRequired");
        }
        finally
        {
            Com.Release(systemInfo);
        }
    }

    private static bool KeyExists(RegistryKey root, string path)
    {
        try
        {
            using RegistryKey? key = root.OpenSubKey(path);
            return key is not null;
        }
        catch (Exception ex) when (ex is System.Security.SecurityException or UnauthorizedAccessException)
        {
            return false;
        }
    }
}
