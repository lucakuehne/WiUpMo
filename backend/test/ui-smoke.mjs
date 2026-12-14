/**
 * Prueft die Oberflaeche im Browser und legt Bildschirmfotos ab. Laeuft im
 * Playwright-Container des Test-Stacks (deploy/test-stack.ps1 legt das Skript
 * nach /work, wo das Paket playwright installiert ist).
 *
 *   node ui-smoke.mjs [Basis-URL] [Ausgabeverzeichnis]
 *
 * Am sinnvollsten nach smoke.mjs und ad-smoke.mjs: Dann gibt es Geraete,
 * Updates und Abgleiche, und die Seiten zeigen mehr als leere Tabellen. Auf
 * einer leeren Instanz richtet der Test das Administratorkonto selbst ein.
 */
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const [base = 'http://backend:3000', out = '/out'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const USER = process.env.SMOKE_USER ?? 'admin';
const PASSWORD = process.env.SMOKE_PASSWORD ?? 'nur-fuer-den-test-stack';
const SETTINGS = ['ad', 'agent', 'auth', 'operation'];

await mkdir(out, { recursive: true });

const results = [];
const problems = new Set();
let shot = 0;

async function step(name, fn) {
  process.stdout.write(`- ${name} ... `);
  try {
    await fn();
    results.push({ name, ok: true });
    console.log('ok');
  } catch (error) {
    results.push({ name, ok: false });
    console.log('FEHLER');
    // Die erste Zeile nennt nur die Zeitueberschreitung; welcher Locator es
    // war, steht im Protokoll darunter.
    const lines = (error instanceof Error ? error.message : String(error)).split('\n');
    console.log(`    ${lines[0]}`);
    const waiting = lines.find((line) => /waiting for/.test(line));
    if (waiting) console.log(`    ${waiting.trim()}`);
    // `page` gibt es erst nach den ersten Schritten.
    await globalThis.failurePage?.screenshot({ path: join(out, `fehler-${results.length}.png`), fullPage: true }).catch(() => {});
  }
}

/**
 * Keine Tabelle breiter als ihr Platz: Sonst scrollt sie in sich, statt dass
 * lange Texte umbrechen. Auf dem Desktop soll das nirgends vorkommen.
 */
async function assertNoTableScroll(page, where) {
  const wide = await page.locator('[data-slot=table-container]').evaluateAll((boxes) =>
    boxes.filter((box) => box.scrollWidth > box.clientWidth + 1).map((box) => box.scrollWidth - box.clientWidth),
  );
  if (wide.length > 0) throw new Error(`${where}: ${wide.length} Tabelle(n) zu breit, um ${wide.join(', ')} px`);
}

/** Ein Foto der ganzen Seite, fortlaufend nummeriert. */
async function capture(page, name) {
  // Diagramme und Uebergaenge zur Ruhe kommen lassen.
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
  shot += 1;
  await page.screenshot({ path: join(out, `${String(shot).padStart(2, '0')}-${name}.png`), fullPage: true });
}

/**
 * Fehler im Browser sammeln. Abgelehnte Anmeldungen (401) gehoeren zum Test
 * und erscheinen in Chromium ebenfalls als Konsolenfehler.
 */
function watch(page, label) {
  page.on('pageerror', (error) => problems.add(`${label}: Seitenfehler ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (/status of 401/.test(message.text())) return;
    problems.add(`${label}: Konsole ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 500) problems.add(`${label}: ${response.status()} ${response.url()}`);
  });
}

