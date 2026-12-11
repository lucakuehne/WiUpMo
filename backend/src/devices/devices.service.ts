import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { isPostRebootPending, notCompletedByRebootSql } from '../common/post-reboot.js';
import { returnedRows } from '../common/query-result.js';
import { SqlParams, toCsv } from '../common/sql-params.js';
import { DeviceStatus, PG_ENUM, UpdateEventType, UpdateSource, UpdateState } from '../database/enums.js';
import {
  DeviceCheckinDto,
  DeviceDetailDto,
  DeviceLogonUserDto,
  DeviceUpdateDto,
  InstallAttemptDto,
  TimelineDto,
  TimelineEntryDto,
  TimelineQueryDto,
} from './dto/device-detail.dto.js';
import {
  DeviceListDto,
  DeviceListItemDto,
  DeviceOuDto,
  DeviceQueryDto,
} from './dto/device-query.dto.js';

/**
 * Abbildung der sortierbaren Felder auf Spalten. Der Wert landet unmaskiert in
 * `ORDER BY`, darf also niemals direkt aus der Anfrage stammen — deshalb diese
 * feste Tabelle statt einer Umwandlung.
 *
 * `patchAgeDays` sortiert absichtlich ueber den Zeitstempel und dreht die
 * Richtung um: je aelter das aelteste offene Update, desto groesser das
 * Patch-Alter.
 */
const SORT_COLUMNS: Record<string, { column: string; invert?: boolean }> = {
  hostname: { column: 'd.hostname' },
  lastSeenAt: { column: 'd.last_seen_at' },
  osBuild: { column: 'd.os_build' },
  openUpdates: { column: 'open_updates' },
  openSecurityUpdates: { column: 'open_security_updates' },
  patchAgeDays: { column: 'o.oldest_open_at', invert: true },
  updateSource: { column: 'c.update_source' },
  // Als Zeichenkette sortiert, nicht nach Versionsteilen: Bei zwei, drei
  // gleichzeitig verteilten Staenden reicht das, und ein Vergleich, der 0.10.0
  // hinter 0.9.0 einordnet, braeuchte eine Zerlegung in der Abfrage.
  agentVersion: { column: 'd.agent_version' },
  // Nach dem Namen, wie er in der Liste steht; ohne Anzeigename nach dem Konto.
  lastLogonUser: { column: 'coalesce(d.last_logon_display_name, d.last_logon_user)' },
  lastBootAt: { column: 'd.last_boot_at' },
};

interface DeviceRow {
  id: string;
  hostname: string;
  ad_ou: string | null;
  os_name: string | null;
  os_version: string | null;
  os_build: string | null;
  status: DeviceStatus;
  agent_version: string | null;
  enrolled_at: Date | null;
  last_seen_at: Date | null;
  last_logon_user: string | null;
  last_logon_display_name: string | null;
  last_boot_at: Date | null;
  update_source: UpdateSource | null;
  pending_reboot: boolean;
  pending_reboot_sources: string[] | null;
  open_updates: string;
  open_security_updates: string;
  patch_age_days: number | null;
  update_job_version: string | null;
  update_job_state: string | null;
}

