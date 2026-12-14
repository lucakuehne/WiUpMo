/**
 * Smoke-Test gegen eine laufende Instanz im Test-Stack (deploy/test-stack.ps1).
 * Legt das Administratorkonto an, falls die Instanz leer ist, registriert ein
 * Geraet, schickt Check-ins und prueft danach jede Ansicht der API.
 *
 *   node test/smoke.mjs [Basis-URL] [--nur-daten]
 *
 * --nur-daten legt nur das Geraet mit seinen Check-ins an. Der Migrationstest
 * benutzt das gegen das alte Image: Dessen API kennt womoeglich noch nicht
 * alles, was hier sonst geprueft wird, der Agent-Vertrag aber bleibt stabil.
 *
 * Schreibt Daten und aendert Einstellungen — nie gegen die Produktion.
 */
import assert from 'node:assert/strict';
import {
  ADMIN,
  AGENT_VERSION,
  Client,
  UUID,
  assertTestTarget,
  checkin,
  createRunner,
  enroll,
  history,
  host,
  minutesAgo,
  signIn,
  snapshot,
  update,
} from './smoke-lib.mjs';

const base = process.argv.find((arg, i) => i >= 2 && !arg.startsWith('--')) ?? 'http://backend:3000';
const dataOnly = process.argv.includes('--nur-daten');
assertTestTarget(base);

const RUN = Date.now().toString(36).toUpperCase();
const HOST = `SMOKE-${RUN}`;
const hostInfo = host(HOST);

const api = new Client(base);
const agent = new Client(base);
const { step, finish } = createRunner(dataOnly ? 'Testdaten' : 'Smoke-Test');

const U = {
  critical: update({ title: `Smoke ${RUN}: Kumulatives Sicherheitsupdate`, security: true, severity: 'Critical', categories: ['Security Updates'], rebootRequired: true }),
  quality: update({ title: `Smoke ${RUN}: Qualitaetsupdate`, categories: ['Updates'] }),
  dotnet: update({ title: `Smoke ${RUN}: Sicherheitsupdate .NET`, security: true, severity: 'Important', categories: ['Security Updates'] }),
  defender: update({ title: `Smoke ${RUN}: Definitionsupdate`, categories: ['Definition Updates'] }),
  late: update({ title: `Smoke ${RUN}: Spaetes Sicherheitsupdate`, security: true, severity: 'Moderate', categories: ['Security Updates'] }),
};

/** WU_E_UH_POSTREBOOTSTILLPENDING waere ein Erfolg; das hier ist ein echter Fehler (0x80240017). */
const HRESULT_FAILED = -2145124329;

/** WU_E_UH_POSTREBOOTSTILLPENDING (0x80242014), vorzeichenbehaftet wie vom Agent. */
const HRESULT_POST_REBOOT = -2145116140;

let enrollmentToken = '';
let device = null;

// Erster Durchlauf: drei offene Updates, nichts installiert.
const first = snapshot({ hostInfo, collectedAt: minutesAgo(120), available: [U.critical, U.quality, U.dotnet] });

// Zweiter: Das kritische Update ist installiert, das Qualitaetsupdate gescheitert.
const second = snapshot({
  hostInfo,
  collectedAt: minutesAgo(60),
  available: [U.dotnet],
  entries: [
    history(U.critical, { resultCode: 2, occurredAt: minutesAgo(90) }),
    history(U.quality, { resultCode: 4, hresult: HRESULT_FAILED, occurredAt: minutesAgo(80) }),
  ],
  pendingReboot: true,
});

// Nachgereicht aus der Warteschlange: zwei neue Updates, .NET installiert. Das
// spaete Sicherheitsupdate scheitert einmal und bleibt offen — Windows bietet es
// weiter an.
const queued = [
  snapshot({ hostInfo, collectedAt: minutesAgo(30), available: [U.dotnet, U.defender, U.late], pendingReboot: true }),
  snapshot({
    hostInfo,
    collectedAt: minutesAgo(10),
    available: [U.defender, U.late],
    entries: [
      history(U.dotnet, { resultCode: 2, occurredAt: minutesAgo(20) }),
      history(U.late, { resultCode: 4, hresult: HRESULT_FAILED, occurredAt: minutesAgo(15) }),
    ],
    pendingReboot: true,
  }),
];

await step('Healthcheck', async () => {
  const health = await api.get('/health');
  assert.equal(health.status, 'ok');
  assert.equal(health.database, 'ok');
});

await step('Einrichtung oder Anmeldung', async () => {
  await signIn(api);
  assert.equal((await api.get('/api/auth/me')).username, ADMIN.username);
});

await step('Enrollment-Token aus den Einstellungen', async () => {
  enrollmentToken = (await api.get('/api/settings')).agent.enrollmentToken;
  assert.ok(enrollmentToken.length >= 16, 'Token zu kurz oder leer');
});

await step('Registrierung', async () => {
  device = await enroll(agent, enrollmentToken, hostInfo);
  assert.match(device.deviceId, UUID);
  assert.equal(device.token, `${device.deviceId}.${device.deviceSecret}`);
});

await step('Check-in mit drei offenen Updates', async () => {
  const res = await checkin(agent, device.token, first);
  assert.deepEqual(res.results.map((r) => r.outcome), ['accepted']);
  assert.equal(typeof res.checkIntervalMinutes, 'number');
});

await step('Check-in mit Installation und Fehlschlag', async () => {
  const res = await checkin(agent, device.token, second);
  assert.deepEqual(res.results.map((r) => r.outcome), ['accepted']);
});

await step('Nachreichung aus der Warteschlange', async () => {
  // Absichtlich in falscher Reihenfolge: Das Backend sortiert nach collectedAt.
  const res = await agent.post('/api/agent/v1/checkin/batch', { snapshots: [queued[1], queued[0]] }, { token: device.token });
  assert.deepEqual(res.results.map((r) => r.outcome), ['accepted', 'accepted']);
});

if (dataOnly) {
  finish();
  console.log(`Geraet ${HOST} (${device?.deviceId ?? 'nicht angelegt'}) mit vier Check-ins.`);
  process.exit();
}

// --- Anmeldung -----------------------------------------------------------------

await step('Einrichtung ist geschlossen', async () => {
  const status = await new Client(base).get('/api/auth/status');
  assert.equal(status.setupRequired, false);
  await new Client(base).request('POST', '/api/auth/setup', { body: { username: 'zweiter', password: 'noch-ein-langes-passwort' }, expect: 409 });
});

await step('Falsches Passwort und fehlende Sitzung', async () => {
  await new Client(base).request('POST', '/api/auth/login', { body: { ...ADMIN, password: 'falsch' }, expect: 401 });
  await new Client(base).request('GET', '/api/devices', { expect: 401 });
  await new Client(base).request('GET', '/api/settings', { expect: 401 });
});

// --- Agent-Schnittstelle --------------------------------------------------------

await step('Derselbe Snapshot zweimal: duplicate', async () => {
  const res = await checkin(agent, device.token, first);
  assert.deepEqual(res.results.map((r) => r.outcome), ['duplicate']);
});

await step('Agent ohne oder mit falschem Token', async () => {
  await checkin(agent, undefined, snapshot({ hostInfo, collectedAt: minutesAgo(1) }), 401);
  await checkin(agent, `${device.deviceId}.falsch`, snapshot({ hostInfo, collectedAt: minutesAgo(1) }), 401);
  await enroll(agent, 'falsches-token-0123456789', host(`FREMD-${RUN}`), 401);
});

await step('Unbekanntes Feld im Snapshot wird abgelehnt', async () => {
  await checkin(agent, device.token, { ...snapshot({ hostInfo, collectedAt: minutesAgo(1) }), unbekannt: true }, 400);
});

// --- Auswertung -----------------------------------------------------------------

await step('Geraeteliste', async () => {
  const list = await api.get(`/api/devices?search=${HOST}`);
  assert.equal(list.total, 1);
  const item = list.items[0];
  assert.equal(item.id, device.deviceId);
  assert.equal(item.openUpdates, 2);
  assert.equal(item.openSecurityUpdates, 1);
  assert.equal(item.pendingReboot, true);
  assert.equal(item.updateSource, 'wsus');
  assert.equal(item.agentVersion, AGENT_VERSION);

  // Ein Wert wie bisher; mehrere als wiederholter Parameter, verknuepft mit „oder“.
  const total = async (query) => (await api.get(`/api/devices?search=${HOST}&${query}`)).total;
  assert.equal(await total('updateSource=wsus'), 1);
  assert.equal(await total('updateSource=wsus&updateSource=microsoft_update'), 1);
  assert.equal(await total('updateSource=microsoft_update'), 0);
  assert.equal(await total(`agentVersion=0.0.1&agentVersion=${AGENT_VERSION}`), 1);
  assert.equal(await total('agentVersion=0.0.1'), 0);
  await api.request('GET', '/api/devices?updateSource=wsus&updateSource=kaputt', { expect: 400 });

  // Nach Anzahl offener Updates, von … bis …; die Grenzen zaehlen mit.
  assert.equal(await total('openUpdatesMin=2'), 1);
  assert.equal(await total('openUpdatesMin=3'), 0);
  assert.equal(await total('openUpdatesMin=1&openUpdatesMax=2'), 1);
  assert.equal(await total('openUpdatesMax=1'), 0);
  await api.request('GET', '/api/devices?openUpdatesMin=-1', { expect: 400 });
});

await step('Geraetedetail mit Update-Zustaenden', async () => {
  const detail = await api.get(`/api/devices/${device.deviceId}`);
  const state = Object.fromEntries(detail.updates.map((u) => [u.kbArticle, u.state]));
  assert.equal(state[U.critical.kbArticle], 'installed');
  assert.equal(state[U.quality.kbArticle], 'failed');
  assert.equal(state[U.dotnet.kbArticle], 'installed');
  assert.equal(state[U.defender.kbArticle], 'available');
  assert.equal(state[U.late.kbArticle], 'available');
  const failed = detail.updates.find((u) => u.kbArticle === U.quality.kbArticle);
  assert.equal(failed.hresult, HRESULT_FAILED);
  assert.deepEqual(failed.attempts, [], 'Versuche nur bei offenen Updates');

  // Offen trotz Fehlversuch: der Versuch steht am Update.
  const late = detail.updates.find((u) => u.kbArticle === U.late.kbArticle);
  assert.equal(late.hresult, HRESULT_FAILED);
  assert.equal(late.attempts.length, 1);
  assert.equal(late.attempts[0].succeeded, false);
  assert.equal(late.attempts[0].hresult, HRESULT_FAILED);
  assert.equal(detail.updates.find((u) => u.kbArticle === U.defender.kbArticle).attempts.length, 0);
  assert.equal(detail.checkins.length, 4);
  assert.equal(detail.agentDiagnostics?.queuedSnapshots, 0);
});

await step('Benutzer und letzter Neustart: neuester Snapshot zaehlt, Suche findet den Benutzer', async () => {
  const name = `USER-${RUN}`;
  const boot = new Date(Date.now() - 3 * 86_400_000).toISOString().replace(/\.\d+Z$/, '.000Z');
  const withUser = (lastLogonUser, lastLogonDisplayName, lastBootAt) =>
    host(name, { lastLogonUser, lastLogonDisplayName, lastBootAt });
  const userDevice = await enroll(agent, enrollmentToken, host(name));
  await checkin(agent, userDevice.token, snapshot({ hostInfo: withUser('TEST\\lena', `Lena ${RUN}`, boot), collectedAt: minutesAgo(3) }));

  // Nachgereicht und aelter: aendert nichts. Ohne Angabe (aelterer Agent): bleibt.
  await checkin(agent, userDevice.token, snapshot({ hostInfo: withUser('TEST\\alt', 'Alt', minutesAgo(600)), collectedAt: minutesAgo(10) }));
  await checkin(agent, userDevice.token, snapshot({ hostInfo: host(name), collectedAt: minutesAgo(2) }));

  const detail = await api.get(`/api/devices/${userDevice.deviceId}`);
  assert.deepEqual([detail.lastLogonUser, detail.lastLogonDisplayName], ['TEST\\lena', `Lena ${RUN}`]);
  assert.equal(detail.lastBootAt, boot);

  const found = await api.get(`/api/devices?search=${encodeURIComponent(`Lena ${RUN}`)}`);
  assert.deepEqual(found.items.map((d) => [d.hostname, d.lastLogonUser]), [[name, 'TEST\\lena']]);
  assert.equal(found.items[0].lastBootAt, boot);

  // Kein Neustart seit N Tagen: drei Tage her, also bei 2 dabei, bei 5 nicht.
  // Ohne bekannten Neustart (das Testgeraet oben) nie.
  const notRebooted = async (days, search) =>
    (await api.get(`/api/devices?search=${encodeURIComponent(search)}&notRebootedDays=${days}`)).total;
  assert.equal(await notRebooted(2, name), 1);
  assert.equal(await notRebooted(5, name), 0);
  assert.equal(await notRebooted(0, HOST), 0);
  const byBoot = await api.get('/api/devices?sortBy=lastBootAt&sortDir=asc&limit=200');
  assert.ok(byBoot.items.some((d) => d.hostname === name), 'nach letztem Neustart sortiert fehlt das Geraet');

  const csv = await api.request('GET', `/api/devices/export?search=${encodeURIComponent(`Lena ${RUN}`)}`, { raw: true });
  assert.match(csv.data, /Zuletzt angemeldet/);
  assert.ok(csv.data.includes('TEST\\lena'), 'Benutzer fehlt im Export');
});