async function signIn(page) {
  await page.goto(`${base}/login`);
  await page.locator('#username').fill(USER);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  // Nach der Anmeldung landet die App auf der Geraeteliste, nicht auf dem
  // Dashboard.
  await page.goto(`${base}/`);
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-CH', colorScheme: 'light' });
const page = await context.newPage();
globalThis.failurePage = page;
watch(page, 'hell');

await step('Einrichtung, falls die Instanz leer ist', async () => {
  const status = await (await page.request.get(`${base}/api/auth/status`)).json();
  if (!status.setupRequired) return;
  await page.goto(`${base}/setup`);
  await capture(page, 'einrichtung');
  await page.locator('#username').fill(USER);
  await page.locator('#password').fill(PASSWORD);
  await page.locator('#repeat').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => !url.pathname.startsWith('/setup'));
  await page.context().clearCookies();
});

await step('Anmeldeseite und falsches Passwort', async () => {
  await page.goto(`${base}/login`);
  await page.locator('#username').waitFor();
  await capture(page, 'anmeldung');
  await page.locator('#username').fill(USER);
  await page.locator('#password').fill('falsch');
  await page.locator('button[type="submit"]').click();
  await page.locator('[role="alert"]').first().waitFor({ timeout: 10_000 });
  await capture(page, 'anmeldung-fehler');
});

await step('Anmelden und Dashboard', async () => {
  await signIn(page);
  await capture(page, 'dashboard');
});

await step('Dashboard merkt sich den Zeitraum', async () => {
  // smoke.mjs hat 30 Tage, woechentlich gespeichert.
  const range = page.getByRole('combobox').first();
  await range.filter({ hasText: '30 Tage' }).waitFor({ timeout: 10_000 });
  await page.getByRole('combobox', { name: 'Intervall' }).filter({ hasText: /chentlich/ }).waitFor({ timeout: 5_000 });

  // Gespeichert wird nebenher; erst danach neu laden.
  const saved = page.waitForResponse((res) => res.url().endsWith('/api/preferences') && res.request().method() === 'PUT');
  await range.click();
  await page.getByRole('option', { name: '7 Tage' }).click();
  await saved;
  await page.reload();
  await page.getByRole('combobox').first().filter({ hasText: '7 Tage' }).waitFor({ timeout: 10_000 });
});

await step('Geraeteliste', async () => {
  await page.goto(`${base}/devices`);
  await page.locator('table tbody tr').first().waitFor({ timeout: 15_000 });
  await capture(page, 'geraete');
});

await step('Geraeteliste: Mehrfachfilter, Zahlenfilter, nach dem Zurueck noch da', async () => {
  await page.goto(`${base}/devices`);
  await page.locator('table tbody tr').first().waitFor({ timeout: 15_000 });

  // Zwei Update-Quellen zugleich; das Menue bleibt beim Ankreuzen offen.
  await page.getByRole('button', { name: 'Update-Quelle', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'WSUS' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'unbekannt' }).click();
  await page.keyboard.press('Escape');
  await page.waitForURL(/updateSource=wsus.*updateSource=unknown|updateSource=unknown.*updateSource=wsus/, { timeout: 10_000 });

  // Tage als Zahl.
  await page.getByLabel('Kein Neustart seit Tagen').fill('2');
  await page.waitForURL(/notRebootedDays=2/, { timeout: 10_000 });
  await page.locator('table tbody tr').first().waitFor({ timeout: 10_000 });
  await capture(page, 'geraete-filter');

  // Ein Geraet oeffnen und zurueck: Die Filter stehen noch.
  await page.locator('table tbody tr').first().click();
  await page.waitForURL(/\/devices\/[0-9a-f-]{36}/, { timeout: 10_000 });
  await page.goBack();
  await page.waitForURL(/notRebootedDays=2/, { timeout: 10_000 });
  if ((await page.getByLabel('Kein Neustart seit Tagen').inputValue()) !== '2') {
    throw new Error('der Zahlenfilter ist nach dem Zurueck weg');
  }
  if (!(await page.getByRole('button', { name: 'Update-Quelle', exact: true }).innerText()).includes('2')) {
    throw new Error('die zwei Update-Quellen sind nach dem Zurueck weg');
  }
  await page.getByRole('button', { name: 'Zurücksetzen' }).click();
});

