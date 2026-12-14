using System.Globalization;
using System.Management;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using WiUpMo.Agent.Backend;
using WiUpMo.Agent.Contracts;
using WiUpMo.Agent.Storage;
using WiUpMo.Agent.Update;

namespace WiUpMo.Agent.Windows;

/// <summary>
/// Setzt BitLocker auf dem Systemlaufwerk fuer genau einen Neustart aus — beim
/// Neustart nach einer Installation, damit das Geraet ohne PIN hochfaehrt und
/// Windows das Update abschliessen kann. Danach schaltet Windows den Schutz
/// selbst wieder ein (<c>DisableKeyProtectors(RebootCount = 1)</c>).
///
/// Solange er ausgesetzt ist, liegt der Schluessel unverschluesselt auf der
/// Platte. Der Agent prueft deshalb nach dem Start, ob der Schutz wieder aktiv
/// ist, schaltet ihn sonst selbst ein und meldet beides in den Verlauf des
/// Neustart-Auftrags. Was er ausgesetzt hat, merkt er sich in einer Datei, die
/// den Neustart ueberdauert.
/// </summary>
public sealed class BitLockerGuard(AgentPaths paths, ILogger<BitLockerGuard> logger)
{
    private const string Namespace = @"\\.\root\CIMV2\Security\MicrosoftVolumeEncryption";

    /// <summary>WMI kann haengen; dann lieber mit PIN neu starten als gar nicht.</summary>
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(60);

    /// <summary>So lange versucht der Agent nach dem Start, die Rueckmeldung loszuwerden.</summary>
    private static readonly TimeSpan GiveUpAfter = TimeSpan.FromDays(14);

    private sealed record Marker(string JobId, DateTimeOffset At);

    private string MarkerPath => Path.Combine(paths.DataDirectory, "bitlocker-suspended.json");

    private static string SystemDrive => (Environment.GetEnvironmentVariable("SystemDrive") ?? "C:").TrimEnd('\\');

    /// <summary>
    /// Vor dem Neustart. Gibt den Satz fuer den Verlauf zurueck — auch wenn nichts
    /// ausgesetzt wurde, damit dort steht, warum der PIN doch kam.
    /// </summary>
    public string SuspendForRestart(string jobId, bool simulate)
    {
        try
        {
            return HangGuard.Wmi.Run(() => SuspendNow(jobId, simulate), Limit, "Das Aussetzen von BitLocker");
        }
        catch (Exception ex) when (ex is ManagementException or UnauthorizedAccessException or WindowsUpdateException
                                      or System.Runtime.InteropServices.COMException or IOException)
        {
            logger.LogWarning("BitLocker liess sich nicht aussetzen, Neustart mit PIN: {Fehler}", ex.Message);
            return Limits.Truncate($"BitLocker nicht ausgesetzt: {ex.Message.Trim()}", 160);
        }
    }

    /// <summary>
    /// Der Hinweis fuer die Meldung beim Benutzer — nur, wenn der Start einen PIN
    /// verlangt (TPM mit PIN). Null, wenn nicht oder wenn es sich nicht lesen
    /// laesst: Dann steht lieber nichts da als etwas Falsches.
    /// </summary>
    public string? PromptNotice(bool suspendPlanned)
    {
        try
        {
            bool pin = HangGuard.Wmi.Run(RequiresPin, Limit, "Die Abfrage von BitLocker");
            if (!pin) return null;

            return suspendPlanned
                ? "Für diesen Neustart ist kein BitLocker-PIN nötig, danach ist der Schutz wieder aktiv. "
                  + "Startet Windows für das Update mehrmals neu, kann der PIN danach doch noch kommen."
                : "Beim Neustart fragt der Computer nach Ihrem BitLocker-PIN. Bleiben Sie in der Nähe: "
                  + "Für Updates startet Windows teils mehrmals neu, und ohne PIN fährt der Computer wieder herunter.";
        }
        catch (Exception ex) when (ex is ManagementException or UnauthorizedAccessException or WindowsUpdateException
                                      or System.Runtime.InteropServices.COMException or IOException)
        {
            logger.LogInformation("BitLocker fuer die Meldung nicht lesbar: {Fehler}", ex.Message);
            return null;
        }
    }