await step('Zeitreihe', async () => {
  const timeline = await api.get(`/api/devices/${device.deviceId}/timeline`);
  const types = new Set(timeline.items.map((e) => e.eventType));
  for (const type of ['appeared', 'installed', 'failed']) assert.ok(types.has(type), `Ereignis ${type} fehlt`);
});

await step('Historie doppelt gemeldet: jedes Ereignis einmal', async () => {
  // Wie beim Agent, dessen Historienfenster mit dem vorigen ueberlappt: Ein
  // neuer Snapshot bringt die Eintraege des zweiten noch einmal mit.
  const before = (await api.get(`/api/devices/${device.deviceId}/timeline`)).total;
  await checkin(agent, device.token, {
    ...snapshot({ hostInfo, collectedAt: minutesAgo(9), available: [U.defender, U.late], pendingReboot: true }),
    history: second.history,
  });
  assert.equal((await api.get(`/api/devices/${device.deviceId}/timeline`)).total, before);
});

await step('Store-App uebergangen, nebenbei Eingespieltes: keine Installation, Typ aus den installierten', async () => {
  const installedToday = async () =>
    (await api.get('/api/reports/trend?days=1&interval=hour')).reduce((sum, p) => sum + p.installed, 0);
  // Das kritische und das .NET-Update waren offen und wurden installiert.
  const before = await installedToday();
  assert.ok(before >= 2, `${before} Installationen vorher offener Updates`);
  const timeline = (await api.get(`/api/devices/${device.deviceId}/timeline`)).total;

  const storeApp = update({ title: `9NRZT3Q9R3DL-Smoke.${RUN}` });
  const sideways = update({ title: `Nebenbei ${RUN}: Definitionsupdate` });
  await checkin(agent, device.token, {
    ...snapshot({ hostInfo, collectedAt: minutesAgo(8.5), available: [U.defender, U.late], pendingReboot: true }),
    history: [
      history(storeApp, { resultCode: 2, occurredAt: minutesAgo(8.7) }),
      history(sideways, { resultCode: 2, occurredAt: minutesAgo(8.6) }),
    ],
  });

  // Die Store-App kommt weder in den Katalog noch in den Verlauf; das nebenbei
  // eingespielte Update schon, nur ohne Installation im Dashboard.
  assert.equal((await api.get(`/api/updates?search=Smoke.${RUN}`)).total, 0);
  assert.equal((await api.get(`/api/updates?search=${encodeURIComponent(`Nebenbei ${RUN}`)}`)).total, 1);
  assert.equal((await api.get(`/api/devices/${device.deviceId}/timeline`)).total, timeline + 1);
  assert.equal(await installedToday(), before, 'nie offenes Update als Installation gezaehlt');

  // Agents ab 0.8.2 melden die installierten Updates mit Typ: Der Katalog
  // bekommt ihn nachgetragen, Zustand und Verlauf des Geraets bleiben.
  const listed = async () => (await api.get(`/api/updates?search=${encodeURIComponent(`Nebenbei ${RUN}`)}`)).items[0];
  assert.equal((await listed()).classification, 'other');
  await checkin(agent, device.token, {
    ...snapshot({ hostInfo, collectedAt: minutesAgo(8.4), available: [U.defender, U.late], pendingReboot: true }),
    installedUpdates: [{ ...sideways, categories: ['Definition Updates'] }, storeApp],
  });
  assert.equal((await listed()).classification, 'definition');
  assert.equal((await api.get(`/api/updates?search=Smoke.${RUN}`)).total, 0);
  assert.equal((await api.get(`/api/devices/${device.deviceId}/timeline`)).total, timeline + 1);
});

await step('CSV-Export', async () => {
  const res = await api.request('GET', `/api/devices/export?search=${HOST}`, { raw: true });
  assert.match(res.headers.get('content-type') ?? '', /text\/csv/);
  assert.ok(res.data.includes(HOST));
});

await step('OU-Navigation', async () => {
  assert.ok(Array.isArray(await api.get('/api/devices/organizational-units')));
});

await step('Update-Katalog und Betroffene', async () => {
  const list = await api.get(`/api/updates?search=${U.late.kbArticle}`);
  assert.equal(list.total, 1);
  assert.equal(list.items[0].isSecurity, true);
  const affected = await api.get(`/api/updates/${list.items[0].id}/devices`);
  assert.ok(affected.items.some((d) => d.hostname === HOST && d.state === 'available'));
});

await step('Update-Katalog: Typ, Einstufung, Zustand, Detail, Export', async () => {
  // Die fuenf Updates dieses Laufs: kritisch und .NET installiert, das
  // Qualitaetsupdate gescheitert, Definition und spaetes Sicherheitsupdate offen.
  const search = encodeURIComponent(`Smoke ${RUN}`);
  const titles = (page) => page.items.map((u) => u.title).sort();

  const all = await api.get(`/api/updates?search=${search}&limit=50`);
  assert.equal(all.total, 5);
  const byTitle = Object.fromEntries(all.items.map((u) => [u.title, u]));
  assert.deepEqual(
    [U.critical, U.defender, U.quality].map((u) => byTitle[u.title].classification),
    ['security', 'definition', 'updates'],
  );

  // Je Typ, alle Typen in fester Reihenfolge — der Typfilter selbst zaehlt nicht mit.
  const types = await api.get(`/api/updates/classifications?search=${search}&classification=drivers`);
  assert.equal(types[0].classification, 'security');
  const counts = Object.fromEntries(types.map((t) => [t.classification, t.updates]));
  assert.deepEqual([counts.security, counts.definition, counts.updates, counts.drivers], [3, 1, 1, 0]);

  const security = await api.get(`/api/updates?search=${search}&classification=security&sortBy=classification`);
  assert.equal(security.total, 3);

  assert.deepEqual(titles(await api.get(`/api/updates?search=${search}&state=open`)), [U.defender.title, U.late.title].sort());
  assert.deepEqual(titles(await api.get(`/api/updates?search=${search}&state=failed`)), [U.quality.title]);
  const closed = await api.get(`/api/updates?search=${search}&state=closed`);
  assert.deepEqual(titles(closed), [U.critical.title, U.quality.title, U.dotnet.title].sort());
  const openTypes = await api.get(`/api/updates/classifications?search=${search}&state=open`);
  assert.deepEqual(openTypes.filter((t) => t.updates > 0).map((t) => [t.classification, t.updates]), [['security', 1], ['definition', 1]]);

  assert.deepEqual(titles(await api.get(`/api/updates?search=${search}&severity=critical`)), [U.critical.title]);
  assert.deepEqual(titles(await api.get(`/api/updates?search=${search}&severity=none`)), [U.quality.title, U.defender.title].sort());

  const detail = await api.get(`/api/updates/${byTitle[U.late.title].id}`);
  assert.deepEqual([detail.kbArticle, detail.classification, detail.affectedDevices], [U.late.kbArticle, 'security', 1]);
  await api.request('GET', '/api/updates/00000000-0000-4000-8000-000000000000', { expect: 404 });

  const csv = await api.request('GET', `/api/updates/export?search=${search}&state=open`, { raw: true });
  assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
  assert.ok(csv.data.includes(U.late.title) && csv.data.includes('Sicherheitsupdates'));
  assert.ok(!csv.data.includes(U.critical.title), 'der Export haelt sich nicht an den Filter');

  await api.request('GET', '/api/updates?state=irgendwas', { expect: 400 });
  await api.request('GET', '/api/updates?classification=irgendwas', { expect: 400 });
  await api.request('GET', '/api/updates?onlyOpen=true', { expect: 400 });
});

await step('Berichte', async () => {
  const summary = await api.get('/api/reports/summary');
  assert.ok(summary.devicesEnrolled >= 1);
  assert.ok(summary.openUpdatesTotal >= 2);
  for (const path of ['missing-agents', 'trend?days=30', 'agent-versions', 'agent-trend?days=30']) {
    await api.get(`/api/reports/${path}`);
  }
  const sources = await api.get('/api/reports/update-sources');
  assert.ok(sources.distribution.some((d) => d.source === 'wsus'));

  const versions = await api.get('/api/reports/agent-version-trend?days=7');
  const today = versions.at(-1)?.date;
  assert.ok(
    versions.some((p) => p.date === today && p.version === AGENT_VERSION && p.devices >= 1),
    'die Version des Testgeraets fehlt im Versionsverlauf',
  );

  const sourceTrend = await api.get('/api/reports/update-source-trend?days=7');
  assert.ok(
    sourceTrend.some((p) => p.date === today && p.source === 'wsus' && p.devices >= 1),
    'die Quelle des Testgeraets fehlt im Quellenverlauf',
  );
});

await step('Auswertungs-Baukasten: Katalog, vorbereitete, eigene, Speichern', async () => {
  const catalog = await api.get('/api/report-builder/catalog');
  assert.deepEqual(catalog.sources.map((s) => s.key), ['devices', 'deviceUpdates', 'installJobs', 'restartJobs', 'logons']);
  assert.ok(catalog.settings.criticalOpenDays > 0);

  // Jede vorbereitete laeuft durch.
  const reports = await api.get('/api/saved-reports');
  const system = reports.filter((r) => r.system);
  assert.ok(system.length >= 7, `${system.length} vorbereitete`);
  for (const report of system) {
    const result = await api.post('/api/report-builder/run', report.definition);
    assert.ok(Array.isArray(result.rows), report.name);
  }

  // Liste: die Geraete-Kennung kommt fuer Verweise mit, gefiltert nach dem Testgeraet.
  const list = await api.post('/api/report-builder/run', {
    source: 'devices',
    dimensions: [{ field: 'hostname' }, { field: 'openUpdates' }, { field: 'updateSource' }],
    measures: [],
    filters: [{ field: 'hostname', op: 'eq', value: HOST }],
  });
  const [row] = (await api.get(`/api/devices?search=${HOST}`)).items;
  assert.deepEqual(list.rows, [[HOST, row.openUpdates, 'WSUS']], 'wie die Geraeteliste, Aufzaehlung als Bezeichnung');
  assert.deepEqual(list.deviceIds, [device.deviceId]);

  // Gruppiert, mit Kennzahlen; das Testgeraet zaehlt mit.
  const grouped = await api.post('/api/report-builder/run', {
    source: 'devices',
    dimensions: [{ field: 'updateSource' }],
    measures: [{ aggregate: 'count' }, { aggregate: 'sum', field: 'openUpdates' }, { aggregate: 'median', field: 'openUpdates' }],
    filters: [{ field: 'deviceStatus', op: 'in', value: ['active'] }],
    sort: [{ column: 'm0', dir: 'desc' }],
  });
  assert.deepEqual(grouped.columns.map((c) => c.label), ['Update-Quelle', 'Anzahl Geräte', 'Summe Offene Updates', 'Median Offene Updates']);
  const wsus = grouped.rows.find((r) => r[0] === 'WSUS');
  assert.ok(wsus && wsus[1] >= 1 && wsus[2] >= row.openUpdates, 'WSUS mit dem Testgeraet');
  assert.equal(grouped.deviceIds, null);
  assert.equal(grouped.levels, null);

  // Gegliedert: Summen je Status, Gesamt — die Summen rechnet die Datenbank.
  const tree = await api.post('/api/report-builder/run', {
    source: 'devices',
    dimensions: [{ field: 'deviceStatus' }, { field: 'updateSource' }],
    measures: [{ aggregate: 'count' }],
    filters: [],
    hierarchy: 1,
  });
  assert.equal(tree.hierarchy, 1);
  assert.equal(tree.levels.length, tree.rows.length);
  assert.equal(tree.levels[0], 0, 'Gesamt zuerst');
  const detailSum = tree.rows.filter((_, i) => tree.levels[i] === 2).reduce((sum, r) => sum + r[2], 0);
  const groupSum = tree.rows.filter((_, i) => tree.levels[i] === 1).reduce((sum, r) => sum + r[2], 0);
  assert.equal(groupSum, tree.rows[0][2]);
  assert.equal(detailSum, tree.rows[0][2]);
  await api.request('POST', '/api/report-builder/run', {
    body: { source: 'devices', dimensions: [{ field: 'deviceStatus' }], measures: [{ aggregate: 'count' }], filters: [], hierarchy: 1 },
    expect: 400,
  });

  // Die Felder kommen mit Gruppe fuer die Auswahllisten.
  const deviceFields = catalog.sources[0].fields;
  assert.equal(deviceFields.find((f) => f.key === 'model').group, 'Hardware');
  assert.ok(deviceFields.every((f) => f.group), 'jedes Feld hat eine Gruppe');

  // Unpassendes mit Meldung abgelehnt.
  await api.request('POST', '/api/report-builder/run', {
    body: { source: 'devices', dimensions: [{ field: 'gibtsnicht' }], measures: [], filters: [] },
    expect: 400,
  });
  await api.request('POST', '/api/report-builder/run', {
    body: { source: 'devices', dimensions: [{ field: 'hostname' }], measures: [{ aggregate: 'sum', field: 'hostname' }], filters: [] },
    expect: 400,
  });

  // Speichern, aendern, loeschen; alle sehen sie, der Ersteller darf aendern.
  const definition = { source: 'deviceUpdates', dimensions: [{ field: 'state' }], measures: [{ aggregate: 'count' }], filters: [], chart: { type: 'pie' } };
  const saved = await api.post('/api/saved-reports', { name: `Smoke ${RUN}`, description: 'aus dem Smoke-Test', definition });
  assert.deepEqual([saved.system, saved.editable, saved.createdBy], [false, true, ADMIN.username]);
  const renamed = await api.put(`/api/saved-reports/${saved.id}`, { name: `Smoke ${RUN} neu`, definition });
  assert.equal(renamed.name, `Smoke ${RUN} neu`);
  assert.ok((await api.get('/api/saved-reports')).some((r) => r.id === saved.id && r.name === `Smoke ${RUN} neu`));
  await api.request('POST', '/api/saved-reports', { body: { name: 'kaputt', definition: { ...definition, source: 'gibtsnicht' } }, expect: 400 });
  await api.request('PUT', '/api/saved-reports/00000000-0000-4000-8000-000000000000', { body: { name: 'x', definition }, expect: 404 });
  await api.request('DELETE', `/api/saved-reports/${saved.id}`);
  assert.ok(!(await api.get('/api/saved-reports')).some((r) => r.id === saved.id));
});