await step('Mehrfachauswahl in der Geraeteliste', async () => {
  await page.getByRole('checkbox', { name: 'Alle Geräte dieser Seite auswählen' }).click();
  await page.getByText(/\d+ ausgewählt/).waitFor({ timeout: 5_000 });
  await capture(page, 'geraete-auswahl');

  // Nur ansehen: Angelegt wird im Geraetedetail.
  await page.getByRole('button', { name: /Offene Updates installieren/ }).click();
  await page.getByRole('dialog').waitFor({ timeout: 5_000 });
  await capture(page, 'geraete-installieren');
  await page.getByRole('dialog').getByRole('button', { name: 'Abbrechen' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 5_000 });

  await page.getByRole('button', { name: 'Auswahl aufheben' }).click();
  await page.getByText(/\d+ ausgewählt/).waitFor({ state: 'detached', timeout: 5_000 });
});

await step('Geraetedetail', async () => {
  // Das Geraet mit den meisten offenen Updates zeigt am meisten.
  const list = await (await page.request.get(`${base}/api/devices?sortBy=openUpdates&sortDir=desc&limit=1`)).json();
  if (list.items.length === 0) throw new Error('keine Geraete - lief smoke.mjs vorher?');
  await page.goto(`${base}/devices/${list.items[0].id}`);
  await page.getByText(list.items[0].hostname).first().waitFor({ timeout: 15_000 });
  await capture(page, 'geraet');

  // Ein offenes Update mit gescheitertem Versuch (aus smoke.mjs) klappt auf.
  const attempts = page.getByRole('button', { name: /Versuch/ }).first();
  if ((await attempts.count()) > 0) {
    await attempts.click();
    await page.getByText('gescheitert', { exact: true }).first().waitFor({ timeout: 5_000 });
    await capture(page, 'geraet-versuche');
  }
});

