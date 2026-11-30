using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Principal;
using WiUpMo.Agent.Contracts;

namespace WiUpMo.Agent.Restart;

/// <summary>Eine Sitzung mit angemeldetem Benutzer.</summary>
/// <param name="Active">Am Bildschirm oder per Remotedesktop verbunden — dort laesst sich etwas zeigen.</param>
/// <param name="Console">Die Sitzung am Bildschirm des Geraets.</param>
public sealed record UserSession(int Id, string User, bool Active, bool Console);

/// <summary>
/// Wer gerade angemeldet ist.
///
/// Gezaehlt werden aktive und getrennte Sitzungen: Eine getrennte Sitzung —
/// Benutzer gewechselt, Remotedesktop geschlossen — hat noch offene Programme.
/// Dort laesst sich nichts zeigen, ein sofortiger Neustart nahme dem Benutzer
/// aber ungespeicherte Arbeit. Sitzung 0 gehoert den Diensten und zaehlt nie.
/// </summary>
public static class UserSessions
{
    /// <summary>Aktive zuerst, darunter die am Bildschirm.</summary>
    public static IReadOnlyList<UserSession> List()
    {
        if (!NativeMethods.WTSEnumerateSessions(IntPtr.Zero, 0, 1, out IntPtr buffer, out int count))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Die Sitzungen liessen sich nicht aufzaehlen.");
        }

        int console = NativeMethods.WTSGetActiveConsoleSessionId();
        var sessions = new List<UserSession>();

        try
        {
            int size = Marshal.SizeOf<NativeMethods.WtsSessionInfo>();
            for (int i = 0; i < count; i++)
            {
                var info = Marshal.PtrToStructure<NativeMethods.WtsSessionInfo>(buffer + (i * size));
                if (info.SessionId == 0
                    || info.State is not (NativeMethods.WtsActive or NativeMethods.WtsDisconnected))
                {
                    continue;
                }

                string? user = Query(info.SessionId, NativeMethods.WtsInfoClass.UserName);
                if (string.IsNullOrEmpty(user))
                {
                    continue;
                }

                string? domain = Query(info.SessionId, NativeMethods.WtsInfoClass.DomainName);
                sessions.Add(new UserSession(
                    info.SessionId,
                    string.IsNullOrEmpty(domain) ? user : $@"{domain}\{user}",
                    info.State == NativeMethods.WtsActive,
                    info.SessionId == console));
            }
        }
        finally
        {
            NativeMethods.WTSFreeMemory(buffer);
        }

        return [.. sessions.OrderByDescending(s => s.Active).ThenByDescending(s => s.Console)];
    }

    /// <summary>
    /// Wie <c>query user</c>: wer angemeldet ist, an welcher Sitzung, ob aktiv,
    /// getrennt oder gesperrt, seit wann und mit welcher letzten Eingabe. Die
    /// Sitzung am Bildschirm zuerst, dann nach Nummer.
    /// </summary>
    public static IReadOnlyList<SessionEntry> Describe()
    {
        if (!NativeMethods.WTSEnumerateSessions(IntPtr.Zero, 0, 1, out IntPtr buffer, out int count))
        {
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Die Sitzungen liessen sich nicht aufzaehlen.");
        }

        int console = NativeMethods.WTSGetActiveConsoleSessionId();
        var sessions = new List<SessionEntry>();

        try
        {
            int size = Marshal.SizeOf<NativeMethods.WtsSessionInfo>();
            for (int i = 0; i < count; i++)
            {
                var info = Marshal.PtrToStructure<NativeMethods.WtsSessionInfo>(buffer + (i * size));
                if (info.SessionId == 0
                    || info.State is not (NativeMethods.WtsActive or NativeMethods.WtsDisconnected))
                {
                    continue;
                }

                string? user = Query(info.SessionId, NativeMethods.WtsInfoClass.UserName);
                if (string.IsNullOrEmpty(user))
                {
                    continue;
                }

                string? domain = Query(info.SessionId, NativeMethods.WtsInfoClass.DomainName);
                string station = Marshal.PtrToStringUni(info.WinStationName) ?? string.Empty;
                bool active = info.State == NativeMethods.WtsActive;
                NativeMethods.WtsInfoExLevel1? details = QueryDetails(info.SessionId);

                sessions.Add(new SessionEntry
                {
                    SessionId = info.SessionId,
                    User = Limits.Truncate(string.IsNullOrEmpty(domain) ? user : $@"{domain}\{user}", Limits.LogonUser),
                    Sid = QuerySid(info.SessionId),
                    Kind = info.SessionId == console || station.Equals("Console", StringComparison.OrdinalIgnoreCase)
                        ? LogonKind.Console
                        : station.StartsWith("RDP", StringComparison.OrdinalIgnoreCase) ? LogonKind.Remote : null,
                    State = active ? "active" : "disconnected",
                    // Gesperrt oder nicht sagt Windows nur fuer verbundene Sitzungen verlaesslich.
                    Locked = active
                        ? details?.SessionFlags switch
                        {
                            NativeMethods.WtsSessionStateLock => true,
                            NativeMethods.WtsSessionStateUnlock => false,
                            _ => null,
                        }
                        : null,
                    LogonAt = FromFileTime(details?.LogonTime),
                    LastInputAt = FromFileTime(details?.LastInputTime),
                });
            }
        }
        finally
        {
            NativeMethods.WTSFreeMemory(buffer);
        }

        return [.. sessions.OrderByDescending(s => s.Kind == LogonKind.Console && s.State == "active").ThenBy(s => s.SessionId)];
    }

    private static NativeMethods.WtsInfoExLevel1? QueryDetails(int sessionId)
    {
        if (!NativeMethods.WTSQuerySessionInformation(
                IntPtr.Zero, sessionId, NativeMethods.WtsInfoClass.SessionInfoEx, out IntPtr buffer, out _))
        {
            return null;
        }

        try
        {
            var info = Marshal.PtrToStructure<NativeMethods.WtsInfoEx>(buffer);
            return info.Level == 1 ? info.Data : null;
        }
        finally
        {
            NativeMethods.WTSFreeMemory(buffer);
        }
    }

    /// <summary>Die SID aus dem Anmeldetoken der Sitzung; der Dienst darf es als LocalSystem lesen.</summary>
    private static string? QuerySid(int sessionId)
    {
        if (!NativeMethods.WTSQueryUserToken(sessionId, out IntPtr token))
        {
            return null;
        }

        try
        {
            using var identity = new WindowsIdentity(token);
            return identity.User?.Value;
        }
        catch (Exception ex) when (ex is ArgumentException or SecurityException or UnauthorizedAccessException)
        {
            return null;
        }
        finally
        {
            NativeMethods.CloseHandle(token);
        }
    }

    private static DateTimeOffset? FromFileTime(long? value) =>
        value is > 0 ? DateTimeOffset.FromFileTime(value.Value).ToUniversalTime() : null;

    private static string? Query(int sessionId, NativeMethods.WtsInfoClass infoClass)
    {
        if (!NativeMethods.WTSQuerySessionInformation(IntPtr.Zero, sessionId, infoClass, out IntPtr buffer, out _))
        {
            return null;
        }

        try
        {
            return Marshal.PtrToStringUni(buffer);
        }
        finally
        {
            NativeMethods.WTSFreeMemory(buffer);
        }
    }
}