await step('Verlaeufe stuendlich und woechentlich', async () => {
  // Stuendlich: 24 Abschnitte, als Zeitpunkte, der letzte ist die laufende Stunde.
  const hourly = await api.get('/api/reports/trend?days=1&interval=hour');
  assert.equal(hourly.length, 24);
  assert.match(hourly.at(-1).date, /^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/);
  assert.equal(new Date(hourly.at(-1).date).getTime(), new Date().setUTCMinutes(0, 0, 0));

  // Die Versionen der laufenden Stunde enthalten das Testgeraet.
  const versions = await api.get('/api/reports/agent-version-trend?days=1&interval=hour');
  assert.ok(versions.some((p) => p.date === hourly.at(-1).date && p.version === AGENT_VERSION));

  // Woechentlich: Abschnitte beginnen am Montag. Es kommen nur Wochen, in
  // denen es schon Geraete gab — im frischen Test-Stack meist nur die laufende.
  const weekly = await api.get('/api/reports/agent-trend?days=30&interval=week');
  assert.ok(weekly.length >= 1 && weekly.length <= 5, `${weekly.length} Wochen`);
  assert.ok(weekly.every((p) => new Date(`${p.date}T00:00:00Z`).getUTCDay() === 1), 'Woche beginnt nicht am Montag');
  assert.ok(weekly.at(-1).activeAgents >= 1);

  const sourcesWeekly = await api.get('/api/reports/update-source-trend?days=30&interval=week');
  assert.ok(sourcesWeekly.some((p) => p.source === 'wsus'));

  // Stuendlich ueber 14 Tage lehnt das Backend ab.
  await api.request('GET', '/api/reports/trend?days=30&interval=hour', { expect: 400 });
  await api.request('GET', '/api/reports/trend?days=7&interval=monat', { expect: 400 });
});

// --- Einstellungen --------------------------------------------------------------

await step('Melde-Intervall: Vorgabe 5 Minuten, geht mit dem Check-in an den Agent', async () => {
  // Die Instanz im Test-Stack ist frisch, es gilt also die Vorgabe.
  const before = (await api.get('/api/settings')).agent.checkIntervalMinutes;
  assert.equal(before, 5, 'Vorgabe des Melde-Intervalls');
  const current = () => snapshot({ hostInfo, collectedAt: minutesAgo(5), available: [U.defender, U.late], pendingReboot: true });

  await api.put('/api/settings/agent', { checkIntervalMinutes: 45 });
  assert.equal((await checkin(agent, device.token, current())).checkIntervalMinutes, 45);

  // Zwei Minuten bekommen nur Agents ab 0.8.1; aeltere bleiben bei fuenf. Der
  // aeltere Snapshot aendert am Geraet nichts — er ist nicht der juengste.
  await api.put('/api/settings/agent', { checkIntervalMinutes: 2 });
  assert.equal((await checkin(agent, device.token, current())).checkIntervalMinutes, 2);
  const legacy = { ...snapshot({ hostInfo, collectedAt: minutesAgo(6), available: [U.defender, U.late], pendingReboot: true }), agentVersion: '0.8.0' };
  assert.equal((await checkin(agent, device.token, legacy)).checkIntervalMinutes, 5);

  await api.put('/api/settings/agent', { checkIntervalMinutes: before });
  await api.request('PUT', '/api/settings/agent', { body: { checkIntervalMinutes: 1 }, expect: 400 });
});

await step('Update-Suche: Vorgabe stuendlich, eigener Wert, geht mit dem Check-in an den Agent', async () => {
  const settings = (await api.get('/api/settings')).agent;
  assert.equal(settings.searchIntervalMinutes, 60, 'Vorgabe der Update-Suche');
  const current = () => snapshot({ hostInfo, collectedAt: minutesAgo(5), available: [U.defender, U.late], pendingReboot: true });
  assert.equal((await checkin(agent, device.token, current())).searchIntervalMinutes, 60);

  // Nur die Suche aendern: Das Melde-Intervall bleibt, wie es war.
  await api.put('/api/settings/agent', { searchIntervalMinutes: 240 });
  const after = (await api.get('/api/settings')).agent;
  assert.deepEqual([after.searchIntervalMinutes, after.checkIntervalMinutes], [240, settings.checkIntervalMinutes]);
  assert.equal((await checkin(agent, device.token, current())).searchIntervalMinutes, 240);

  for (const invalid of [4, 1441]) {
    await api.request('PUT', '/api/settings/agent', { body: { searchIntervalMinutes: invalid }, expect: 400 });
  }
  await api.put('/api/settings/agent', { searchIntervalMinutes: 60 });
});

await step('Gemerkter Zeitraum des Dashboards, je Benutzer', async () => {
  assert.deepEqual(await api.get('/api/preferences'), { dashboard: null });

  const saved = await api.put('/api/preferences', { dashboard: { rangeDays: 30, interval: 'week' } });
  assert.deepEqual(saved.dashboard, { rangeDays: 30, interval: 'week' });
  assert.deepEqual((await api.get('/api/preferences')).dashboard, { rangeDays: 30, interval: 'week' });

  // Ohne Abschnitt bleibt alles, wie es ist; Unbekanntes lehnt das Backend ab.
  assert.deepEqual((await api.put('/api/preferences', {})).dashboard, { rangeDays: 30, interval: 'week' });
  await api.request('PUT', '/api/preferences', { body: { dashboard: { rangeDays: 5, interval: 'day' } }, expect: 400 });
  await api.request('PUT', '/api/preferences', { body: { dashboard: { rangeDays: 7, interval: 'monat' } }, expect: 400 });
  await api.request('PUT', '/api/preferences', { body: { farbe: 'blau' }, expect: 400 });
});

await step('Schwellwerte und Aufbewahrung', async () => {
  const settings = await api.get('/api/settings');
  await api.put('/api/settings/thresholds', settings.thresholds);
  await api.put('/api/settings/retention', settings.retention);
  await api.request('PUT', '/api/settings/retention', { body: { eventDays: 1 }, expect: 400 });
  // Alles von heute - innerhalb jeder Frist, also nichts zu loeschen.
  const run = await api.post('/api/maintenance/retention');
  assert.equal(run.eventsDeleted, 0);
  assert.equal(run.checkinsDeleted, 0);
});

await step('Neues Enrollment-Token: das alte gilt nicht mehr', async () => {
  const renewed = await api.put('/api/settings/agent/enrollment-token', {});
  assert.notEqual(renewed.enrollmentToken, enrollmentToken);
  await enroll(agent, enrollmentToken, host(`ALT-${RUN}`), 401);
  enrollmentToken = renewed.enrollmentToken;
});

await step('Erneute Registrierung: gleiche Geraete-ID, altes Secret gesperrt', async () => {
  const again = await enroll(agent, enrollmentToken, hostInfo);
  assert.equal(again.deviceId, device.deviceId);
  await checkin(agent, device.token, snapshot({ hostInfo, collectedAt: minutesAgo(4) }), 401);
  device = again;
});

await step('Archiviert: Check-in abgewiesen; wiederhergestellt: angenommen', async () => {
  const archived = await api.post(`/api/devices/${device.deviceId}/archive`, { reason: 'Smoke-Test' });
  assert.equal(archived.status, 'archived');
  assert.equal(archived.archivedReason, 'Smoke-Test');
  await checkin(agent, device.token, snapshot({ hostInfo, collectedAt: minutesAgo(3) }), 403);
  const restored = await api.post(`/api/devices/${device.deviceId}/restore`);
  assert.equal(restored.status, 'active');
  assert.equal(restored.archivedReason, null);
  await checkin(agent, device.token, snapshot({ hostInfo, collectedAt: minutesAgo(2), available: [U.defender, U.late], pendingReboot: true }));
  await api.request('POST', '/api/devices/00000000-0000-4000-8000-000000000000/archive', { body: {}, expect: 404 });
});

await step('Loeschen: nur archivierte, samt Historie, Agent danach abgemeldet', async () => {
  const name = `DEL-${RUN}`;
  const other = await enroll(agent, enrollmentToken, host(name));
  await checkin(agent, other.token, snapshot({ hostInfo: host(name), collectedAt: minutesAgo(1), available: [U.defender] }));

  await api.request('DELETE', `/api/devices/${other.deviceId}`, { expect: 409 });
  await api.post(`/api/devices/${other.deviceId}/archive`, { reason: 'Smoke-Test' });
  await api.request('DELETE', `/api/devices/${other.deviceId}`);

  await api.request('GET', `/api/devices/${other.deviceId}`, { expect: 404 });
  await api.request('DELETE', `/api/devices/${other.deviceId}`, { expect: 404 });
  assert.equal((await api.get(`/api/devices?search=${name}`)).total, 0);
  await checkin(agent, other.token, snapshot({ hostInfo: host(name), collectedAt: minutesAgo(0.5) }), 401);
});

await step('Auswahl: Export und Loeschen mehrerer Geraete', async () => {
  const names = [`BULK-A-${RUN}`, `BULK-B-${RUN}`];
  const ids = [];
  for (const name of names) {
    const enrolled = await enroll(agent, enrollmentToken, host(name));
    await checkin(agent, enrolled.token, snapshot({ hostInfo: host(name), collectedAt: minutesAgo(1) }));
    ids.push(enrolled.deviceId);
  }

  // Genau die Auswahl, nicht mehr: sep-Zeile, Kopfzeile und drei Geraete.
  const csv = await api.request('POST', '/api/devices/export', { body: { ids: [...ids, device.deviceId] }, raw: true });
  for (const name of [...names, HOST]) assert.ok(csv.data.includes(name), `${name} fehlt im Export`);
  assert.equal(csv.data.trim().split(/\r?\n/).length, 5);

  // Nur das archivierte wird geloescht, das aktive bleibt.
  await api.post(`/api/devices/${ids[0]}/archive`, { reason: 'Smoke-Test' });
  assert.deepEqual(await api.post('/api/devices/delete', { ids }), { deleted: 1, skipped: 1 });
  await api.request('GET', `/api/devices/${ids[0]}`, { expect: 404 });
  await api.get(`/api/devices/${ids[1]}`);
  await api.request('POST', '/api/devices/delete', { body: { ids: [] }, expect: 400 });
});

await step('AD-Abgleich ohne Konfiguration: 409', async () => {
  const status = await api.get('/api/ad/status');
  if (!status.enabled) await api.request('POST', '/api/ad/sync', { expect: 409 });
});

// --- Agent-Versionen ------------------------------------------------------------