await step('Installationsauftrag im Geraetedetail', async () => {
  // Das INST-Geraet aus smoke.mjs meldet einen Agent ab 0.7.0; das obige steht
  // nach dem Selbst-Update auf der Version im Image und wuerde uebergangen.
  const list = await (await page.request.get(`${base}/api/devices?search=INST-&sortBy=openUpdates&sortDir=desc&limit=1`)).json();
  if (list.items.length === 0) throw new Error('kein INST-Geraet - lief smoke.mjs vorher?');
  await page.goto(`${base}/devices/${list.items[0].id}`);
  await page.getByText(list.items[0].hostname).first().waitFor({ timeout: 15_000 });

  // Ein Update auswaehlen und einen Auftrag anlegen - es sei denn, ein frueherer
  // Lauf hat schon einen offenen hinterlassen; dann ist der Knopf gesperrt.
  const install = page.getByRole('button', { name: /Installieren …/ });
  if (await install.isEnabled()) {
    await page.locator('table tbody').getByRole('checkbox').first().click();
    await install.click();
    await page.getByRole('dialog').waitFor({ timeout: 5_000 });
    await capture(page, 'geraet-installieren');

    // Umschalten auf die Typen; angelegt wird mit allen.
    await page.getByRole('radio', { name: 'Nach Update-Typ' }).check();
    await page.getByText('Alle Typen').waitFor({ timeout: 5_000 });
    await page.getByText(/\d+ offen/).first().waitFor({ timeout: 5_000 });
    // Vorgewaehlt ist nur, wofuer etwas offen ist: Sicherheitsupdates ja, Treiber nicht.
    const typeChecked = async (label) =>
      page.getByRole('dialog').locator('label', { hasText: label }).getByRole('checkbox').getAttribute('aria-checked');
    if ((await typeChecked('Sicherheitsupdates')) !== 'true') throw new Error('Sicherheitsupdates nicht vorgewaehlt');
    if ((await typeChecked('Treiber')) !== 'false') throw new Error('Treiber ohne offenes Update vorgewaehlt');
    // Der Neustart danach ist vorgewaehlt.
    const restartAfter = page.getByRole('checkbox', { name: /Neustart danach anfordern/ });
    if ((await restartAfter.getAttribute('aria-checked')) !== 'true') {
      throw new Error('"Neustart danach anfordern" ist nicht vorgewaehlt');
    }
    // Die Regeln je Lauf sind vorbereitet: sichtbar, mit den Standardwerten, noch gesperrt.
    await page.getByRole('heading', { name: 'Regeln für diesen Neustart' }).waitFor({ timeout: 5_000 });
    const defaults = (await (await page.request.get(`${base}/api/settings`)).json()).restart;
    const maxField = page.locator('#install-restart-max');
    if (!(await maxField.isDisabled())) throw new Error('die Regeln im Installationsdialog sind schon aenderbar');
    if ((await maxField.inputValue()) !== String(defaults.maxDeferrals)) {
      throw new Error(`Verschiebungen zeigen ${await maxField.inputValue()} statt ${defaults.maxDeferrals}`);
    }
    // BitLocker aussetzen: aus den Einstellungen vorbelegt und je Lauf änderbar.
    const bitLocker = page.getByRole('checkbox', { name: /BitLocker für diesen Neustart aussetzen/ });
    if (await bitLocker.isDisabled()) throw new Error('BitLocker aussetzen ist im Installationsdialog gesperrt');
    if ((await bitLocker.getAttribute('aria-checked')) !== String(defaults.suspendBitLocker)) {
      throw new Error('BitLocker aussetzen entspricht nicht der Einstellung');
    }
    await capture(page, 'geraet-installieren-typen');
    await page.getByRole('button', { name: 'Aufträge anlegen' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 10_000 });
  }
  await page.getByText(/Installationsauftrag|Installation läuft/).first().waitFor({ timeout: 10_000 });
  await assertNoTableScroll(page, 'Geraet, offene Updates');
  await capture(page, 'geraet-auftrag');

  await page.getByRole('tab', { name: /Installationen/ }).click();
  await page.locator('table tbody tr').first().waitFor({ timeout: 5_000 });
  await assertNoTableScroll(page, 'Geraet, Installationen');
  await capture(page, 'geraet-installationen');
});

await step('Eingespieltes Update wartet auf den Neustart', async () => {
  const list = await (await page.request.get(`${base}/api/devices?search=REBOOT-&limit=1`)).json();
  if (list.items.length === 0) throw new Error('kein REBOOT-Geraet - lief smoke.mjs vorher?');
  await page.goto(`${base}/devices/${list.items[0].id}`);
  await page.getByText('wartet auf Neustart').first().waitFor({ timeout: 15_000 });

  const row = page.locator('table tbody tr', { hasText: 'wartet auf Neustart' }).first();
  if (!(await row.getByRole('checkbox').isDisabled())) {
    throw new Error('das wartende Update laesst sich auswaehlen');
  }
  await capture(page, 'geraet-wartet-auf-neustart');
});

await step('Eingespielt, aber vom Neustart nicht abgeschlossen: Hinweis und Versuche', async () => {
  const list = await (await page.request.get(`${base}/api/devices?search=LOOP-&limit=1`)).json();
  if (list.items.length === 0) throw new Error('kein LOOP-Geraet - lief smoke.mjs vorher?');
  await page.goto(`${base}/devices/${list.items[0].id}`);
  await page.getByText('Neustart schliesst nicht ab').first().waitFor({ timeout: 15_000 });

  await page.getByRole('button', { name: /Versuch/ }).first().click();
  await page.getByText('eingespielt', { exact: true }).first().waitFor({ timeout: 5_000 });
  if ((await page.getByText('installiert', { exact: true }).count()) > 0) {
    throw new Error('ein eingespielter Versuch steht als installiert da');
  }
  await capture(page, 'geraet-neustart-schliesst-nicht-ab');
});