@Injectable()
export class DevicesService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /**
   * Die beiden abgeleiteten Groessen — offene Updates und Patch-Alter — kommen
   * aus gemeinsamen Tabellenausdruecken statt aus Unterabfragen je Zeile. Bei
   * einer Flotte im vierstelligen Bereich ist das der Unterschied zwischen
   * einer und mehreren Sekunden.
   */
  private static readonly ANNOTATED_DEVICES = `
    WITH open_states AS (
      SELECT s.device_id,
             count(*)                                  AS open_updates,
             count(*) FILTER (WHERE u.is_security)     AS open_security_updates,
             min(s.first_available_at)                 AS oldest_open_at
        FROM device_update_states s
        JOIN updates u ON u.id = s.update_id
       WHERE s.state = 'available'
       GROUP BY s.device_id
    ),
    latest_checkin AS (
      SELECT DISTINCT ON (device_id)
             device_id, update_source, pending_reboot, pending_reboot_sources
        FROM device_checkins
       ORDER BY device_id, collected_at DESC
    ),
    -- Der juengste noch offene Update-Auftrag je Geraet. Mehr als einen kann es
    -- regulaer nicht geben; DISTINCT ON schuetzt trotzdem davor, dass ein
    -- Altbestand die Zeilen der Liste vervielfacht.
    offener_auftrag AS (
      SELECT DISTINCT ON (device_id)
             device_id, target_version, state
        FROM agent_update_jobs
       WHERE state IN ('pending', 'delivered', 'installing')
       ORDER BY device_id, created_at DESC
    )
  `;

  /** `ids` schraenkt zusaetzlich auf eine Auswahl ein — fuer Aktionen auf mehreren Geraeten. */
  async list(query: DeviceQueryDto, ids?: string[]): Promise<DeviceListDto> {
    const params = new SqlParams();
    const where = this.buildWhere(query, params, ids);

    const sort = SORT_COLUMNS[query.sortBy] ?? SORT_COLUMNS.hostname;
    const direction = sort.invert
      ? query.sortDir === 'asc'
        ? 'DESC'
        : 'ASC'
      : query.sortDir === 'asc'
        ? 'ASC'
        : 'DESC';

    const limit = params.add(query.limit);
    const offset = params.add((query.page - 1) * query.limit);

    const rows: DeviceRow[] = await this.dataSource.query(
      `${DevicesService.ANNOTATED_DEVICES}
       SELECT d.id, d.hostname, d.ad_ou, d.os_name, d.os_version, d.os_build, d.status,
              d.agent_version, d.enrolled_at, d.last_seen_at,
              d.last_logon_user, d.last_logon_display_name, d.last_boot_at,
              c.update_source,
              coalesce(c.pending_reboot, false)     AS pending_reboot,
              c.pending_reboot_sources,
              coalesce(o.open_updates, 0)           AS open_updates,
              coalesce(o.open_security_updates, 0)  AS open_security_updates,
              date_part('day', now() - o.oldest_open_at)::int AS patch_age_days,
              j.target_version AS update_job_version,
              j.state          AS update_job_state
         FROM devices d
         LEFT JOIN open_states     o ON o.device_id = d.id
         LEFT JOIN latest_checkin  c ON c.device_id = d.id
         LEFT JOIN offener_auftrag j ON j.device_id = d.id
        ${where}
        ORDER BY ${sort.column} ${direction} NULLS LAST, d.hostname ASC
        LIMIT ${limit} OFFSET ${offset}`,
      params.values,
    );

    // Eigene Parameterliste: die Zaehlung kennt weder LIMIT noch OFFSET.
    const countParams = new SqlParams();
    const countWhere = this.buildWhere(query, countParams, ids);
    const countRows: Array<{ total: string }> = await this.dataSource.query(
      `${DevicesService.ANNOTATED_DEVICES}
       SELECT count(*)::text AS total
         FROM devices d
         LEFT JOIN open_states    o ON o.device_id = d.id
         LEFT JOIN latest_checkin c ON c.device_id = d.id
        ${countWhere}`,
      countParams.values,
    );

    return {
      items: rows.map((row) => this.toListItem(row)),
      total: Number(countRows[0]?.total ?? 0),
      page: query.page,
      limit: query.limit,
    };
  }

  /**
   * Export der gefilterten Menge, nicht der angezeigten Seite.
   *
   * Die Obergrenze von 50 000 Zeilen ist kein Schoenheitsfehler: Der Export
   * baut die gesamte Datei im Speicher auf, und eine unbegrenzte Abfrage waere
   * bei einer grossen Flotte ein Weg, das Backend umzubringen.
   */
  async exportCsv(query: DeviceQueryDto, ids?: string[]): Promise<string> {
    const full: DeviceQueryDto = { ...query, page: 1, limit: 50_000 };
    const { items } = await this.list(full, ids);

    return toCsv(
      [
        'Hostname',
        'OU',
        'Status',
        'Betriebssystem',
        'Version',
        'Build',
        'Update-Quelle',
        'Offene Updates',
        'davon Sicherheit',
        'Patch-Alter (Tage)',
        'Neustart ausstehend',
        'Agent-Version',
        'Registriert',
        'Letzter Check-in',
        'Zuletzt angemeldet',
        'Anzeigename',
        'Letzter Neustart',
      ],
      items.map((item) => [
        item.hostname,
        item.adOu,
        item.status,
        item.osName,
        item.osVersion,
        item.osBuild,
        item.updateSource,
        item.openUpdates,
        item.openSecurityUpdates,
        item.patchAgeDays,
        item.pendingReboot ? 'ja' : 'nein',
        item.agentVersion,
        item.enrolledAt,
        item.lastSeenAt,
        item.lastLogonUser,
        item.lastLogonDisplayName,
        item.lastBootAt,
      ]),
    );
  }

  /**
   * Die Organisationseinheiten, in denen ueberhaupt Geraete liegen — als flache
   * Liste mit der jeweils unmittelbar darin liegenden Anzahl.
   *
   * Bewusst aus der Datenbank und nicht aus dem Verzeichnis: Die Navigation
   * soll zeigen, wo etwas zu sehen ist. Eine leere Einheit aus dem AD waere ein
   * Ast, der ins Nichts fuehrt, und ein Geraet in einer nicht mehr
   * abgeglichenen Einheit wuerde umgekehrt unerreichbar.
   *
   * Der Baum entsteht im Browser aus den DNs. Ihn hier zu bauen hiesse, eine
   * Hierarchie durch die Schnittstelle zu schleusen, die in den Namen schon
   * vollstaendig enthalten ist.
   */
  async organizationalUnits(status?: DeviceStatus): Promise<DeviceOuDto[]> {
    const params = new SqlParams();
    const conditions = ['d.ad_ou IS NOT NULL'];

    if (status) {
      conditions.push(`d.status = ${params.add(status)}`);
    }

    const rows: Array<{ ad_ou: string; devices: string }> = await this.dataSource.query(
      `SELECT d.ad_ou, count(*)::text AS devices
         FROM devices d
        WHERE ${conditions.join(' AND ')}
        GROUP BY d.ad_ou
        ORDER BY d.ad_ou`,
      params.values,
    );

    return rows.map((row) => ({ dn: row.ad_ou, devices: Number(row.devices) }));
  }

  private buildWhere(query: DeviceQueryDto, params: SqlParams, ids?: string[]): string {
    const conditions: string[] = [];

    if (ids) {
      conditions.push(`d.id = ANY(${params.add(ids)}::uuid[])`);
    }

    if (query.search) {
      const term = params.add(`%${query.search}%`);
      conditions.push(
        `(d.hostname ILIKE ${term} OR d.ad_ou ILIKE ${term} ` +
          `OR d.last_logon_user ILIKE ${term} OR d.last_logon_display_name ILIKE ${term})`,
      );
    }

    if (query.status) {
      conditions.push(`d.status = ${params.add(query.status)}`);
    }

    if (query.ou?.length) {
      // Jeder gewaehlte Bereich samt allem darunter, mehrere mit „oder“.
      // Suffixvergleich statt LIKE: In einem DN koennen '%' und '_' vorkommen,
      // ein Muster muesste sie erst maskieren.
      const units = query.ou.map((dn) => {
        const ou = params.add(dn);
        return `lower(d.ad_ou) = lower(${ou}) OR lower(right(d.ad_ou, length(${ou}) + 1)) = lower(',' || ${ou})`;
      });
      conditions.push(`(${units.join(' OR ')})`);
    }

    if (query.agentVersion?.length) {
      conditions.push(`d.agent_version = ANY(${params.add(query.agentVersion)}::text[])`);
    }

    if (query.updateSource?.length) {
      conditions.push(`c.update_source::text = ANY(${params.add(query.updateSource)}::text[])`);
    }

    if (query.staleDays !== undefined) {
      // Nur registrierte Geraete koennen "stumm" sein. Ein Geraet ohne Agent
      // gehoert in den Report "ohne Agent", nicht in "meldet sich nicht mehr" —
      // sonst vermischen sich zwei verschiedene Probleme.
      const days = params.add(query.staleDays);
      conditions.push(
        `d.enrolled_at IS NOT NULL
         AND (d.last_seen_at IS NULL OR d.last_seen_at < now() - make_interval(days => ${days}))`,
      );
    }

    if (query.notRebootedDays !== undefined) {
      const days = params.add(query.notRebootedDays);
      conditions.push(`d.last_boot_at < now() - make_interval(days => ${days})`);
    }

    // Ueber dieselbe Zahl wie die Spalte: Geraete ohne offenes Update zaehlen 0.
    if (query.openUpdatesMin !== undefined) {
      conditions.push(`coalesce(o.open_updates, 0) >= ${params.add(query.openUpdatesMin)}`);
    }
    if (query.openUpdatesMax !== undefined) {
      conditions.push(`coalesce(o.open_updates, 0) <= ${params.add(query.openUpdatesMax)}`);
    }

    if (query.pendingReboot !== undefined) {
      conditions.push(`coalesce(c.pending_reboot, false) = ${params.add(query.pendingReboot)}`);
    }

    if (query.hasOpenSecurity) {
      conditions.push('coalesce(o.open_security_updates, 0) > 0');
    }

    if (query.hasAgent !== undefined) {
      conditions.push(query.hasAgent ? 'd.enrolled_at IS NOT NULL' : 'd.enrolled_at IS NULL');
    }

    return conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  }

  private toListItem(row: DeviceRow): DeviceListItemDto {
    return {
      id: row.id,
      hostname: row.hostname,
      adOu: row.ad_ou,
      osName: row.os_name,
      osVersion: row.os_version,
      osBuild: row.os_build,
      status: row.status,
      agentVersion: row.agent_version,
      enrolledAt: row.enrolled_at?.toISOString() ?? null,
      lastSeenAt: row.last_seen_at?.toISOString() ?? null,
      lastLogonUser: row.last_logon_user,
      lastLogonDisplayName: row.last_logon_display_name,
      lastBootAt: row.last_boot_at?.toISOString() ?? null,
      updateSource: row.update_source,
      pendingReboot: row.pending_reboot,
      pendingRebootSources: row.pending_reboot_sources,
      // count() liefert bigint, der Treiber gibt es als Zeichenkette zurueck.
      openUpdates: Number(row.open_updates),
      openSecurityUpdates: Number(row.open_security_updates),
      patchAgeDays: row.patch_age_days,
      updateJobVersion: row.update_job_version,
      updateJobState: row.update_job_state as DeviceListItemDto['updateJobState'],
    };
  }

  async detail(id: string): Promise<DeviceDetailDto> {
    const devices: Array<Record<string, unknown>> = await this.dataSource.query(
      `SELECT id, hostname, ad_dn, ad_ou, ad_object_guid, os_name, os_version, os_build,
              status, agent_version, enrolled_at, last_seen_at, archived_at, archived_reason,
              last_logon_user, last_logon_display_name, last_boot_at, agent_diagnostics,
              hardware, hardware_reported_at, sessions, sessions_reported_at, last_update_scan_at
         FROM devices WHERE id = $1`,
      [id],
    );

    const device = devices[0];
    if (!device) {
      throw new NotFoundException('Geraet nicht gefunden.');
    }

    const [updates, checkins] = await Promise.all([
      this.deviceUpdates(id),
      this.deviceCheckins(id),
    ]);

    return {
      id: device.id as string,
      hostname: device.hostname as string,
      adDn: (device.ad_dn as string | null) ?? null,
      adOu: (device.ad_ou as string | null) ?? null,
      adObjectGuid: (device.ad_object_guid as string | null) ?? null,
      osName: (device.os_name as string | null) ?? null,
      osVersion: (device.os_version as string | null) ?? null,
      osBuild: (device.os_build as string | null) ?? null,
      status: device.status as DeviceStatus,
      agentVersion: (device.agent_version as string | null) ?? null,
      enrolledAt: toIso(device.enrolled_at),
      lastSeenAt: toIso(device.last_seen_at),
      archivedAt: toIso(device.archived_at),
      archivedReason: (device.archived_reason as string | null) ?? null,
      lastLogonUser: (device.last_logon_user as string | null) ?? null,
      lastLogonDisplayName: (device.last_logon_display_name as string | null) ?? null,
      lastBootAt: toIso(device.last_boot_at),
      agentDiagnostics: (device.agent_diagnostics as DeviceDetailDto['agentDiagnostics']) ?? null,
      hardware: (device.hardware as DeviceDetailDto['hardware']) ?? null,
      hardwareReportedAt: toIso(device.hardware_reported_at),
      sessions: (device.sessions as DeviceDetailDto['sessions']) ?? null,
      sessionsReportedAt: toIso(device.sessions_reported_at),
      lastUpdateScanAt: toIso(device.last_update_scan_at),
      updates,
      checkins,
    };
  }

  private async deviceUpdates(deviceId: string): Promise<DeviceUpdateDto[]> {
    const rows: Array<Record<string, unknown>> = await this.dataSource.query(
      `SELECT u.id, u.update_id, u.kb_article, u.title, u.severity, u.categories,
              u.is_security, u.size_bytes, u.support_url,
              s.state, s.first_available_at, s.installed_at, s.result_code, s.hresult,
              s.reboot_required, s.last_reported_at,
              ${notCompletedByRebootSql('s', 'd')} AS not_completed_by_reboot
         FROM device_update_states s
         JOIN updates u ON u.id = s.update_id
         JOIN devices d ON d.id = s.device_id
        WHERE s.device_id = $1
        ORDER BY
          -- Offenes zuerst, danach Gescheitertes: das ist die Reihenfolge, in
          -- der jemand die Seite liest, der ein Problem sucht.
          CASE s.state
            WHEN 'available' THEN 0
            WHEN 'failed'    THEN 1
            WHEN 'installed' THEN 2
            ELSE 3
          END,
          u.is_security DESC,
          s.first_available_at ASC NULLS LAST,
          u.title ASC`,
      [deviceId],
    );

    const attempts = await this.installAttempts(deviceId);

    return rows.map((row) => ({
      updateId: row.id as string,
      wuUpdateId: row.update_id as string,
      kbArticle: (row.kb_article as string | null) ?? null,
      title: row.title as string,
      severity: (row.severity as string | null) ?? null,
      categories: (row.categories as string[] | null) ?? [],
      isSecurity: row.is_security as boolean,
      sizeBytes: (row.size_bytes as string | null) ?? null,
      supportUrl: (row.support_url as string | null) ?? null,
      state: row.state as UpdateState,
      firstAvailableAt: toIso(row.first_available_at),
      installedAt: toIso(row.installed_at),
      resultCode: (row.result_code as number | null) ?? null,
      hresult: (row.hresult as number | null) ?? null,
      rebootRequired: row.reboot_required as boolean,
      lastReportedAt: toIso(row.last_reported_at) ?? '',
      awaitingReboot:
        row.state === UpdateState.Available && isPostRebootPending(row.hresult as number | null),
      notCompletedByReboot: row.not_completed_by_reboot === true,
      attempts: attempts.get(row.id as string) ?? [],
    }));
  }

  /**
   * Installationsversuche der offenen Updates, aus der Zeitreihe.
   *
   * Nur fuer offene: Bei einem installierten oder nicht mehr angebotenen
   * Update ist die Geschichte abgeschlossen und steht im Verlauf. Bei einem
   * offenen erklaert sie, warum es noch offen ist. Was die Aufbewahrungsfrist
   * geloescht hat, fehlt auch hier.
   */
  private async installAttempts(deviceId: string): Promise<Map<string, InstallAttemptDto[]>> {
    const rows: Array<Record<string, unknown>> = await this.dataSource.query(
      `SELECT e.update_id, e.event_type, e.occurred_at, e.details
         FROM device_update_events e
         JOIN device_update_states s
           ON s.device_id = e.device_id AND s.update_id = e.update_id AND s.state = 'available'
        WHERE e.device_id = $1 AND e.event_type IN ('installed', 'failed')
        ORDER BY e.occurred_at DESC`,
      [deviceId],
    );

    const byUpdate = new Map<string, InstallAttemptDto[]>();
    for (const row of rows) {
      const details = (row.details as Record<string, unknown> | null) ?? {};
      const list = byUpdate.get(row.update_id as string) ?? [];
      const succeeded = row.event_type === UpdateEventType.Installed;
      const hresult = typeof details.hresult === 'number' ? details.hresult : null;
      list.push({
        occurredAt: toIso(row.occurred_at) ?? '',
        succeeded,
        staged: succeeded && isPostRebootPending(hresult),
        resultCode: typeof details.resultCode === 'number' ? details.resultCode : null,
        hresult,
      });
      byUpdate.set(row.update_id as string, list);
    }
    return byUpdate;
  }

  /**
   * Wer sich am Geraet angemeldet hat, ein Eintrag je Konto, zuletzt
   * angemeldete zuerst. Gezaehlt wird alles Aufbewahrte, mitgeliefert die
   * juengsten 200 Anmeldungen je Konto. Der Name ist der zuletzt gemeldete —
   * ein umbenanntes Konto behaelt seine SID.
   */
  async logons(deviceId: string): Promise<DeviceLogonUserDto[]> {
    const exists: unknown[] = await this.dataSource.query('SELECT 1 FROM devices WHERE id = $1', [deviceId]);
    if (exists.length === 0) {
      throw new NotFoundException('Geraet nicht gefunden.');
    }

    const rows: Array<{ user_sid: string; user_name: string; kind: string; occurred_at: Date; total: string }> =
      await this.dataSource.query(
        `SELECT user_sid, user_name, kind, occurred_at, total
           FROM (
             SELECT user_sid, user_name, kind, occurred_at,
                    count(*) OVER (PARTITION BY user_sid) AS total,
                    row_number() OVER (PARTITION BY user_sid ORDER BY occurred_at DESC) AS n
               FROM device_logons
              WHERE device_id = $1
           ) x
          WHERE n <= 200
          ORDER BY occurred_at DESC`,
        [deviceId],
      );

    const users = new Map<string, DeviceLogonUserDto>();
    for (const row of rows) {
      const at = row.occurred_at.toISOString();
      let user = users.get(row.user_sid);
      if (!user) {
        // Die Zeilen kommen neueste zuerst: Die erste je Konto ist die letzte Anmeldung.
        user = {
          user: row.user_name,
          sid: row.user_sid,
          lastLogonAt: at,
          lastKind: row.kind,
          logons: Number(row.total),
          history: [],
        };
        users.set(row.user_sid, user);
      }
      user.history.push({ at, kind: row.kind });
    }

    return [...users.values()];
  }

  private async deviceCheckins(deviceId: string): Promise<DeviceCheckinDto[]> {
    const rows: Array<Record<string, unknown>> = await this.dataSource.query(
      `SELECT id, collected_at, reported_at, agent_version, update_source,
              wsus_server_url, pending_reboot, pending_reboot_sources
         FROM device_checkins
        WHERE device_id = $1
        ORDER BY collected_at DESC
        LIMIT 20`,
      [deviceId],
    );

    return rows.map((row) => ({
      id: row.id as string,
      collectedAt: toIso(row.collected_at) ?? '',
      reportedAt: toIso(row.reported_at) ?? '',
      agentVersion: (row.agent_version as string | null) ?? null,
      updateSource: row.update_source as UpdateSource,
      wsusServerUrl: (row.wsus_server_url as string | null) ?? null,
      pendingReboot: row.pending_reboot as boolean,
      pendingRebootSources: (row.pending_reboot_sources as string[] | null) ?? null,
    }));
  }

  /**
   * Archiviert bzw. reaktiviert von Hand.
   *
   * Archivieren loescht nichts. Ein ausgemustertes Geraet behaelt seine
   * Historie, damit Auswertungen ueber vergangene Zeitraeume stimmen —
   * endgueltig loeschen ist ein eigener Schritt, siehe {@link remove}.
   *
   * Zu beachten: Steht das Geraet weiterhin im AD, holt der naechste Abgleich
   * es wieder zurueck. Das ist gewollt — das AD ist die fuehrende Quelle.
   */
  async setArchived(id: string, archived: boolean, reason: string | null): Promise<DeviceDetailDto> {
    // $2 ueberall mit demselben Typ: Ohne die Angabe leitet PostgreSQL aus der
    // Zuweisung den Enum, aus dem Vergleich mit 'archived' Text ab und lehnt
    // die Abfrage ab ("inconsistent types deduced for parameter $2").
    const result: unknown = await this.dataSource.query(
      `UPDATE devices SET
         status          = $2::${PG_ENUM.deviceStatus},
         archived_at     = CASE WHEN $2::${PG_ENUM.deviceStatus} = 'archived' THEN now() ELSE NULL END,
         archived_reason = CASE WHEN $2::${PG_ENUM.deviceStatus} = 'archived' THEN $3 ELSE NULL END,
         updated_at      = now()
       WHERE id = $1
       RETURNING id`,
      [id, archived ? DeviceStatus.Archived : DeviceStatus.Active, reason],
    );

    if (returnedRows(result).length === 0) {
      throw new NotFoundException('Geraet nicht gefunden.');
    }

    return this.detail(id);
  }

  /**
   * Loescht ein archiviertes Geraet endgueltig, samt Check-ins, Update-
   * Zustaenden, Ereignissen, Secrets und Auftraegen (alle per ON DELETE
   * CASCADE).
   *
   * Nur archivierte: Ein aktives Geraet steht im AD oder meldet sich ueber
   * seinen Agent, und beide legten es sofort wieder an — dann ohne Historie.
   * Der Umweg ueber das Archiv ist die Rueckfrage, ob es wirklich weg ist.
   */
  async remove(id: string): Promise<void> {
    const deleted = returnedRows(
      await this.dataSource.query(
        `DELETE FROM devices WHERE id = $1 AND status = 'archived' RETURNING id`,
        [id],
      ),
    );

    if (deleted.length > 0) {
      return;
    }

    const exists: unknown[] = await this.dataSource.query('SELECT 1 FROM devices WHERE id = $1', [id]);
    if (exists.length === 0) {
      throw new NotFoundException('Geraet nicht gefunden.');
    }
    throw new ConflictException('Nur archivierte Geraete lassen sich loeschen.');
  }

  /**
   * Loescht aus einer Auswahl die archivierten Geraete; aktive bleiben, aus
   * demselben Grund wie bei {@link remove}. Kein Fehler, wenn darunter aktive
   * sind — die Auswahl stammt aus einer Liste, die beides zeigen kann, und
   * die Antwort sagt, wie viele uebrig geblieben sind.
   */
  async removeMany(ids: string[]): Promise<{ deleted: number; skipped: number }> {
    const deleted = returnedRows(
      await this.dataSource.query(
        `DELETE FROM devices WHERE id = ANY($1::uuid[]) AND status = 'archived' RETURNING id`,
        [ids],
      ),
    ).length;

    return { deleted, skipped: new Set(ids).size - deleted };
  }

  async timeline(deviceId: string, query: TimelineQueryDto): Promise<TimelineDto> {
    const rows: Array<Record<string, unknown>> = await this.dataSource.query(
      `SELECT e.id::text AS id, e.event_type, e.occurred_at, e.reported_at, e.details,
              u.kb_article, u.title, u.is_security
         FROM device_update_events e
         JOIN updates u ON u.id = e.update_id
        WHERE e.device_id = $1
        ORDER BY e.occurred_at DESC, e.id DESC
        LIMIT $2 OFFSET $3`,
      [deviceId, query.limit, query.offset],
    );

    const totals: Array<{ total: string }> = await this.dataSource.query(
      'SELECT count(*)::text AS total FROM device_update_events WHERE device_id = $1',
      [deviceId],
    );

    const items: TimelineEntryDto[] = rows.map((row) => ({
      id: row.id as string,
      eventType: row.event_type as UpdateEventType,
      occurredAt: toIso(row.occurred_at) ?? '',
      reportedAt: toIso(row.reported_at) ?? '',
      kbArticle: (row.kb_article as string | null) ?? null,
      title: row.title as string,
      isSecurity: row.is_security as boolean,
      details: (row.details as Record<string, unknown> | null) ?? null,
    }));

    return { items, total: Number(totals[0]?.total ?? 0) };
  }
}

function toIso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}