await step('Mitgelieferter Agent ist hinterlegt und ladbar', async () => {
  const releases = await api.get('/api/agent-releases');
  const current = releases.find((r) => r.isCurrent);
  assert.ok(current, 'keine aktuelle Version - wurde das Agent-Binary beim Start aufgenommen?');
  const res = await fetch(`${base}/api/agent-releases/${current.id}/download`, { headers: { cookie: api.cookie } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-length'), String(current.sizeBytes));
  await res.body?.cancel();
  assert.ok(Array.isArray(await api.get('/api/agent-update-jobs')));
});

await step('Selbst-Update: Auftrag, Auslieferung beim Check-in, Download, Rueckmeldung', async () => {
  const current = (await api.get('/api/agent-releases')).find((r) => r.isCurrent);
  const created = await api.post('/api/agent-update-jobs', { deviceIds: [device.deviceId] });
  assert.equal(created.created, 1);
  assert.equal(created.skipped, 0, 'das gerade beauftragte Geraet zaehlt als uebergangen');
  assert.equal(created.targetVersion, current.version);
  assert.match(created.rolloutId ?? '', UUID);

  const res = await checkin(agent, device.token, snapshot({ hostInfo, collectedAt: minutesAgo(1), available: [U.defender, U.late], pendingReboot: true }));
  assert.ok(res.agentUpdate, 'der Check-in liefert keinen Auftrag aus');
  assert.equal(res.agentUpdate.targetVersion, current.version);
  assert.match(res.agentUpdate.sha256, /^[0-9a-f]{64}$/);

  const binary = await fetch(base + res.agentUpdate.downloadPath, { headers: { authorization: `Bearer ${device.token}` } });
  assert.equal(binary.status, 200);
  await binary.body?.cancel();

  await agent.post('/api/agent/v1/update-result', { jobId: res.agentUpdate.jobId, state: 'done', agentVersion: current.version }, { token: device.token });
  const jobs = await api.get(`/api/agent-update-jobs?deviceId=${device.deviceId}`);
  assert.equal(jobs.find((j) => j.id === res.agentUpdate.jobId)?.state, 'done');
  assert.equal((await api.get(`/api/devices/${device.deviceId}`)).agentVersion, current.version);
  assert.equal((await api.post('/api/agent-update-jobs/cancel-open')).cancelled, 0);

  // Das Ausrollen dazu: eine Auswahl von einem Geraet, erledigt.
  const rollout = (await api.get('/api/agent-rollouts?limit=5')).items.find((r) => r.id === created.rolloutId);
  assert.ok(rollout, 'das Ausrollen fehlt in der Liste');
  assert.deepEqual(
    [rollout.scope, rollout.requestedDevices, rollout.devices, rollout.states.done, rollout.createdBy, rollout.targetVersion],
    ['selected', 1, 1, 1, ADMIN.username, current.version],
  );
  const rolloutJobs = await api.get(`/api/agent-rollouts/${created.rolloutId}/jobs`);
  assert.deepEqual(rolloutJobs.map((j) => [j.hostname, j.rolloutId]), [[HOST, created.rolloutId]]);
});

await step('Ausrollen: uebergangene Geraete, Abbruch zaehlt nicht als gescheitert', async () => {
  // Ein Geraet mit altem Agent; das Testgeraet ist schon aktuell und faellt heraus.
  const old = (
    await agent.request('POST', '/api/agent/v1/enroll', {
      body: { enrollmentToken, host: host(`ROLL-${RUN}`), agentVersion: '0.6.3' },
    })
  ).data;
  const first = await api.post('/api/agent-update-jobs', { deviceIds: [old.deviceId, device.deviceId] });
  assert.deepEqual([first.created, first.skipped], [1, 0]);

  // Ein zweites Mal: schon ein Auftrag offen, also kein neues Ausrollen.
  const again = await api.post('/api/agent-update-jobs', { deviceIds: [old.deviceId] });
  assert.deepEqual([again.created, again.skipped, again.rolloutId], [0, 1, null]);

  assert.deepEqual(await api.post(`/api/agent-rollouts/${first.rolloutId}/cancel`), { cancelled: 1 });
  const rollout = (await api.get('/api/agent-rollouts?limit=5')).items[0];
  assert.equal(rollout.id, first.rolloutId);
  assert.deepEqual([rollout.requestedDevices, rollout.states.cancelled, rollout.states.failed], [2, 1, 0]);

  await api.request('GET', '/api/agent-rollouts/00000000-0000-4000-8000-000000000000/jobs', { expect: 404 });
  await api.request('GET', '/api/agent-rollouts?limit=500', { expect: 400 });
});

// --- Installationsauftraege -----------------------------------------------------
// Der Test spielt den Agent ab 0.7.0: Er holt den Auftrag beim Check-in ab und
// meldet Start und Ergebnis. Eigene Geraete, damit das Selbst-Update oben die
// gemeldete Version nicht verschiebt.

const installHost = host(`INST-${RUN}`);
const secondHost = host(`INST2-${RUN}`);
let installDevice = null;
let secondDevice = null;
let lateCatalogId = '';

const installJobs = async (deviceId) => api.get(`/api/install-jobs?deviceId=${deviceId}`);
let allTypes = [];

await step('Installationsauftrag: angelegt, ausgeliefert, zurueckgemeldet', async () => {
  installDevice = await enroll(agent, enrollmentToken, installHost);
  await checkin(agent, installDevice.token, snapshot({ hostInfo: installHost, collectedAt: minutesAgo(3), available: [U.late, U.defender] }));
  lateCatalogId = (await api.get(`/api/updates?search=${U.late.kbArticle}`)).items[0].id;

  // Vorschau: alle Typen in fester Reihenfolge, gezaehlt wird nur, was offen ist.
  const preview = await api.post('/api/install-jobs/preview', { deviceIds: [installDevice.deviceId] });
  allTypes = preview.classifications.map((c) => c.classification);
  assert.equal(allTypes[0], 'security');
  assert.equal(allTypes.at(-1), 'other');
  const counts = Object.fromEntries(preview.classifications.map((c) => [c.classification, [c.updates, c.devices]]));
  assert.deepEqual([counts.security, counts.definition, counts.drivers], [[1, 1], [1, 1], [0, 0]]);

  const created = await api.post('/api/install-jobs', { deviceIds: [installDevice.deviceId], scope: 'selected', updateIds: [lateCatalogId] });
  assert.equal(created.created, 1);
  assert.match(created.installationId ?? '', UUID);
  assert.equal(created.expiryDays, 14, 'Vorgabe der Frist');
  const again = await api.post('/api/install-jobs', { deviceIds: [installDevice.deviceId], scope: 'types', classifications: allTypes });
  assert.deepEqual([again.created, again.skipped.openJob, again.installationId], [0, 1, null]);

  // Ausgeliefert, und bis zum Start bei jedem Check-in erneut.
  const first = await checkin(agent, installDevice.token, snapshot({ hostInfo: installHost, collectedAt: minutesAgo(2), available: [U.late, U.defender] }));
  assert.deepEqual(first.installRequest?.updateIds, [U.late.updateId]);
  const repeat = await checkin(agent, installDevice.token, snapshot({ hostInfo: installHost, collectedAt: minutesAgo(1.5), available: [U.late, U.defender] }));
  assert.equal(repeat.installRequest?.jobId, first.installRequest.jobId);

  const jobId = first.installRequest.jobId;
  await agent.post('/api/agent/v1/install-result', { jobId, state: 'running' }, { token: installDevice.token });
  const running = await checkin(agent, installDevice.token, snapshot({ hostInfo: installHost, collectedAt: minutesAgo(1), available: [U.late, U.defender] }));
  assert.equal(running.installRequest, null, 'ein laufender Auftrag geht nicht noch einmal hinaus');

  await agent.post(
    '/api/agent/v1/install-result',
    { jobId, state: 'done', results: [{ updateId: U.late.updateId, offered: true, resultCode: 2, hresult: 0, rebootRequired: true }] },
    { token: installDevice.token },
  );
  const [job] = await installJobs(installDevice.deviceId);
  assert.equal(job.state, 'done');
  assert.equal(job.createdBy, ADMIN.username);
  assert.equal(job.selectedCount, 1);
  assert.equal(job.results[0].kbArticle, U.late.kbArticle);
  assert.match(job.results[0].title, /Spaetes Sicherheitsupdate/);
  assert.equal(job.results[0].rebootRequired, true);

  // Erledigt, aber das Update verlangt den Neustart: Bis das Geraet ihn meldet,
  // wartet der Auftrag darauf — am Auftrag und in der Installation.
  assert.equal(job.phase, 'awaitingReboot');
  assert.equal(job.lastLogonUser, installHost.lastLogonUser ?? null);
  let installation = (await api.get('/api/installations?limit=20')).items.find((i) => i.id === job.installationId);
  assert.deepEqual([installation.states.awaitingReboot, installation.states.done], [1, 0]);

  await checkin(agent, installDevice.token, snapshot({
    hostInfo: { ...installHost, lastBootAt: new Date(Date.now() + 30_000).toISOString() },
    collectedAt: minutesAgo(0.5),
    available: [U.late, U.defender],
  }));
  assert.equal((await installJobs(installDevice.deviceId))[0].phase, 'done', 'nach dem Neustart erledigt');
  installation = (await api.get('/api/installations?limit=20')).items.find((i) => i.id === job.installationId);
  assert.deepEqual([installation.states.awaitingReboot, installation.states.done], [0, 1]);

  // Fremde Auftraege kann ein Geraet nicht abschliessen.
  await agent.request('POST', '/api/agent/v1/install-result', { body: { jobId, state: 'failed' }, token: device.token, expect: 404 });
});

await step('Installationsauftrag: Zeitpunkt, Frist aus den Einstellungen, Abbruch', async () => {
  await api.put('/api/settings/install', { expiryDays: 3 });
  assert.equal((await api.get('/api/settings')).install.expiryDays, 3);
  await api.request('PUT', '/api/settings/install', { body: { expiryDays: 0 }, expect: 400 });

  const notBefore = new Date(Date.now() + 2 * 3_600_000).toISOString();
  const created = await api.post('/api/install-jobs', { deviceIds: [installDevice.deviceId], scope: 'types', classifications: allTypes, notBefore });
  assert.deepEqual([created.created, created.expiryDays], [1, 3]);

  const early = await checkin(agent, installDevice.token, snapshot({ hostInfo: installHost, collectedAt: minutesAgo(0.8), available: [U.late, U.defender] }));
  assert.equal(early.installRequest, null, 'vor dem Zeitpunkt nicht ausgeliefert');

  const [job] = await installJobs(installDevice.deviceId);
  assert.equal(job.state, 'pending');
  assert.equal(new Date(job.notBefore).toISOString(), notBefore, 'ein einzelnes Geraet wird nicht gestreut');
  assert.equal(new Date(job.expiresAt) - new Date(job.notBefore), 3 * 86_400_000);

  await api.post(`/api/install-jobs/${job.id}/cancel`);
  assert.equal((await installJobs(installDevice.deviceId))[0].state, 'cancelled');
  await api.request('POST', `/api/install-jobs/${job.id}/cancel`, { expect: 409 });
  await api.put('/api/settings/install', { expiryDays: 14 });
});

await step('Installationsauftrag: Streuung, uebergangene Geraete', async () => {
  secondDevice = await enroll(agent, enrollmentToken, secondHost);
  await checkin(agent, secondDevice.token, snapshot({ hostInfo: secondHost, collectedAt: minutesAgo(1), available: [U.defender] }));

  // Ein alter Agent: registriert mit 0.6.3, ohne dass ein Check-in die Version ueberschreibt.
  const old = (
    await agent.request('POST', '/api/agent/v1/enroll', {
      body: { enrollmentToken, host: host(`OLD-${RUN}`), agentVersion: '0.6.3' },
    })
  ).data;

  // Zwei Geraete bekommen einen Auftrag, also wird gestreut; OLD ist zu alt.
  const start = Date.now() + 3_600_000;
  const spread = await api.post('/api/install-jobs', {
    deviceIds: [installDevice.deviceId, secondDevice.deviceId, old.deviceId],
    scope: 'types',
    classifications: allTypes,
    notBefore: new Date(start).toISOString(),
    spreadMinutes: 15,
  });
  assert.equal(spread.created, 2);
  assert.deepEqual(spread.skipped, { openJob: 0, agentTooOld: 1, notEligible: 0, nothingOpen: 0 });
  assert.equal(spread.minimumAgentVersion, '0.7.0');

  for (const id of [installDevice.deviceId, secondDevice.deviceId]) {
    const [job] = await installJobs(id);
    const offset = new Date(job.notBefore).getTime() - start;
    assert.ok(offset >= 0 && offset <= 15 * 60_000, `Start ${offset / 60_000} min nach dem Zeitpunkt`);
    await api.post(`/api/install-jobs/${job.id}/cancel`);
  }

  // Ohne Angabe gilt die Vorgabe aus den Einstellungen: erst 15, dann 0 Minuten.
  assert.equal((await api.get('/api/settings')).install.spreadMinutes, 15, 'Vorgabe der Streuung');
  await api.put('/api/settings/install', { spreadMinutes: 0 });
  await api.request('PUT', '/api/settings/install', { body: { spreadMinutes: 241 }, expect: 400 });
  const unspread = await api.post('/api/install-jobs', {
    deviceIds: [installDevice.deviceId, secondDevice.deviceId],
    scope: 'types',
    classifications: allTypes,
    notBefore: new Date(start).toISOString(),
  });
  assert.equal(unspread.created, 2);
  for (const id of [installDevice.deviceId, secondDevice.deviceId]) {
    const [job] = await installJobs(id);
    assert.equal(new Date(job.notBefore).getTime(), start, 'ohne Streuung alle zur selben Zeit');
    await api.post(`/api/install-jobs/${job.id}/cancel`);
  }
  await api.put('/api/settings/install', { spreadMinutes: 15 });

  // Fuer ui-smoke: eine Installation mit fast allen Typen — der Umfang wird lang
  // und darf die Liste nicht verbreitern.
  const longScope = await api.post('/api/install-jobs', {
    deviceIds: [installDevice.deviceId],
    scope: 'types',
    classifications: allTypes.filter((type) => type !== 'other'),
    notBefore: new Date(start).toISOString(),
  });
  assert.equal(longScope.created, 1);
  await api.post(`/api/install-jobs/${(await installJobs(installDevice.deviceId))[0].id}/cancel`);

  // Nur Sicherheitsupdates: INST hat eines offen, INST2 nur eine Definition.
  const security = await api.post('/api/install-jobs', {
    deviceIds: [installDevice.deviceId, secondDevice.deviceId],
    scope: 'types',
    classifications: ['security'],
    notBefore: new Date(start).toISOString(),
  });
  assert.deepEqual([security.created, security.skipped.nothingOpen], [1, 1]);
  await api.post(`/api/install-jobs/${(await installJobs(installDevice.deviceId))[0].id}/cancel`);

  // Faellig, nach Typ: beim Check-in gegen die Verfuegbar-Liste aufgeloest.
  // INST hat ein Sicherheits- und ein Definitionsupdate offen, nur Letzteres passt.
  await api.post('/api/install-jobs', { deviceIds: [installDevice.deviceId], scope: 'types', classifications: ['definition', 'drivers'] });
  const due = await checkin(agent, installDevice.token, snapshot({ hostInfo: installHost, collectedAt: minutesAgo(0.5), available: [U.late, U.defender] }));
  assert.deepEqual(due.installRequest?.updateIds, [U.defender.updateId]);
  await api.post(`/api/install-jobs/${due.installRequest.jobId}/cancel`);

  const drivers = await api.post('/api/install-jobs', { deviceIds: [installDevice.deviceId], scope: 'types', classifications: ['drivers'] });
  assert.deepEqual([drivers.created, drivers.skipped.nothingOpen], [0, 1]);

  await api.request('POST', '/api/install-jobs', { body: { deviceIds: [secondDevice.deviceId], scope: 'selected' }, expect: 400 });
  await api.request('POST', '/api/install-jobs', { body: { deviceIds: [secondDevice.deviceId], scope: 'types', classifications: [] }, expect: 400 });
  await api.request('POST', '/api/install-jobs', { body: { deviceIds: [secondDevice.deviceId], scope: 'types', classifications: ['gibt-es-nicht'] }, expect: 400 });
  await api.request('POST', '/api/install-jobs', { body: { deviceIds: [secondDevice.deviceId], scope: 'all' }, expect: 400 });
});

await step('Installationen: zusammengefasst, mit Fortschritt und Abbruch', async () => {
  // Die erste dieses Laufs: ein Geraet, erledigt, mit Neustart.
  const done = (await installJobs(installDevice.deviceId)).find((job) => job.state === 'done' && job.results?.length === 1);
  const listed = await api.get('/api/installations?limit=100');
  const first = listed.items.find((i) => i.id === done.installationId);
  assert.ok(first, 'die erste Installation fehlt in der Liste');
  assert.deepEqual(
    [first.scope, first.selectedCount, first.devices, first.requestedDevices, first.states.done],
    ['selected', 1, 1, 1, 1],
  );
  assert.deepEqual([first.installedUpdates, first.failedUpdates, first.rebootDevices], [1, 0, 1]);
  assert.deepEqual(first.skipped, { openJob: 0, agentTooOld: 0, notEligible: 0, nothingOpen: 0 });
  assert.ok(first.lastCompletedAt);

  // Zwei Geraete und eines, das es nicht gibt; neueste zuerst.
  const notBefore = new Date(Date.now() + 3_600_000).toISOString();
  const created = await api.post('/api/install-jobs', {
    deviceIds: [installDevice.deviceId, secondDevice.deviceId, '00000000-0000-4000-8000-000000000000'],
    scope: 'types',
    classifications: ['security', 'definition'],
    notBefore,
    spreadMinutes: 30,
  });
  assert.equal(created.created, 2);

  const newest = (await api.get('/api/installations?limit=5')).items[0];
  assert.equal(newest.id, created.installationId);
  assert.deepEqual(
    [newest.devices, newest.requestedDevices, newest.states.pending, newest.spreadMinutes, newest.createdBy],
    [2, 3, 2, 30, ADMIN.username],
  );
  assert.deepEqual(newest.classifications, ['security', 'definition']);
  assert.deepEqual(newest.skipped, { openJob: 0, agentTooOld: 0, notEligible: 1, nothingOpen: 0 });
  assert.equal(new Date(newest.notBefore).toISOString(), notBefore);

  const jobs = await api.get(`/api/installations/${created.installationId}/jobs`);
  assert.deepEqual(jobs.map((j) => j.hostname).sort(), [installHost.hostname, secondHost.hostname].sort());
  assert.ok(jobs.every((j) => j.installationId === created.installationId && j.state === 'pending'));

  assert.deepEqual(await api.post(`/api/installations/${created.installationId}/cancel`), { cancelled: 2 });
  assert.deepEqual(await api.post(`/api/installations/${created.installationId}/cancel`), { cancelled: 0 });
  assert.equal((await api.get('/api/installations?limit=5')).items[0].states.cancelled, 2);

  await api.request('GET', '/api/installations/00000000-0000-4000-8000-000000000000/jobs', { expect: 404 });
  await api.request('GET', '/api/installations?limit=500', { expect: 400 });
});

await step('Installationsauftrag: Eingespieltes wartet auf den Neustart', async () => {
  // Bis zum Neustart bietet Windows ein eingespieltes Update weiter an und
  // meldet den Versuch mit 0x80242014. Installieren laesst es sich nicht.
  const rebootHost = host(`REBOOT-${RUN}`);
  const rebootDevice = await enroll(agent, enrollmentToken, rebootHost);
  const installedToday = async () =>
    (await api.get('/api/reports/trend?days=1&interval=hour')).reduce((sum, p) => sum + p.installed, 0);
  const installedBefore = await installedToday();
  await checkin(agent, rebootDevice.token, snapshot({
    hostInfo: rebootHost,
    collectedAt: minutesAgo(2),
    available: [U.late, U.defender],
    entries: [history(U.late, { resultCode: 4, hresult: HRESULT_POST_REBOOT, occurredAt: minutesAgo(3) })],
    pendingReboot: true,
  }));

  // Der Eintrag mit 0x80242014 ist keine weitere Installation im Verlauf.
  assert.equal(await installedToday(), installedBefore, 'Warten auf den Neustart als Installation gezaehlt');

  const detail = await api.get(`/api/devices/${rebootDevice.deviceId}`);
  const byKb = Object.fromEntries(detail.updates.map((u) => [u.kbArticle, u]));
  assert.deepEqual([byKb[U.late.kbArticle].state, byKb[U.late.kbArticle].awaitingReboot], ['available', true]);
  assert.equal(byKb[U.defender.kbArticle].awaitingReboot, false);

  // Die Vorschau zaehlt es nicht, ausdruecklich gewaehlt passt es nicht, und
  // ein Auftrag ueber alle Typen bekommt nur das Uebrige.
  const preview = await api.post('/api/install-jobs/preview', { deviceIds: [rebootDevice.deviceId] });
  const counts = Object.fromEntries(preview.classifications.map((c) => [c.classification, c.updates]));
  assert.deepEqual([counts.security, counts.definition], [0, 1]);

  const selected = await api.post('/api/install-jobs', { deviceIds: [rebootDevice.deviceId], scope: 'selected', updateIds: [lateCatalogId] });
  assert.deepEqual([selected.created, selected.skipped.nothingOpen], [0, 1]);

  await api.post('/api/install-jobs', { deviceIds: [rebootDevice.deviceId], scope: 'types', classifications: allTypes });
  const due = await checkin(agent, rebootDevice.token, snapshot({ hostInfo: rebootHost, collectedAt: minutesAgo(1), available: [U.late, U.defender], pendingReboot: true }));
  assert.deepEqual(due.installRequest?.updateIds, [U.defender.updateId]);
  await api.post(`/api/install-jobs/${due.installRequest.jobId}/cancel`);
});

await step('Eingespielt, Neustart, weiter angeboten: der Neustart schliesst es nicht ab', async () => {
  // Wie ein Funktionsupdate, das Windows-Setup beim Neustart zuruecknimmt:
  // eingespielt, neu gestartet, und danach bietet Windows es wieder an.
  const loopName = `LOOP-${RUN}`;
  const loopDevice = await enroll(agent, enrollmentToken, host(loopName));
  const bootedAt = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const loopHost = (bootMinutesAgo) => host(loopName, { lastBootAt: bootedAt(bootMinutesAgo) });
  const loopUpdate = async () => {
    const detail = await api.get(`/api/devices/${loopDevice.deviceId}`);
    return detail.updates.find((u) => u.kbArticle === U.late.kbArticle);
  };

  // Eingespielt nach dem damaligen Start: wartet einfach auf den Neustart.
  await checkin(agent, loopDevice.token, snapshot({
    hostInfo: loopHost(3 * 24 * 60),
    collectedAt: minutesAgo(30),
    available: [U.late],
    entries: [history(U.late, { resultCode: 1, hresult: HRESULT_POST_REBOOT, occurredAt: minutesAgo(31) })],
    pendingReboot: true,
  }));
  let late = await loopUpdate();
  assert.deepEqual([late.awaitingReboot, late.notCompletedByReboot], [true, false]);
  assert.deepEqual(late.attempts.map((a) => [a.succeeded, a.staged]), [[true, true]], 'eingespielt, nicht installiert');

  // Neu gestartet, aber ohne Update-Daten gemeldet: Das Angebot ist nicht bestaetigt.
  await checkin(agent, loopDevice.token, {
    ...snapshot({ hostInfo: loopHost(20), collectedAt: minutesAgo(10) }),
    availableUpdates: null,
  });
  assert.equal((await loopUpdate()).notCompletedByReboot, false, 'ohne Update-Daten nichts behaupten');

  // Nach dem Neustart weiter angeboten: der Abschluss beim Neustart ist gescheitert.
  await checkin(agent, loopDevice.token, snapshot({ hostInfo: loopHost(20), collectedAt: minutesAgo(5), available: [U.late] }));
  late = await loopUpdate();
  assert.equal(late.notCompletedByReboot, true);

  const affected = await api.get(`/api/updates/${lateCatalogId}/devices`);
  assert.equal(affected.items.find((d) => d.hostname === loopName)?.notCompletedByReboot, true);
});

await step('Agent-Zustand: Protokoll ueber zwei Check-ins (fuer ui-smoke)', async () => {
  // In den Agent-Zustand gehoert nur die neue Warnung: Die alte stammt von vor
  // dem vorletzten Check-in, die gescheiterte Uebermittlung hat der Check-in
  // selbst erledigt. Die alte steht in Ortszeit mit Versatz, wie Serilog sie
  // schreibt — als Text verglichen laege sie spaeter als der Check-in.
  const inPlusTwo = (iso) => new Date(new Date(iso).getTime() + 2 * 3_600_000).toISOString().replace('Z', '+02:00');
  const logHost = host(`AGENTLOG-${RUN}`);
  const logDevice = await enroll(agent, enrollmentToken, logHost);
  await checkin(agent, logDevice.token, snapshot({ hostInfo: logHost, collectedAt: minutesAgo(20) }));

  const latest = snapshot({ hostInfo: logHost, collectedAt: minutesAgo(5) });
  latest.diagnostics.recentLogs = [
    { at: inPlusTwo(minutesAgo(30)), level: 'warning', message: 'Alte Warnung aus dem Smoke-Test' },
    { at: minutesAgo(15), level: 'warning', message: 'Uebermittlung fehlgeschlagen, 1 Snapshots bleiben in der Warteschlange: Testfehler' },
    { at: minutesAgo(12), level: 'warning', message: 'Neue Warnung aus dem Smoke-Test' },
  ];
  await checkin(agent, logDevice.token, latest);

  const detail = await api.get(`/api/devices/${logDevice.deviceId}`);
  assert.equal(detail.checkins.length, 2);
  assert.equal(detail.agentDiagnostics.recentLogs.length, 3);
});

await step('Stoerungen der Agents, nach Meldung zusammengefasst', async () => {
  const problems = await api.get('/api/agent-problems?days=1');
  const byKey = Object.fromEntries(problems.map((p) => [p.key, p]));

  // Jeder Snapshot der Tests traegt diesen Eintrag; alle Geraete fallen zusammen.
  const common = byKey['Testeintrag aus dem Smoke-Test'];
  assert.ok(common && common.devices >= 3, `${common?.devices} Geraete mit dem Testeintrag`);
  assert.equal(common.level, 'warning');
  assert.equal(common.entries.length, common.devices);

  const fresh = byKey['Neue Warnung aus dem Smoke-Test'];
  assert.deepEqual(fresh?.entries.map((e) => e.hostname), [`AGENTLOG-${RUN}`]);
  assert.ok(!problems.some((p) => p.key.startsWith('Uebermittlung fehlgeschlagen')), 'Uebermittlungsfehler als Stoerung');

  await api.request('GET', '/api/agent-problems?days=3', { expect: 400 });

  // Offline: Die Update-Suche scheitert, und im selben Durchlauf auch die
  // Uebermittlung — das Geraet war weder im Firmennetz noch im VPN. Steht
  // getrennt und zuletzt. Ohne gescheiterte Uebermittlung bleibt es Stoerung.
  const wuWarning = 'Update-Zustand nicht lesbar, Check-in ohne Update-Daten. "Search: Smoke-Offline 0x80240438."';
  const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
  // Wie der Agent nach einer gescheiterten Suche: ohne Liste der offenen Updates.
  const withLogs = (hostInfoOf, recentLogs, { searched = false } = {}) => {
    const { availableUpdates, ...rest } = snapshot({ hostInfo: hostInfoOf, collectedAt: minutesAgo(1) });
    return {
      ...rest,
      ...(searched ? { availableUpdates } : {}),
      diagnostics: { queuedSnapshots: 0, updaterTaskRegistered: true, recentLogs },
    };
  };
  const offlineHost = host(`OFFLINE-${RUN}`);
  const offlineDevice = await enroll(agent, enrollmentToken, offlineHost);
  await checkin(agent, offlineDevice.token, withLogs(offlineHost, [
    { at: ago(300), level: 'Warning', message: wuWarning },
    { at: ago(299), level: 'Warning', message: 'Uebermittlung fehlgeschlagen, 1 Snapshots bleiben in der Warteschlange: Host unbekannt' },
  ]));
  const wsusHost = host(`WSUSWEG-${RUN}`);
  const wsusDevice = await enroll(agent, enrollmentToken, wsusHost);
  await checkin(agent, wsusDevice.token, withLogs(wsusHost, [{ at: ago(200), level: 'Warning', message: wuWarning }]));

  // Danach erfolgreich: Die Suche scheiterte, die naechste gelang — etwa nach dem
  // Start, bevor das VPN stand. Dazu eine Meldung, die nichts Falsches sagt.
  const laterHost = host(`WIEDER-${RUN}`);
  const laterDevice = await enroll(agent, enrollmentToken, laterHost);
  await checkin(agent, laterDevice.token, withLogs(laterHost, [
    { at: ago(400), level: 'Warning', message: wuWarning },
    { at: ago(390), level: 'Warning', message: 'Neustart eingeleitet ("vom Benutzer bestaetigt").' },
  ], { searched: true }));

  const withOffline = await api.get('/api/agent-problems?hours=1');
  const smokeOffline = withOffline.filter((p) => p.key.includes('Smoke-Offline'));
  assert.deepEqual(
    smokeOffline.map((p) => [p.offline, p.reason, p.entries.map((e) => e.hostname)]).sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    [[false, null, [`WSUSWEG-${RUN}`]], [true, 'offline', [`OFFLINE-${RUN}`]], [true, 'resolved', [`WIEDER-${RUN}`]]],
    'Stoerung, offline und danach erfolgreich getrennt',
  );
  assert.equal(smokeOffline[0].reason, null, 'Stoerung zuerst');
  assert.ok(!withOffline.some((p) => p.key.startsWith('Neustart eingeleitet')), '"Neustart eingeleitet" ist keine Stoerung');
  assert.ok(withOffline.findIndex((p) => p.offline) > withOffline.findLastIndex((p) => !p.offline), 'Offline zuletzt');

  // Die letzte Stunde: Die Testeintraege tragen den Zeitpunkt ihres Snapshots
  // und sind frisch, also dabei. 24 Stunden meinen dasselbe wie ein Tag.
  const lastHour = await api.get('/api/agent-problems?hours=1');
  assert.ok(lastHour.some((p) => p.key === 'Testeintrag aus dem Smoke-Test'), 'frischer Eintrag fehlt in der letzten Stunde');
  const groupsOf = (list) => list.map((p) => `${p.offline}|${p.key}`).sort();
  assert.deepEqual(
    groupsOf(await api.get('/api/agent-problems?hours=24')),
    groupsOf(await api.get('/api/agent-problems?days=1')),
    'hours=24 und days=1 meinen dasselbe',
  );
  await api.request('GET', '/api/agent-problems?hours=2', { expect: 400 });
});

// --- Neustarts -------------------------------------------------------------------

await step('Neustart-Regeln in den Einstellungen', async () => {
  const defaults = (await api.get('/api/settings')).restart;
  assert.deepEqual(
    [defaults.deferralMinutes, defaults.nextMorningHour, defaults.maxDeferrals, defaults.deadlineHours, defaults.countdownMinutes, defaults.promptText],
    [[60, 240], 8, 3, 24, 10, 'Grund: {grund}'],
  );

  // BitLocker aussetzen: Vorgabe an, abschaltbar, nur Wahrheitswerte.
  assert.equal(defaults.suspendBitLocker, true);
  assert.equal((await api.put('/api/settings/restart', { suspendBitLocker: false })).suspendBitLocker, false);
  assert.equal((await api.put('/api/settings/restart', { suspendBitLocker: true })).suspendBitLocker, true);
  await api.request('PUT', '/api/settings/restart', { body: { suspendBitLocker: 'ja' }, expect: 400 });

  // Sortiert, ohne Doppel, Text getrimmt und mit einheitlichen Zeilenenden;
  // nicht Gesendetes bleibt.
  const promptText = 'Grund: {grund}\nFragen beantwortet der Service Desk.';
  const saved = await api.put('/api/settings/restart', {
    maxDeferrals: 2,
    promptText: `  ${promptText.replace('\n', '\r\n')}  \n`,
    deferralMinutes: [240, 60, 60],
  });
  assert.deepEqual([saved.maxDeferrals, saved.promptText, saved.deferralMinutes, saved.deadlineHours], [2, promptText, [60, 240], 24]);
  // Den Zusatztext bis 0.9.0 gibt es nicht mehr.
  await api.request('PUT', '/api/settings/restart', { body: { message: 'alt' }, expect: 400 });
  assert.equal((await api.put('/api/settings/restart', { nextMorningHour: null })).nextMorningHour, null);
  await api.put('/api/settings/restart', { nextMorningHour: 8 });

  await api.request('PUT', '/api/settings/restart', { body: { deadlineHours: 0 }, expect: 400 });
  await api.request('PUT', '/api/settings/restart', { body: { deferralMinutes: [1] }, expect: 400 });
  await api.request('PUT', '/api/settings/restart', { body: { nextMorningHour: 24 }, expect: 400 });
});

await step('Neustart: angefordert, gemeldet, verschoben, durch den Systemstart erledigt', async () => {
  // Ein Server und ein Agent vor 0.9.0 werden uebergangen.
  const serverHost = host(`SRV-${RUN}`, { osName: 'Windows Server 2022 Standard' });
  const server = await enroll(agent, enrollmentToken, serverHost);
  await checkin(agent, server.token, snapshot({ hostInfo: serverHost, collectedAt: minutesAgo(1) }));
  const old = (
    await agent.request('POST', '/api/agent/v1/enroll', {
      body: { enrollmentToken, host: host(`OLDR-${RUN}`), agentVersion: '0.8.2' },
    })
  ).data;

  const created = await api.post('/api/restart-jobs', {
    deviceIds: [device.deviceId, server.deviceId, old.deviceId],
    reason: 'Updates abschliessen',
  });
  assert.equal(created.created, 1);
  assert.deepEqual(created.skipped, { openJob: 0, agentTooOld: 1, server: 1, notEligible: 0 });
  assert.equal(created.minimumAgentVersion, '0.9.0');
  const again = await api.post('/api/restart-jobs', { deviceIds: [device.deviceId] });
  assert.deepEqual([again.created, again.skipped.openJob, again.requestId], [0, 1, null]);

  // Beim Check-in, mit den Regeln zum Zeitpunkt des Anlegens.
  const current = (minutes, extra = {}) =>
    snapshot({ hostInfo: { ...hostInfo, ...extra }, collectedAt: minutesAgo(minutes), available: [U.defender, U.late], pendingReboot: true });
  const delivered = (await checkin(agent, device.token, current(0.5))).restartRequest;
  assert.equal(delivered?.reason, 'Updates abschliessen');
  assert.equal(delivered.suspendBitLocker, false, 'von Hand angefordert: BitLocker bleibt');
  assert.deepEqual(
    [delivered.maxDeferrals, delivered.promptText, delivered.message, delivered.deferralMinutes, delivered.nextMorningHour, delivered.deadlineHours, delivered.countdownMinutes],
    [2, 'Grund: {grund}\nFragen beantwortet der Service Desk.', null, [60, 240], 8, 24, 10],
  );

  // Gemeldet und verschoben, von einem Benutzer; fremde Geraete schliessen ihn nicht.
  const jobId = delivered.jobId;
  const deadlineAt = new Date(Date.now() + 24 * 3_600_000).toISOString();
  await agent.post('/api/agent/v1/restart-result', { jobId, state: 'notified', deadlineAt, deferrals: 0, user: 'TEST\\lena' }, { token: device.token });
  const until = new Date(Date.now() + 3_600_000).toISOString();
  await agent.post('/api/agent/v1/restart-result', { jobId, state: 'deferred', deferredUntil: until, deferrals: 1, user: 'TEST\\lena' }, { token: device.token });
  await agent.request('POST', '/api/agent/v1/restart-result', { body: { jobId, state: 'restarting' }, token: server.token, expect: 404 });

  const [deferred] = await api.get(`/api/restart-jobs?deviceId=${device.deviceId}`);
  assert.deepEqual([deferred.state, deferred.deferrals, deferred.lastUser], ['deferred', 1, 'TEST\\lena']);
  assert.equal(new Date(deferred.deferredUntil).toISOString(), until);
  assert.equal(new Date(deferred.deadlineAt).toISOString(), deadlineAt);
  assert.deepEqual(deferred.events.map((e) => e.state), ['delivered', 'notified', 'deferred']);

  // Bis zum Einleiten geht er weiter mit, danach nicht mehr.
  assert.equal((await checkin(agent, device.token, current(0.4))).restartRequest?.jobId, jobId);
  const restartingAt = new Date(Date.now() - 60_000).toISOString();
  await agent.post('/api/agent/v1/restart-result', { jobId, state: 'restarting', at: restartingAt, user: 'TEST\\lena', note: 'vom Benutzer bestaetigt' }, { token: device.token });
  assert.equal((await checkin(agent, device.token, current(0.3))).restartRequest, null);
  assert.equal((await api.get(`/api/restart-jobs?deviceId=${device.deviceId}`))[0].state, 'restarting');

  // Erledigt erst mit einem gemeldeten Systemstart nach dem Einleiten.
  await checkin(agent, device.token, current(0.2, { lastBootAt: new Date().toISOString() }));
  const [done] = await api.get(`/api/restart-jobs?deviceId=${device.deviceId}`);
  assert.equal(done.state, 'done');
  assert.ok(done.completedAt);

  const request = (await api.get('/api/restart-requests?limit=5')).items.find((r) => r.id === created.requestId);
  assert.deepEqual(
    [request.devices, request.requestedDevices, request.states.done, request.deferrals, request.rules.maxDeferrals, request.createdBy],
    [1, 3, 1, 1, 2, ADMIN.username],
  );
  assert.deepEqual(request.skipped, created.skipped);
  const jobs = await api.get(`/api/restart-requests/${created.requestId}/jobs`);
  assert.deepEqual(jobs.map((j) => [j.hostname, j.state]), [[HOST, 'done']]);
});

await step('Neustart abgebrochen: die Meldung entfaellt beim naechsten Check-in', async () => {
  const created = await api.post('/api/restart-jobs', { deviceIds: [device.deviceId] });
  assert.equal(created.created, 1);
  const current = (minutes) =>
    snapshot({ hostInfo, collectedAt: minutesAgo(minutes), available: [U.defender, U.late], pendingReboot: true });
  assert.ok((await checkin(agent, device.token, current(0.15))).restartRequest);

  assert.deepEqual(await api.post(`/api/restart-requests/${created.requestId}/cancel`), { cancelled: 1 });
  assert.deepEqual(await api.post(`/api/restart-requests/${created.requestId}/cancel`), { cancelled: 0 });
  assert.equal((await checkin(agent, device.token, current(0.1))).restartRequest, null);

  const [job] = await api.get(`/api/restart-jobs?deviceId=${device.deviceId}`);
  assert.equal(job.state, 'cancelled');
  await api.request('POST', `/api/restart-jobs/${job.id}/cancel`, { expect: 409 });

  await api.request('GET', '/api/restart-requests/00000000-0000-4000-8000-000000000000/jobs', { expect: 404 });
  await api.request('POST', '/api/restart-jobs', { body: { deviceIds: [] }, expect: 400 });
  await api.request('GET', '/api/restart-requests?limit=500', { expect: 400 });

  await api.put('/api/settings/restart', { maxDeferrals: 3, promptText: 'Grund: {grund}' });
});

// --- Agent ohne Windows Update, ueberholte Auftraege ----------------------------

await step('Check-in ohne Update-Daten: Zustaende bleiben, Geraet gilt als gemeldet', async () => {
  const blindHost = host(`NOWU-${RUN}`);
  const blind = await enroll(agent, enrollmentToken, blindHost);
  await checkin(agent, blind.token, snapshot({ hostInfo: blindHost, collectedAt: minutesAgo(5), available: [U.defender, U.late] }));

  // Windows Update haengt: die Liste null oder ganz weggelassen, keine Historie.
  const withNull = { ...snapshot({ hostInfo: blindHost, collectedAt: minutesAgo(2) }), availableUpdates: null };
  const { availableUpdates: _omitted, ...without } = snapshot({ hostInfo: blindHost, collectedAt: minutesAgo(1) });
  const res = await agent.post('/api/agent/v1/checkin/batch', { snapshots: [withNull, without] }, { token: blind.token });
  assert.deepEqual(res.results.map((r) => r.outcome), ['accepted', 'accepted']);

  const detail = await api.get(`/api/devices/${blind.deviceId}`);
  const state = Object.fromEntries(detail.updates.map((u) => [u.kbArticle, u.state]));
  assert.deepEqual(
    [state[U.defender.kbArticle], state[U.late.kbArticle]],
    ['available', 'available'],
    'ohne Liste darf nichts als verschwunden gelten',
  );
  assert.equal(detail.checkins.length, 3);
  assert.equal(new Date(detail.lastSeenAt).getTime(), new Date(without.collectedAt).getTime());
});

await step('Agent-Auftrag: einzeln abbrechen; auf die aktuelle Version bleibt er trotz neuerer Meldung', async () => {
  const current = (await api.get('/api/agent-releases')).find((r) => r.isCurrent);
  const newerHost = host(`NEWER-${RUN}`);
  const newer = (
    await agent.request('POST', '/api/agent/v1/enroll', {
      body: { enrollmentToken, host: newerHost, agentVersion: '0.6.0' },
    })
  ).data;
  const created = await api.post('/api/agent-update-jobs', { deviceIds: [newer.deviceId] });
  assert.equal(created.created, 1);

  // Meldet sich mit einer Fassung ueber der aktuellen. Ein Auftrag auf die
  // aktuelle Version ist ein bewusstes Zurueck und bleibt deshalb stehen;
  // ueberholt ist nur, was auf eine aeltere, nicht aktuelle Version zielt
  // (Unit-Test agent-version).
  const res = await checkin(agent, newer.token, {
    ...snapshot({ hostInfo: newerHost, collectedAt: minutesAgo(1) }),
    agentVersion: '99.0.0',
  });
  assert.equal(res.agentUpdate?.targetVersion, current.version);

  const [job] = await api.get(`/api/agent-update-jobs?deviceId=${newer.deviceId}`);
  assert.deepEqual(await api.post(`/api/agent-update-jobs/${job.id}/cancel`), { cancelled: 1 });
  await api.request('POST', `/api/agent-update-jobs/${job.id}/cancel`, { expect: 404 });

  const rollout = (await api.get('/api/agent-rollouts?limit=5')).items.find((r) => r.id === created.rolloutId);
  assert.deepEqual([rollout.states.cancelled, rollout.states.failed], [1, 0]);
});

// --- Hardware -------------------------------------------------------------------

await step('Hardware: gemeldet, bleibt ohne neue Angaben stehen, Unbekanntes abgelehnt', async () => {
  const hwHost = host(`HW-${RUN}`);
  const hwDevice = await enroll(agent, enrollmentToken, hwHost);
  const hardware = {
    manufacturer: 'LENOVO',
    model: '21HD003LMZ',
    family: 'ThinkPad T14 Gen 4',
    serialNumber: `PF${RUN}`,
    chassis: 'notebook',
    firmware: 'uefi',
    biosVersion: 'R2FET60W (1.40 )',
    biosDate: '2025-03-12T00:00:00+00:00',
    processor: { name: '13th Gen Intel(R) Core(TM) i7-1365U', cores: 10, logicalProcessors: 12, maxClockMhz: 1800, count: 1 },
    memoryBytes: 34359738368,
    memoryModules: [
      { slot: 'DIMM A', type: 'DDR5', capacityBytes: 17179869184, speedMhz: 5200, manufacturer: 'Samsung', partNumber: 'M425R2GA3BB0-CWMOD' },
      { slot: 'DIMM B', type: 'DDR5', capacityBytes: 17179869184, speedMhz: 5200, manufacturer: 'Samsung', partNumber: 'M425R2GA3BB0-CWMOD' },
    ],
    disks: [{ model: 'SAMSUNG MZVL21T0HCLR', sizeBytes: 1024209543168, mediaType: 'ssd', busType: 'NVMe' }],
    volumes: [{ drive: 'C:', label: 'Windows', fileSystem: 'NTFS', sizeBytes: 1023000000000, freeBytes: 412000000000, bitLocker: 'on' }],
    tpm: { present: true, version: '2.0', enabled: true, activated: true, manufacturer: 'INTC' },
    secureBoot: true,
    graphics: [{ name: 'Intel(R) Iris(R) Xe Graphics', driverVersion: '31.0.101.5186' }],
    networkAdapters: [{ name: 'Intel(R) Wi-Fi 6E AX211 160MHz', connection: 'WLAN', macAddress: 'AA-BB-CC-DD-EE-FF', kind: 'wifi', connected: true, speedBitsPerSecond: 2402000000 }],
    monitors: [{ manufacturer: 'DEL', name: 'DELL U2722D', serialNumber: 'ABC123', year: 2022, internal: false }],
    battery: { name: '5B10W51867', manufacturer: 'SMP', designCapacityMwh: 52500, fullChargeCapacityMwh: 47100, cycleCount: 112 },
  };

  const first = snapshot({ hostInfo: hwHost, collectedAt: minutesAgo(10) });
  await checkin(agent, hwDevice.token, { ...first, hardware });
  let detail = await api.get(`/api/devices/${hwDevice.deviceId}`);
  assert.deepEqual(
    [detail.hardware?.family, detail.hardware?.volumes?.[0]?.bitLocker, detail.hardware?.tpm?.version, detail.hardware?.battery?.cycleCount],
    ['ThinkPad T14 Gen 4', 'on', '2.0', 112],
  );
  assert.deepEqual(detail.hardware?.memoryModules?.map((m) => [m.slot, m.type]), [['DIMM A', 'DDR5'], ['DIMM B', 'DDR5']]);
  assert.equal(new Date(detail.hardwareReportedAt).getTime(), new Date(first.collectedAt).getTime());

  // In den Auswertungen wie in den Geraete-Details: „Lenovo“, die Modellreihe, die Nummer extra.
  const hwReport = await api.post('/api/report-builder/run', {
    source: 'devices',
    dimensions: [{ field: 'manufacturer' }, { field: 'model' }, { field: 'modelNumber' }],
    measures: [],
    filters: [{ field: 'hostname', op: 'eq', value: hwHost.hostname }],
  });
  assert.deepEqual(hwReport.rows, [['Lenovo', 'ThinkPad T14 Gen 4', '21HD003LMZ']]);

  // Der naechste Check-in ohne Hardware: Die bisherige bleibt, samt Zeitpunkt.
  await checkin(agent, hwDevice.token, snapshot({ hostInfo: hwHost, collectedAt: minutesAgo(5) }));
  detail = await api.get(`/api/devices/${hwDevice.deviceId}`);
  assert.equal(detail.hardware?.serialNumber, `PF${RUN}`);
  assert.equal(new Date(detail.hardwareReportedAt).getTime(), new Date(first.collectedAt).getTime());

  // Unbekannte Felder und Werte lehnt das Backend ab, wie im Rest des Snapshots.
  const later = () => snapshot({ hostInfo: hwHost, collectedAt: minutesAgo(1) });
  await checkin(agent, hwDevice.token, { ...later(), hardware: { ...hardware, unbekannt: 1 } }, 400);
  await checkin(agent, hwDevice.token, { ...later(), hardware: { ...hardware, chassis: 'toaster' } }, 400);
});

// --- Agent 0.11.0: Neustart-Quellen und Anmeldungen ------------------------------

await step('Neustart-Quellen getrennt gemeldet; ohne Angabe bleibt die Quelle offen', async () => {
  const srcHost = host(`SRC-${RUN}`);
  const srcDevice = await enroll(agent, enrollmentToken, srcHost);

  await checkin(agent, srcDevice.token, snapshot({ hostInfo: srcHost, collectedAt: minutesAgo(10), pendingReboot: true }));
  let detail = await api.get(`/api/devices/${srcDevice.deviceId}`);
  assert.equal(detail.checkins[0].pendingRebootSources, null, 'Agent vor 0.11.0: Quelle unbekannt');

  await checkin(
    agent,
    srcDevice.token,
    snapshot({ hostInfo: srcHost, collectedAt: minutesAgo(5), pendingReboot: true, pendingRebootSources: ['windowsUpdate', 'componentServicing'] }),
  );
  detail = await api.get(`/api/devices/${srcDevice.deviceId}`);
  assert.deepEqual(detail.checkins[0].pendingRebootSources, ['windowsUpdate', 'componentServicing']);
  const [row] = (await api.get(`/api/devices?search=${srcHost.hostname}`)).items;
  assert.deepEqual([row.pendingReboot, row.pendingRebootSources], [true, ['windowsUpdate', 'componentServicing']]);

  await checkin(agent, srcDevice.token, snapshot({ hostInfo: srcHost, collectedAt: minutesAgo(1), pendingRebootSources: [] }));
  detail = await api.get(`/api/devices/${srcDevice.deviceId}`);
  assert.deepEqual([detail.checkins[0].pendingReboot, detail.checkins[0].pendingRebootSources], [false, []]);

  await checkin(agent, srcDevice.token, { ...snapshot({ hostInfo: srcHost, collectedAt: minutesAgo(0.5) }), pendingRebootSources: 'windowsUpdate' }, 400);
});

await step('Anmeldungen: je Konto mit Verlauf, doppelt Gemeldetes einmal, Unvollstaendiges abgelehnt', async () => {
  const logonHost = host(`LOGON-${RUN}`);
  const logonDevice = await enroll(agent, enrollmentToken, logonHost);
  const lena = { user: 'TEST\\lena', sid: 'S-1-5-21-1000-2000-3000-1104' };
  const admin = { user: 'TEST\\admin.kurt', sid: 'S-1-5-21-1000-2000-3000-1500' };
  const logons = [
    { ...lena, kind: 'console', at: minutesAgo(300) },
    { ...admin, kind: 'remote', at: minutesAgo(120) },
    { ...lena, kind: 'console', at: minutesAgo(60) },
    { ...lena, kind: 'cached', at: minutesAgo(30) },
  ];

  // Ohne Anmeldungen: leere Liste, kein Fehler.
  assert.deepEqual(await api.get(`/api/devices/${logonDevice.deviceId}/logons`), []);

  await checkin(agent, logonDevice.token, snapshot({ hostInfo: logonHost, collectedAt: minutesAgo(10), logons }));
  // Ein neu installierter Agent liest das Protokoll noch einmal von vorn. Dazu,
  // fuer ui-smoke, wer gerade angemeldet ist.
  await checkin(
    agent,
    logonDevice.token,
    snapshot({
      hostInfo: logonHost,
      collectedAt: minutesAgo(5),
      logons: logons.slice(1),
      sessions: [{ sessionId: 1, ...lena, kind: 'console', state: 'active', locked: true, logonAt: logons[3].at }],
    }),
  );

  const users = await api.get(`/api/devices/${logonDevice.deviceId}/logons`);
  assert.deepEqual(
    users.map((u) => [u.user, u.lastKind, u.logons, u.history.length]),
    [[lena.user, 'cached', 3, 3], [admin.user, 'remote', 1, 1]],
  );
  assert.deepEqual(users[0].history.map((h) => h.kind), ['cached', 'console', 'console'], 'neueste zuerst');
  assert.equal(new Date(users[0].lastLogonAt).getTime(), new Date(logons[3].at).getTime());

  // 0.11.0 zaehlte das Entsperren mit: Was ein solcher Agent schickt, faellt weg.
  await checkin(agent, logonDevice.token, {
    ...snapshot({ hostInfo: logonHost, collectedAt: minutesAgo(4), logons: [{ ...lena, kind: 'console', at: minutesAgo(4) }] }),
    agentVersion: '0.11.0',
  });
  assert.equal((await api.get(`/api/devices/${logonDevice.deviceId}/logons`))[0].logons, 3, 'Anmeldung von 0.11.0 verworfen');

  const later = () => snapshot({ hostInfo: logonHost, collectedAt: minutesAgo(1) });
  await checkin(agent, logonDevice.token, { ...later(), logons: [{ user: lena.user, kind: 'console', at: minutesAgo(1) }] }, 400);
  await checkin(agent, logonDevice.token, { ...later(), logons: [{ ...lena, kind: 'console', at: 'gestern' }] }, 400);
  await api.request('GET', '/api/devices/00000000-0000-4000-8000-000000000000/logons', { expect: 404 });
});

await step('Angemeldete Benutzer: Stand vom letzten Check-in, ohne Angabe bleibt er', async () => {
  const sessHost = host(`SESS-${RUN}`);
  const sessDevice = await enroll(agent, enrollmentToken, sessHost);
  await checkin(agent, sessDevice.token, snapshot({ hostInfo: sessHost, collectedAt: minutesAgo(10) }));
  let detail = await api.get(`/api/devices/${sessDevice.deviceId}`);
  assert.deepEqual([detail.sessions, detail.sessionsReportedAt], [null, null], 'vor 0.11.1: nie gemeldet');

  const sessions = [
    // Die letzte Eingabe an der Konsole ist bei Windows veraltet, hier aelter als die Anmeldung.
    { sessionId: 1, user: 'TEST\\lena', sid: 'S-1-5-21-1000-2000-3000-1104', kind: 'console', state: 'active', locked: true, logonAt: minutesAgo(240), lastInputAt: minutesAgo(2 * 24 * 60) },
    { sessionId: 3, user: 'TEST\\admin.kurt', sid: 'S-1-5-21-1000-2000-3000-1500', kind: 'remote', state: 'active', locked: false, logonAt: minutesAgo(60), lastInputAt: minutesAgo(25) },
    { sessionId: 4, user: 'TEST\\max', state: 'disconnected', logonAt: minutesAgo(600) },
  ];
  const reported = snapshot({ hostInfo: sessHost, collectedAt: minutesAgo(5), sessions });
  await checkin(agent, sessDevice.token, reported);
  detail = await api.get(`/api/devices/${sessDevice.deviceId}`);
  assert.deepEqual(
    detail.sessions.map((s) => [s.sessionId, s.user, s.kind ?? null, s.state, s.locked ?? null]),
    [[1, 'TEST\\lena', 'console', 'active', true], [3, 'TEST\\admin.kurt', 'remote', 'active', false], [4, 'TEST\\max', null, 'disconnected', null]],
  );
  assert.equal(new Date(detail.sessionsReportedAt).getTime(), new Date(reported.collectedAt).getTime());
  assert.deepEqual(
    detail.sessions.map((s) => s.lastInputAt ?? null).map((at) => (at ? new Date(at).getTime() : null)),
    [null, new Date(sessions[1].lastInputAt).getTime(), null],
    'letzte Eingabe nur bei Remotedesktop',
  );

  // Ohne Angabe bleibt der Stand; eine leere Liste heisst: niemand angemeldet.
  await checkin(agent, sessDevice.token, snapshot({ hostInfo: sessHost, collectedAt: minutesAgo(3) }));
  assert.equal((await api.get(`/api/devices/${sessDevice.deviceId}`)).sessions.length, 3);
  await checkin(agent, sessDevice.token, snapshot({ hostInfo: sessHost, collectedAt: minutesAgo(2), sessions: [] }));
  assert.deepEqual((await api.get(`/api/devices/${sessDevice.deviceId}`)).sessions, []);

  await checkin(agent, sessDevice.token, { ...snapshot({ hostInfo: sessHost, collectedAt: minutesAgo(1) }), sessions: [{ sessionId: 1, user: 'x' }] }, 400);
});

// --- Neustart nach einer Installation ---------------------------------------------

await step('Neustart nach Installation: sofort angefordert, eine Anforderung je Installation, Server uebergangen', async () => {
  const make = async (name, extra) => {
    const info = host(`${name}-${RUN}`, extra);
    const enrolled = await enroll(agent, enrollmentToken, info);
    await checkin(agent, enrolled.token, snapshot({ hostInfo: info, collectedAt: minutesAgo(3), available: [U.late] }));
    return { ...enrolled, info };
  };
  const a = await make('RSTA');
  const f = await make('RSTF');
  const b = await make('RSTB');
  const srv = await make('RSTS', { osName: 'Windows Server 2022 Standard' });

  const created = await api.post('/api/install-jobs', {
    deviceIds: [a.deviceId, f.deviceId, b.deviceId, srv.deviceId],
    scope: 'selected',
    updateIds: [lateCatalogId],
    spreadMinutes: 0,
    restartAfter: true,
  });
  assert.equal(created.created, 4);

  // Abholen, starten, melden: a, f und der Server brauchen einen Neustart, b nicht.
  const run = async (device, rebootRequired) => {
    const { installRequest } = await checkin(agent, device.token, snapshot({ hostInfo: device.info, collectedAt: minutesAgo(2), available: [U.late] }));
    assert.ok(installRequest, `${device.info.hostname}: Auftrag ausgeliefert`);
    await agent.post('/api/agent/v1/install-result', { jobId: installRequest.jobId, state: 'running' }, { token: device.token });
    await agent.post(
      '/api/agent/v1/install-result',
      { jobId: installRequest.jobId, state: 'done', results: [{ updateId: U.late.updateId, offered: true, resultCode: 2, hresult: 0, rebootRequired }] },
      { token: device.token },
    );
  };
  await run(a, true);
  await run(f, true);
  await run(b, false);
  await run(srv, true);

  const [jobA] = await installJobs(a.deviceId);
  const [jobF] = await installJobs(f.deviceId);
  const [jobB] = await installJobs(b.deviceId);
  const [jobS] = await installJobs(srv.deviceId);
  assert.deepEqual([jobA.restartAfter, jobA.restart?.state, jobA.restart?.skipped], [true, 'pending', null]);
  assert.equal(jobF.restart?.requestId, jobA.restart.requestId, 'eine Anforderung je Installation');
  assert.equal(jobB.restart, null, 'kein Neustart noetig, keiner angefordert');
  assert.deepEqual([jobS.restart?.requestId, jobS.restart?.skipped], [null, 'server']);

  const request = (await api.get('/api/restart-requests?limit=10')).items.find((r) => r.id === jobA.restart.requestId);
  assert.deepEqual(
    [request.installationId, request.reason, request.devices, request.requestedDevices, request.createdBy],
    [created.installationId, 'Updates abschliessen', 2, 2, ADMIN.username],
  );
  const installation = (await api.get('/api/installations?limit=10')).items.find((i) => i.id === created.installationId);
  assert.deepEqual([installation.restartAfter, installation.restartRequestId, installation.rebootDevices], [true, request.id, 3]);
  const [restartJob] = await api.get(`/api/restart-jobs?deviceId=${a.deviceId}`);
  assert.equal(restartJob.installationId, created.installationId);

  // Beim naechsten Check-in zugestellt, mit den Regeln aus den Einstellungen.
  const delivered = (await checkin(agent, a.token, snapshot({ hostInfo: a.info, collectedAt: minutesAgo(1), pendingReboot: true }))).restartRequest;
  assert.equal(delivered?.reason, 'Updates abschliessen');
  assert.equal(delivered.maxDeferrals, 3);
  // Nach einer Installation: BitLocker fuer den Neustart aussetzen (Vorgabe an).
  assert.equal(delivered.suspendBitLocker, true);

  // Ein Hinweis landet nur im Verlauf, ohne den Zustand zu aendern — auch spaeter.
  await agent.post('/api/agent/v1/restart-result', { jobId: delivered.jobId, state: 'info', note: 'BitLocker wieder aktiv' }, { token: a.token });
  const [noted] = await api.get(`/api/restart-jobs?deviceId=${a.deviceId}`);
  assert.equal(noted.events.at(-1).note, 'BitLocker wieder aktiv');
  assert.equal(noted.state, 'delivered');
  await agent.request('POST', '/api/agent/v1/restart-result', { body: { jobId: delivered.jobId, state: 'info', note: 'x' }, token: b.token, expect: 404 });
});

await step('Neustart nach Installation: nicht bestellt, schon neu gestartet, schon angefordert', async () => {
  const make = async (name) => {
    const info = host(`${name}-${RUN}`);
    const enrolled = await enroll(agent, enrollmentToken, info);
    await checkin(agent, enrolled.token, snapshot({ hostInfo: info, collectedAt: minutesAgo(3), available: [U.late] }));
    return { ...enrolled, info };
  };
  const install = async (device, restartAfter, extra = {}) => {
    await api.post('/api/install-jobs', { deviceIds: [device.deviceId], scope: 'selected', updateIds: [lateCatalogId], restartAfter, ...extra });
    const { installRequest } = await checkin(agent, device.token, snapshot({ hostInfo: device.info, collectedAt: minutesAgo(2), available: [U.late] }));
    await agent.post('/api/agent/v1/install-result', { jobId: installRequest.jobId, state: 'running' }, { token: device.token });
    await agent.post(
      '/api/agent/v1/install-result',
      { jobId: installRequest.jobId, state: 'done', results: [{ updateId: U.late.updateId, offered: true, resultCode: 2, hresult: 0, rebootRequired: true }] },
      { token: device.token },
    );
    return (await installJobs(device.deviceId))[0];
  };

  // Ohne Haekchen: wie bisher kein Neustart.
  const plain = await make('RSTN');
  const plainJob = await install(plain, false);
  assert.deepEqual([plainJob.restartAfter, plainJob.restart], [false, null]);
  assert.deepEqual(await api.get(`/api/restart-jobs?deviceId=${plain.deviceId}`), []);

  // BitLocker je Installation: hier ausgeschaltet, obwohl die Einstellung es vorgibt.
  const pin = await make('RSTP');
  const pinJob = await install(pin, true, { suspendBitLocker: false });
  const pinDelivered = (await checkin(agent, pin.token, snapshot({ hostInfo: pin.info, collectedAt: minutesAgo(1), pendingReboot: true })))
    .restartRequest;
  assert.equal(pinDelivered?.suspendBitLocker, false, 'je Installation ausgeschaltet');
  const pinInstallation = (await api.get('/api/installations?limit=20')).items.find((i) => i.id === pinJob.installationId);
  assert.equal(pinInstallation.suspendBitLocker, false);

  // Neu gestartet, bevor der Auftrag ankommt: erledigt, ohne Meldung beim Benutzer.
  const early = await make('RSTE');
  await install(early, true);
  // Mit etwas Abstand zum Beginn der Installation, falls die Uhren leicht auseinandergehen.
  const bootedAt = new Date(Date.now() + 30_000).toISOString();
  const afterBoot = await checkin(
    agent,
    early.token,
    snapshot({ hostInfo: { ...early.info, lastBootAt: bootedAt }, collectedAt: minutesAgo(0.5) }),
  );
  assert.equal(afterBoot.restartRequest, null, 'nicht mehr zugestellt');
  const [earlyRestart] = await api.get(`/api/restart-jobs?deviceId=${early.deviceId}`);
  assert.equal(earlyRestart.state, 'done');

  // Schon von Hand angefordert: Der schliesst die Installation ebenso ab.
  const manual = await make('RSTM');
  const manualRequest = await api.post('/api/restart-jobs', { deviceIds: [manual.deviceId] });
  const manualJob = await install(manual, true);
  assert.equal(manualJob.restart?.requestId, manualRequest.requestId);
  assert.equal((await api.get(`/api/restart-jobs?deviceId=${manual.deviceId}`)).length, 1, 'kein zweiter Neustart');
  // Abgebrochen: ui-smoke oeffnet die juengste Anforderung und erwartet ein abgeschlossenes Geraet.
  await api.post(`/api/restart-requests/${manualRequest.requestId}/cancel`);
  assert.equal((await installJobs(manual.deviceId))[0].restart?.state, 'cancelled');

  await api.request('POST', '/api/install-jobs', {
    body: { deviceIds: [manual.deviceId], scope: 'selected', updateIds: [lateCatalogId], restartAfter: 'ja' },
    expect: 400,
  });
  await api.request('POST', '/api/install-jobs', {
    body: { deviceIds: [manual.deviceId], scope: 'selected', updateIds: [lateCatalogId], suspendBitLocker: 'ja' },
    expect: 400,
  });
});

// --- Auslieferung des Frontends -------------------------------------------------

await step('Frontend und API-Grenze', async () => {
  for (const path of ['/', '/devices']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    assert.match(await res.text(), /<div id="app">/, path);
  }
  const missing = await fetch(`${base}/api/gibt-es-nicht`);
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('content-type') ?? '', /json/, 'unbekannter API-Pfad liefert HTML statt JSON');
});

await step('Abmelden', async () => {
  const res = await api.post('/api/auth/logout');
  assert.equal(res.ok, true);
});

finish();
console.log(`Geraet ${HOST} (${device?.deviceId ?? '-'})`);