await step('Hardware am Geraet', async () => {
  const list = await (await page.request.get(`${base}/api/devices?search=HW-&limit=1`)).json();
  if (list.items.length === 0) throw new Error('kein HW-Geraet - lief smoke.mjs vorher?');
  await page.goto(`${base}/devices/${list.items[0].id}`);
  await page.getByText('Lenovo ThinkPad T14 Gen 4').first().waitFor({ timeout: 15_000 });

  await page.getByRole('tab', { name: 'Hardware' }).click();
  for (const text of ['Version 2.0', 'verschlüsselt', 'NVMe', 'DIMM A', 'DIMM B', 'Intel(R) Wi-Fi 6E AX211 160MHz', 'DELL U2722D']) {
    await page.getByText(text).first().waitFor({ timeout: 5_000 });
  }
  // Die Partitionen stehen bewusst nicht auf der Seite, nur BitLocker unter „Sicherheit“.
  if ((await page.getByRole('columnheader', { name: 'Partition' }).count()) > 0) {
    throw new Error('die Partitionen werden angezeigt');
  }
  await capture(page, 'geraet-hardware');
});

await step('Anmeldungen am Geraet: je Konto, aufgeklappt der Verlauf', async () => {
  const list = await (await page.request.get(`${base}/api/devices?search=LOGON-&limit=1`)).json();
  if (list.items.length === 0) throw new Error('kein LOGON-Geraet - lief smoke.mjs vorher?');
  await page.goto(`${base}/devices/${list.items[0].id}`);

  await page.getByRole('tab', { name: /^Anmeldungen \(2\)/ }).click();

  // Wie query user: wer gerade angemeldet ist, oben.
  await page.getByRole('heading', { name: 'Aktuell angemeldet' }).waitFor({ timeout: 15_000 });
  await page.getByText('gesperrt', { exact: true }).first().waitFor({ timeout: 5_000 });

  const row = page.locator('table tbody tr', { hasText: 'TEST\\lena' }).filter({ hasText: 'angemeldet' }).first();
  await row.waitFor({ timeout: 15_000 });
  await row.click();
  await page.getByText('Konsole, offline').first().waitFor({ timeout: 5_000 });
  if ((await page.locator('table tbody tr', { hasText: 'Remotedesktop' }).count()) === 0) {
    throw new Error('die Anmeldung per Remotedesktop fehlt');
  }
  await capture(page, 'geraet-anmeldungen');
});

await step('Neustart ausstehend mit Quelle in den Check-ins', async () => {
  const list = await (await page.request.get(`${base}/api/devices?search=SRC-&limit=1`)).json();
  if (list.items.length === 0) throw new Error('kein SRC-Geraet - lief smoke.mjs vorher?');
  await page.goto(`${base}/devices/${list.items[0].id}`);
  await page.getByRole('tab', { name: /^Check-ins/ }).click();
  await page.getByText('Windows Update und Windows-Komponenten').first().waitFor({ timeout: 15_000 });
  await capture(page, 'geraet-checkins-neustart-quelle');
});

await step('Agent-Zustand zeigt nur Stoerungen aus dem juengsten Durchlauf', async () => {
  const list = await (await page.request.get(`${base}/api/devices?search=AGENTLOG-&limit=1`)).json();
  if (list.items.length === 0) throw new Error('kein AGENTLOG-Geraet - lief smoke.mjs vorher?');
  await page.goto(`${base}/devices/${list.items[0].id}`);

  // Als Ueberschrift auffindbar heisst auch: Die Kartenteile sind eingebunden.
  const card = page.locator('[data-slot=card]', { has: page.getByRole('heading', { name: 'Agent-Zustand' }) });
  await card.waitFor({ timeout: 15_000 });
  const text = await card.innerText();
  if (!text.includes('Neue Warnung aus dem Smoke-Test')) throw new Error('die neue Warnung fehlt');
  for (const stale of ['Alte Warnung', 'Uebermittlung fehlgeschlagen']) {
    if (text.includes(stale)) throw new Error(`"${stale}" steht im Agent-Zustand`);
  }
  await capture(page, 'geraet-agent-zustand');
});