    /// <summary>
    /// Schutz an und eine Schutzvorrichtung mit PIN: TPM und PIN (4) oder TPM,
    /// PIN und Startschluessel (6).
    /// </summary>
    private static bool RequiresPin()
    {
        if (ProtectionStatus() != 1) return false;

        using ManagementObject volume = SystemVolume();
        foreach (uint type in new uint[] { 4, 6 })
        {
            using ManagementBaseObject input = volume.GetMethodParameters("GetKeyProtectors");
            input["KeyProtectorType"] = type;
            using ManagementBaseObject output = volume.InvokeMethod("GetKeyProtectors", input, null);
            if (output["VolumeKeyProtectorID"] is string[] { Length: > 0 })
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>Scheitert der Neustart danach doch, gleich wieder einschalten.</summary>
    public void ResumeNow()
    {
        try
        {
            HangGuard.Wmi.Run(() => { Invoke("EnableKeyProtectors", null); return true; }, Limit, "Das Einschalten von BitLocker");
            File.Delete(MarkerPath);
            logger.LogInformation("BitLocker wieder eingeschaltet, der Neustart fand nicht statt.");
        }
        catch (Exception ex) when (ex is ManagementException or UnauthorizedAccessException or WindowsUpdateException
                                      or System.Runtime.InteropServices.COMException or IOException)
        {
            logger.LogWarning("BitLocker liess sich nicht wieder einschalten: {Fehler}", ex.Message);
        }
    }

    /// <summary>
    /// Nach dem Neustart: Ist der Schutz wieder aktiv? Sonst einschalten. Und in
    /// den Verlauf des Auftrags melden. Ohne vorheriges Aussetzen nichts zu tun.
    /// </summary>
    public async Task FollowUpAsync(BackendClient backend, DeviceIdentity? identity, CancellationToken ct)
    {
        Marker? marker = ReadMarker();
        if (marker is null || LastBoot() <= marker.At)
        {
            return;
        }

        if (DateTimeOffset.UtcNow - marker.At > GiveUpAfter || identity is null)
        {
            if (identity is null) return;
            File.Delete(MarkerPath);
            return;
        }

        string note;
        try
        {
            note = HangGuard.Wmi.Run(EnsureOn, Limit, "Die Pruefung von BitLocker");
        }
        catch (Exception ex) when (ex is ManagementException or UnauthorizedAccessException or WindowsUpdateException
                                      or System.Runtime.InteropServices.COMException or IOException)
        {
            logger.LogWarning("BitLocker-Status nach dem Neustart nicht lesbar: {Fehler}", ex.Message);
            return;
        }

        try
        {
            await backend.ReportRestartResultAsync(
                identity,
                new RestartResultRequest { JobId = marker.JobId, State = "info", At = DateTimeOffset.UtcNow, Note = note },
                ct).ConfigureAwait(false);
            File.Delete(MarkerPath);
        }
        catch (BackendException ex) when (ex.StatusCode == System.Net.HttpStatusCode.NotFound)
        {
            File.Delete(MarkerPath);
        }
        catch (Exception ex) when (ex is BackendException or HttpRequestException or TaskCanceledException
                                      && !ct.IsCancellationRequested)
        {
            // Das naechste Mal; der Schutz ist schon wieder an.
            logger.LogInformation("BitLocker-Rueckmeldung noch nicht gesendet: {Fehler}", ex.Message);
        }
    }

    private string SuspendNow(string jobId, bool simulate)
    {
        if (ProtectionStatus() != 1)
        {
            return $"BitLocker auf {SystemDrive} nicht aktiv, nichts auszusetzen";
        }

        if (simulate)
        {
            return "BitLocker würde für 1 Neustart ausgesetzt (Simulation)";
        }

        // Erst merken, dann aussetzen: Ein Absturz dazwischen hinterlaesst eine
        // Datei, die nach dem Start zum Pruefen fuehrt — nie einen vergessenen Schutz.
        File.WriteAllText(MarkerPath, JsonSerializer.Serialize(new Marker(jobId, DateTimeOffset.UtcNow)));

        using ManagementObject volume = SystemVolume();
        using ManagementBaseObject input = volume.GetMethodParameters("DisableKeyProtectors");
        input["RebootCount"] = 1u;
        using ManagementBaseObject output = volume.InvokeMethod("DisableKeyProtectors", input, null);
        uint result = Convert.ToUInt32(output["ReturnValue"], CultureInfo.InvariantCulture);
        if (result != 0)
        {
            File.Delete(MarkerPath);
            return $"BitLocker nicht ausgesetzt: Fehler 0x{result:X8}";
        }

        logger.LogInformation("BitLocker auf {Laufwerk} fuer 1 Neustart ausgesetzt.", SystemDrive);
        return "BitLocker für 1 Neustart ausgesetzt";
    }

    private string EnsureOn()
    {
        if (ProtectionStatus() == 1)
        {
            return "BitLocker wieder aktiv";
        }

        Invoke("EnableKeyProtectors", null);
        logger.LogWarning("BitLocker war nach dem Neustart noch ausgesetzt und ist wieder eingeschaltet.");
        return "BitLocker war noch ausgesetzt, vom Agent wieder eingeschaltet";
    }

    /// <summary>0 aus, 1 an, 2 unbekannt.</summary>
    private static uint ProtectionStatus()
    {
        using ManagementObject volume = SystemVolume();
        using ManagementBaseObject output = volume.InvokeMethod("GetProtectionStatus", null, null);
        return Convert.ToUInt32(output["ProtectionStatus"], CultureInfo.InvariantCulture);
    }

    private static void Invoke(string method, ManagementBaseObject? input)
    {
        using ManagementObject volume = SystemVolume();
        using ManagementBaseObject output = volume.InvokeMethod(method, input, null);
        uint result = Convert.ToUInt32(output["ReturnValue"], CultureInfo.InvariantCulture);
        if (result != 0)
        {
            throw new ManagementException($"{method} endete mit 0x{result:X8}.");
        }
    }

    private static ManagementObject SystemVolume()
    {
        var scope = new ManagementScope(Namespace);
        using var searcher = new ManagementObjectSearcher(
            scope,
            new ObjectQuery($"SELECT * FROM Win32_EncryptableVolume WHERE DriveLetter = '{SystemDrive}'"));
        foreach (ManagementObject volume in searcher.Get())
        {
            return volume;
        }

        throw new ManagementException($"Kein verschluesselbares Laufwerk {SystemDrive} gefunden.");
    }

    private Marker? ReadMarker()
    {
        try
        {
            return File.Exists(MarkerPath) ? JsonSerializer.Deserialize<Marker>(File.ReadAllText(MarkerPath)) : null;
        }
        catch (Exception ex) when (ex is IOException or JsonException)
        {
            return null;
        }
    }

    /// <summary>Wie im Neustart-Koordinator: aus der Laufzeit seit dem Systemstart.</summary>
    private static DateTimeOffset LastBoot() =>
        DateTimeOffset.UtcNow - TimeSpan.FromMilliseconds(Environment.TickCount64);
}