await step('Updates: offene, alle nach Typ, Detailseite und zurueck', async () => {
  await page.goto(`${base}/updates`);
  await page.locator('table tbody tr').first().waitFor({ timeout: 15_000 });
  // Auch die offenen haben die Typen daneben, gezaehlt wird nur Offenes.
  await page.getByRole('button', { name: /^Sicherheitsupdates/ }).click();
  await page.waitForURL(/\/updates\?.*classification=security/);
  await page.locator('table tbody tr').first().waitFor({ timeout: 15_000 });
  await assertNoTableScroll(page, 'Offene Updates');
  await capture(page, 'updates');

  await page.getByRole('tab', { name: 'Alle Updates' }).click();
  await page.waitForURL(/\/updates\/all/);
  await page.getByRole('button', { name: /^Definitionsupdates/ }).click();
  await page.waitForURL(/classification=definition/);
  await page.locator('table tbody tr', { hasText: 'Definitionsupdate' }).first().waitFor({ timeout: 15_000 });
  await assertNoTableScroll(page, 'Alle Updates');
  await capture(page, 'updates-alle');

  await page.locator('table tbody tr').first().click();
  await page.waitForURL(/\/updates\/[0-9a-f-]{36}$/);
  await page.getByRole('heading', { level: 2, name: 'Geräte' }).waitFor({ timeout: 15_000 });
  await capture(page, 'update-detail');

  // Zurueck in dieselbe Auswahl, nicht in die ungefilterte Liste.
  await page.getByRole('button', { name: 'Windows Updates', exact: true }).click();
  await page.waitForURL(/\/updates\/all\?.*classification=definition/);
});

await step('Installationen mit ihren Geraeten', async () => {
  await page.goto(`${base}/updates/installations`);
  const first = page.locator('table tbody tr').first();
  await first.waitFor({ timeout: 15_000 });
  await first.click();
  await page.locator('table table a[href^="/devices/"]').first().waitFor({ timeout: 10_000 });
  // Die juengste Installation aus smoke.mjs hat den Neustart mitbestellt.
  await page.getByText('Neustart danach, falls nötig').first().waitFor({ timeout: 5_000 });
  await page.getByRole('columnheader', { name: 'Zuletzt angemeldet' }).first().waitFor({ timeout: 5_000 });
  await assertNoTableScroll(page, 'Installationen');
  await capture(page, 'installationen');
});

await step('Geraeteliste: Filter nach Anzahl offener Updates aus der Adresse', async () => {
  await page.goto(`${base}/devices?openUpdatesMin=1&openUpdatesMax=50`);
  await page.locator('table tbody tr').first().waitFor({ timeout: 15_000 });
  const min = await page.getByLabel('Offene Updates mindestens').inputValue();
  const max = await page.getByLabel('Offene Updates höchstens').inputValue();
  if (min !== '1' || max !== '50') throw new Error(`Filter aus der Adresse: ${min} bis ${max}`);
  await capture(page, 'geraete-filter-offene-updates');
});

await step('Neustarts: Anforderung mit Geraeten, Geraet mit Verlauf und Dialog', async () => {
  await page.goto(`${base}/restarts`);
  const first = page.locator('table tbody tr').first();
  await first.waitFor({ timeout: 15_000 });
  await first.click();
  const deviceLink = page.locator('table table a[href^="/devices/"]').first();
  await deviceLink.waitFor({ timeout: 10_000 });
  // Automatische Neustarts nach einer Installation stehen dabei, mit Verweis.
  await page.getByRole('link', { name: 'Automatisch nach der Installation' }).first().waitFor({ timeout: 5_000 });
  await assertNoTableScroll(page, 'Neustarts');
  await capture(page, 'neustarts');

  // Das Geraet: Verlauf im eigenen Tab, und anfordern laesst sich ein neuer.
  await deviceLink.click();
  await page.getByRole('tab', { name: /^Neustarts/ }).click();
  await page.locator('table tbody tr', { hasText: /neu gestartet|abgebrochen/ }).first().waitFor({ timeout: 10_000 });
  await assertNoTableScroll(page, 'Geraet, Neustarts');
  await capture(page, 'geraet-neustarts');

  await page.getByRole('button', { name: 'Neustart anfordern' }).click();
  await page.getByRole('dialog').getByText('Der Benutzer kann').waitFor({ timeout: 10_000 });
  await capture(page, 'geraet-neustart-anfordern');
  await page.getByRole('dialog').getByRole('button', { name: 'Abbrechen' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 5_000 });
});

await step('Agents: Ausrollen mit Geraeten, Versionen, Stoerungen', async () => {
  await page.goto(`${base}/agents`);
  const first = page.locator('table tbody tr').first();
  await first.waitFor({ timeout: 15_000 });
  await first.click();
  await page.locator('table table a[href^="/devices/"]').first().waitFor({ timeout: 10_000 });
  await capture(page, 'agents-updates');

  await page.getByRole('tab', { name: 'Versionen' }).click();
  await page.waitForURL(/\/agents\/versions/);
  await page.getByText('Hinterlegte Versionen').waitFor({ timeout: 10_000 });
  await capture(page, 'agents-versionen');

  await page.getByRole('tab', { name: 'Störungen' }).click();
  await page.waitForURL(/\/agents\/problems/);
  await page.getByText('Testeintrag aus dem Smoke-Test').first().waitFor({ timeout: 10_000 });
  // Offline-Faelle aus smoke.mjs stehen getrennt, grau und zuletzt.
  await page.getByText('Kein Handlungsbedarf.').waitFor({ timeout: 10_000 });
  await capture(page, 'agents-stoerungen');

  // Ein altes Lesezeichen auf die Versionen in den Einstellungen findet hierher.
  await page.goto(`${base}/settings/releases`);
  await page.waitForURL(/\/agents\/versions/);
});

await step('Auswertungen: vorbereitete mit Diagramm, neue im Baukasten', async () => {
  await page.goto(`${base}/reports?report=system:patch-age`);
  await page.getByRole('heading', { level: 2, name: 'Patch-Alter' }).waitFor({ timeout: 15_000 });
  await page.locator('canvas').first().waitFor({ timeout: 10_000 });
  await page.getByRole('columnheader', { name: /Anzahl Geräte/ }).waitFor({ timeout: 10_000 });
  await capture(page, 'auswertungen-patch-alter');

  // Den Aufbau aufklappen: Spalten, Kennzahlen, Filter stehen da.
  await page.getByRole('button', { name: /Aufbau:/ }).click();
  await page.getByRole('heading', { name: 'Kennzahlen' }).waitFor({ timeout: 5_000 });
  await capture(page, 'auswertungen-aufbau');

  // Gegliedert: Hersteller zum Aufklappen, darunter die Modelle (Testgerät: Lenovo ThinkPad).
  await page.goto(`${base}/reports?report=system:hardware-models`);
  await page.getByRole('button', { name: 'Alle aufklappen' }).waitFor({ timeout: 15_000 });
  const lenovo = page.locator('table tbody tr', { hasText: 'Lenovo' }).first();
  await lenovo.waitFor({ timeout: 10_000 });
  if (await page.getByText('ThinkPad T14 Gen 4').isVisible()) throw new Error('Gliederung nicht zugeklappt');
  await lenovo.getByRole('button', { name: 'Aufklappen' }).click();
  await page.getByText('ThinkPad T14 Gen 4').first().waitFor({ timeout: 5_000 });
  await page.getByRole('cell', { name: 'Gesamt' }).waitFor({ timeout: 5_000 });
  await assertNoTableScroll(page, 'Auswertung gegliedert');
  await capture(page, 'auswertungen-gegliedert');

  // Die Felder stehen im Auswahlfeld unter Überschriften.
  await page.getByRole('button', { name: /Aufbau:/ }).click();
  await page.getByRole('combobox', { name: 'Spalte hinzufügen' }).click();
  await page.getByRole('group').filter({ hasText: 'Hardware' }).getByRole('option', { name: 'Modellnummer (BIOS)' }).waitFor({ timeout: 5_000 });
  await capture(page, 'auswertungen-feldgruppen');
  await page.keyboard.press('Escape');

  // Eine neue fängt beim Aufbau an, mit einer Liste der Geräte.
  await page.getByRole('button', { name: 'Neue Auswertung' }).click();
  await page.waitForURL(/report=new/);
  await page.getByRole('heading', { name: 'Spalten' }).waitFor({ timeout: 5_000 });
  await page.locator('table tbody tr').first().waitFor({ timeout: 10_000 });
  await capture(page, 'auswertungen-neu');
});

for (const section of SETTINGS) {
  await step(`Einstellungen: ${section}`, async () => {
    await page.goto(`${base}/settings/${section}`);
    await capture(page, `einstellungen-${section}`);
  });
}

await step('Einstellungen: Schwellwerte und Aufbewahrung stehen unter Betrieb', async () => {
  // Alte Lesezeichen auf die frueheren Abschnitte landen dort.
  for (const old of ['thresholds', 'retention']) {
    await page.goto(`${base}/settings/${old}`);
    for (const title of ['Melde-Intervall und Update-Suche', 'Installationsaufträge', 'Neustarts', 'Schwellwerte', 'Aufbewahrung']) {
      await page.getByRole('heading', { name: title, exact: true }).waitFor({ timeout: 10_000 });
    }
  }

  // Der Abstand der Update-Suche steht neben dem Melde-Intervall, mit der Vorgabe.
  const search = page.getByLabel('Update-Suche alle (Minuten)');
  if ((await search.inputValue()) !== '60') throw new Error('die Update-Suche steht nicht auf der Vorgabe 60');
  await page.getByText('24 Suchen pro Gerät und Tag').waitFor({ timeout: 5_000 });
});

await step('Dunkles Farbschema', async () => {
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-CH', colorScheme: 'dark' });
  const darkPage = await dark.newPage();
  watch(darkPage, 'dunkel');
  await signIn(darkPage);
  await capture(darkPage, 'dashboard-dunkel');
  await darkPage.goto(`${base}/devices`);
  await capture(darkPage, 'geraete-dunkel');
  await dark.close();
});

await step('Schmale Ansicht', async () => {
  const narrow = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'de-CH', isMobile: true, hasTouch: true });
  const narrowPage = await narrow.newPage();
  watch(narrowPage, 'schmal');
  await signIn(narrowPage);
  await capture(narrowPage, 'dashboard-schmal');
  await narrowPage.goto(`${base}/devices`);
  await capture(narrowPage, 'geraete-schmal');
  await narrow.close();
});

await browser.close();

await step('Keine Fehler im Browser', async () => {
  if (problems.size > 0) throw new Error([...problems].join('\n'));
});
if (problems.size > 0) for (const problem of problems) console.log(`    ${problem}`);

const failed = results.filter((r) => !r.ok);
console.log(`\nOberflaeche: ${results.length - failed.length} von ${results.length} Pruefungen bestanden, ${shot} Bildschirmfotos in ${out}.`);
if (failed.length > 0) {
  console.log(`Gescheitert: ${failed.map((f) => f.name).join('; ')}`);
  process.exitCode = 1;
}
