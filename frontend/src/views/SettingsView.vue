<script setup lang="ts">
import {
  Check,
  Folder,
  FolderTree,
  Link2,
  ListFilter,
  Loader2,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
  X,
} from '@lucide/vue';
import { computed, onMounted, reactive, ref, watch, type Ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { toast } from 'vue-sonner';
import { get, post, put } from '@/api/client';
import type {
  AdGroup,
  AdProbeResult,
  AdSettingsView,
  AgentSettingsView,
  AuthSettings,
  InstallSettings,
  RestartSettings,
  OrganizationalUnit,
  RetentionResult,
  RetentionSettings,
  SettingsView,
  ThresholdSettings,
} from '@/api/types';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import AdSyncLog from '@/components/AdSyncLog.vue';
import GroupPicker from '@/components/GroupPicker.vue';
import OuPicker from '@/components/OuPicker.vue';
import { domainOfDn, formatDnPath } from '@/dn';
import { durationLabel } from '@/format';
import { PROMPT_PLACEHOLDERS, renderPromptText } from '@/restart-prompt';
import {
  adjustPortForScheme,
  buildLdapUrl,
  LDAPS_PORT,
  parseLdapUrl,
  type LdapUrlParts,
} from '@/ldap-url';

/**
 * Die Abschnitte liegen hinter einer eigenen Navigation statt untereinander.
 * Untereinander war die Seite so lang, dass beim Wählen der AD-Bereiche die
 * Verbindungsprüfung längst aus dem Bild gescrollt war.
 */
const sections = [
  { id: 'ad', label: 'Active Directory' },
  { id: 'agent', label: 'Agent-Registrierung' },
  { id: 'auth', label: 'Anmeldung' },
  { id: 'operation', label: 'Betrieb' },
] as const;

type SectionId = (typeof sections)[number]['id'];

/**
 * Der Abschnitt steht im Pfad, nicht in einer Variablen.
 *
 * Damit lässt sich auf einen Abschnitt verlinken, der Zurück-Knopf tut das
 * Erwartete, und ein Neuladen bleibt dort, wo man war. Ein unbekannter Wert
 * fällt still auf den ersten Abschnitt zurück — eine Fehlerseite für einen
 * vertippten Anker wäre unverhältnismässig.
 */
const route = useRoute();
const router = useRouter();

/** Früher eigene Abschnitte, heute Teil von „Betrieb"; ein Lesezeichen soll dort landen. */
const MOVED: Record<string, SectionId> = { thresholds: 'operation', retention: 'operation' };

const active = computed<SectionId>(() => {
  const value = String(route.params.section ?? '');
  if (MOVED[value]) return MOVED[value];
  return sections.some((section) => section.id === value) ? (value as SectionId) : 'ad';
});

function show(id: SectionId): void {
  void router.push({ name: 'settings', params: { section: id } });
}

const loading = ref(true);
const error = ref<string | null>(null);

// --- Zustand ---------------------------------------------------------------

const ad = reactive<AdSettingsView>({
  url: '',
  baseDn: '',
  searchBases: [],
  effectiveSearchBases: [],
  caCertificate: '',
  bindDn: '',
  bindPasswordSet: false,
  filterMode: 'guided',
  excludeDisabled: true,
  excludeServers: false,
  filter: '',
  effectiveFilter: '',
  pageSize: 500,
  intervalMinutes: 360,
  startupDelaySeconds: 60,
  tlsRejectUnauthorized: true,
  timeoutSeconds: 60,
  configured: false,
});

/**
 * Getrennt vom übrigen Zustand: Das Backend liefert das Passwort nie aus.
 * Leer bedeutet beim Speichern „unverändert" — sonst müsste man es bei jeder
 * Änderung an einem anderen Feld erneut eintippen.
 */
const bindPassword = ref('');

const url = reactive<LdapUrlParts>({ host: '', port: LDAPS_PORT, secure: true });

const agent = reactive<AgentSettingsView>({ enrollmentToken: '', checkIntervalMinutes: 5, searchIntervalMinutes: 60 });
const authSettings = reactive<AuthSettings>({
  localEnabled: true,
  ldapEnabled: false,
  userDnTemplate: '{username}',
  allowedGroups: [],
});

/**
 * Den letzten offenen Weg darf man nicht abschalten. Das Backend weist es
 * ohnehin ab — aber ein Feld, das man anklicken kann und das dann eine
 * Fehlermeldung erzeugt, ist schlechter als eines, das gesperrt ist.
 */
const onlyRemainingWay = computed(
  () =>
    (authSettings.localEnabled && !authSettings.ldapEnabled) ||
    (!authSettings.localEnabled && authSettings.ldapEnabled),
);

const groupSearch = ref('');
const groups = ref<AdGroup[]>([]);
const loadingGroups = ref(false);

/**
 * Die gewählten Gruppen bleiben sichtbar, auch wenn die Suche sie gerade nicht
 * enthält — sonst verschwände die eigene Auswahl beim Tippen aus dem Blick.
 * Die Gliederung übernimmt der GroupPicker anhand der DNs.
 */
const groupRows = computed<AdGroup[]>(() => {
  const known = new Map(groups.value.map((group) => [group.dn, group]));

  for (const dn of authSettings.allowedGroups) {
    if (!known.has(dn)) {
      known.set(dn, { dn, name: dn.split(',')[0].replace(/^CN=/i, ''), accountName: null });
    }
  }

  return [...known.values()];
});

async function loadGroups(): Promise<void> {
  loadingGroups.value = true;
  error.value = null;

  try {
    groups.value = await post<AdGroup[]>('/api/ad/groups', {
      ...currentAdPayload(),
      search: groupSearch.value,
    });
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Die Gruppen konnten nicht gelesen werden.';
  } finally {
    loadingGroups.value = false;
  }
}

const thresholds = reactive<ThresholdSettings>({
  staleAgentDays: 14,
  criticalOpenDays: 30,
  pendingRebootDays: 7,
});
const retention = reactive<RetentionSettings>({ eventDays: 90, checkinDays: 90 });
const install = reactive<InstallSettings>({ expiryDays: 14 });
const restart = reactive<RestartSettings>({
  deferralMinutes: [60, 240],
  nextMorningHour: 8,
  maxDeferrals: 3,
  deadlineHours: 24,
  countdownMinutes: 10,
  promptText: 'Grund: {grund}',
  expiryDays: 7,
});

/** Der Text, wie ihn der Benutzer sähe — mit Beispielwerten. */
const promptPreview = computed(() =>
  renderPromptText(
    restart.promptText,
    Object.fromEntries(PROMPT_PLACEHOLDERS.map((placeholder) => [placeholder.name, placeholder.example])),
  ),
);

const probe = ref<AdProbeResult | null>(null);
const probing = ref(false);
const loadingOus = ref(false);
const ouUnits = ref<OrganizationalUnit[]>([]);
const selectedBases = ref<string[]>([]);

const savingAd = ref(false);
const savingAgent = ref(false);
const savingAuth = ref(false);
const savingThresholds = ref(false);
const savingRetention = ref(false);
const savingInstall = ref(false);
const savingRestart = ref(false);
const rotating = ref(false);
const cleaning = ref(false);

const filterText = ref('');
const backendUrl = window.location.origin;

// --- Laden und Speichern ---------------------------------------------------

async function load(): Promise<void> {
  error.value = null;

  try {
    const settings = await get<SettingsView>('/api/settings');
    Object.assign(agent, settings.agent);
    Object.assign(ad, settings.ad);
    Object.assign(url, parseLdapUrl(settings.ad.url));
    selectedBases.value = [...settings.ad.searchBases];
    filterText.value = settings.ad.effectiveFilter;
    Object.assign(authSettings, settings.auth);
    dnMode.value = detectDnMode(settings.auth.userDnTemplate);
    Object.assign(thresholds, settings.thresholds);
    Object.assign(retention, settings.retention);
    Object.assign(install, settings.install);
    Object.assign(restart, settings.restart);
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Die Einstellungen konnten nicht geladen werden.';
  } finally {
    loading.value = false;
  }
}

/** Das Protokoll unter den AD-Einstellungen, zum Nachladen nach dem Speichern. */
const syncLog = ref<{ reload: () => Promise<void> } | null>(null);

async function save(
  section: 'ad' | 'agent' | 'auth' | 'thresholds' | 'retention' | 'install' | 'restart',
  busy: Ref<boolean>,
  payload: unknown,
): Promise<void> {
  busy.value = true;
  error.value = null;

  try {
    const result = await put<unknown>(`/api/settings/${section}`, payload);

    if (section === 'ad') {
      Object.assign(ad, result as AdSettingsView);
      bindPassword.value = '';

      // Der serverseitig ausgeloeste Lauf steht dann schon als „läuft" im
      // Protokoll darunter.
      void syncLog.value?.reload();

      toast.success('Gespeichert.', {
        description:
          'Ein geänderter Suchbereich löst sofort einen Abgleich aus. Geräte, die nicht mehr ' +
          'darin liegen, werden dabei archiviert.',
      });
      return;
    }

    if (section === 'agent') {
      Object.assign(agent, result as AgentSettingsView);

      toast.success('Gespeichert.', {
        description:
          'Die Geräte übernehmen den neuen Abstand mit ihrer nächsten Meldung — bis dahin gilt der ' +
          'bisherige.',
      });
      return;
    }

    toast.success('Gespeichert.');
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Speichern fehlgeschlagen.';
  } finally {
    busy.value = false;
  }
}

/** Die noch nicht gespeicherten Werte, wie sie Prüfung und Speichern brauchen. */
function currentAdPayload(): Record<string, unknown> {
  return {
    url: buildLdapUrl(url),
    baseDn: ad.baseDn,
    searchBases: selectedBases.value,
    caCertificate: ad.caCertificate,
    bindDn: ad.bindDn,
    ...(bindPassword.value ? { bindPassword: bindPassword.value } : {}),
    filterMode: ad.filterMode,
    excludeDisabled: ad.excludeDisabled,
    excludeServers: ad.excludeServers,
    filter: ad.filterMode === 'custom' ? filterText.value : ad.filter,
    pageSize: ad.pageSize,
    intervalMinutes: ad.intervalMinutes,
    startupDelaySeconds: ad.startupDelaySeconds,
    tlsRejectUnauthorized: ad.tlsRejectUnauthorized,
    timeoutSeconds: ad.timeoutSeconds,
  };
}

const saveAd = () => void save('ad', savingAd, currentAdPayload());
/**
 * „= 4 Stunden" neben dem Feld. Minuten sind der genauere Wert, aber bei 720
 * rechnet niemand gern im Kopf nach, was das in Tagen ist.
 */
const intervalHint = computed(() => minutesHint(agent.checkIntervalMinutes));
const searchHint = computed(() => minutesHint(agent.searchIntervalMinutes));

function minutesHint(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes < 60) {
    return '';
  }

  const hours = minutes / 60;
  if (hours < 24) {
    return `= ${formatNumber(hours)} h`;
  }

  return `= ${formatNumber(hours / 24)} Tage`;
}

/** Suchen pro Gerät und Tag — damit sich die Last auf WSUS abschätzen lässt. */
const searchesPerDay = computed(() => {
  const minutes = agent.searchIntervalMinutes;
  return Number.isFinite(minutes) && minutes > 0 ? Math.round(1440 / minutes) : null;
});

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace('.', ',');
}

// Nur das Intervall: Das Token hat einen eigenen Weg, der auch eines erzeugen kann.
const saveAgent = () =>
  void save('agent', savingAgent, {
    checkIntervalMinutes: agent.checkIntervalMinutes,
    searchIntervalMinutes: agent.searchIntervalMinutes,
  });
const saveAuth = () => void save('auth', savingAuth, { ...authSettings });
const saveThresholds = () => void save('thresholds', savingThresholds, { ...thresholds });
const saveRetention = () => void save('retention', savingRetention, { ...retention });
const saveInstall = () => void save('install', savingInstall, { ...install });
const saveRestart = () => void save('restart', savingRestart, { ...restart });

/** Die Wahlen zum Verschieben, die angeboten werden — plus bereits gespeicherte, falls andere. */
const deferralChoices = computed(() =>
  [...new Set([15, 30, 60, 120, 240, 480, ...restart.deferralMinutes])].sort((a, b) => a - b),
);

function toggleDeferral(minutes: number, checked: boolean): void {
  const next = new Set(restart.deferralMinutes);
  if (checked) next.add(minutes);
  else next.delete(minutes);
  restart.deferralMinutes = [...next].sort((a, b) => a - b);
}

/** „Bis morgen" an oder aus; beim Einschalten gilt 8 Uhr. */
function toggleNextMorning(enabled: boolean): void {
  restart.nextMorningHour = enabled ? 8 : null;
}

// --- Active Directory ------------------------------------------------------

/**
 * Das Protokoll als Auswahl statt als Schalter: „LDAPS" ist der Name, unter
 * dem es in jeder Anleitung und jeder Firewall-Regel steht — „verschlüsselt:
 * ja" muss man erst übersetzen.
 *
 * Der Standardport zieht beim Wechsel mit, aber nur, wenn er noch der
 * Standard war. Ein von Hand gesetzter Port bleibt stehen.
 */
const protocol = computed<'ldap' | 'ldaps'>({
  get: () => (url.secure ? 'ldaps' : 'ldap'),
  set: (value) => {
    const secure = value === 'ldaps';
    url.port = adjustPortForScheme({ ...url }, secure);
    url.secure = secure;
  },
});

/**
 * Setzt den LDAP-Ausdruck aus den Vorgaben zusammen — dieselbe Regel wie im
 * Backend, damit die Vorschau nicht von dem abweicht, was später tatsächlich
 * abgefragt wird.
 */
function composeFilter(excludeDisabled: boolean, excludeServers: boolean): string {
  const clauses = ['(objectClass=computer)'];

  if (excludeDisabled) {
    clauses.push('(!(userAccountControl:1.2.840.113556.1.4.803:=2))');
  }
  if (excludeServers) {
    clauses.push('(!(operatingSystem=*Server*))');
  }

  return clauses.length === 1 ? clauses[0] : `(&${clauses.join('')})`;
}

watch(
  () => [ad.filterMode, ad.excludeDisabled, ad.excludeServers, ad.filter] as const,
  () => {
    filterText.value =
      ad.filterMode === 'custom'
        ? ad.filter
        : composeFilter(ad.excludeDisabled, ad.excludeServers);
  },
  { immediate: true },
);

/**
 * Der Filter wird im Dialog zusammengestellt, in der Karte steht nur das
 * Ergebnis. Auch hier über eine Kopie, damit „Abbrechen" wirklich verwirft.
 */
const filterDialogOpen = ref(false);

const draftFilter = reactive({
  mode: 'guided' as 'guided' | 'custom',
  excludeDisabled: true,
  excludeServers: false,
  custom: '',
});

const draftFilterPreview = computed(() =>
  draftFilter.mode === 'custom'
    ? draftFilter.custom.trim() || '(objectClass=computer)'
    : composeFilter(draftFilter.excludeDisabled, draftFilter.excludeServers),
);

function openFilterDialog(): void {
  draftFilter.mode = ad.filterMode;
  draftFilter.excludeDisabled = ad.excludeDisabled;
  draftFilter.excludeServers = ad.excludeServers;
  // Beim Wechsel auf einen eigenen Ausdruck ist der zusammengesetzte der
  // sinnvollste Ausgangspunkt — ein leeres Feld wäre nur eine Hürde.
  draftFilter.custom = ad.filterMode === 'custom' ? ad.filter : filterText.value;
  filterDialogOpen.value = true;
}

function confirmFilterDialog(): void {
  ad.filterMode = draftFilter.mode;
  ad.excludeDisabled = draftFilter.excludeDisabled;
  ad.excludeServers = draftFilter.excludeServers;
  ad.filter = draftFilter.mode === 'custom' ? draftFilter.custom.trim() : filterText.value;
  filterDialogOpen.value = false;
}

async function runProbe(): Promise<void> {
  probing.value = true;
  error.value = null;

  try {
    const result = await post<AdProbeResult>('/api/ad/probe', currentAdPayload());
    probe.value = result;

    // Die Eckdaten der Domäne wandern in die Beschreibung statt in eine eigene
    // Zeile: Sie bestätigen, dass man beim richtigen Verzeichnis gelandet ist.
    const details = result.dnsHostName
      ? `${result.dnsHostName} · Domäne ${result.domainDnsName}` +
        (result.domainNetbiosName ? ` (${result.domainNetbiosName})` : '')
      : undefined;

    if (result.ok) {
      toast.success(result.message, { description: details });
    } else {
      // Fehler bleiben länger stehen — die Meldungen nennen den nächsten
      // Schritt, und den liest man nicht in vier Sekunden.
      toast.error(result.message, { description: details, duration: 12000 });
    }

    if (result.defaultNamingContext) {
      ad.baseDn = result.defaultNamingContext;
      await loadOrganizationalUnits();
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Die Prüfung ist fehlgeschlagen.';
  } finally {
    probing.value = false;
  }
}

/**
 * Die Auswahl im Dialog läuft über eine Kopie.
 *
 * Ohne sie wäre „Abbrechen" wirkungslos — jedes Ankreuzen hätte den
 * eigentlichen Zustand schon verändert, und man käme nur über erneutes
 * Ankreuzen zurück.
 */
const ouDialogOpen = ref(false);
const draftBases = ref<string[]>([]);

function openOuDialog(): void {
  draftBases.value = [...selectedBases.value];
  ouDialogOpen.value = true;
}

function confirmOuDialog(): void {
  selectedBases.value = [...draftBases.value];
  ouDialogOpen.value = false;
}

function removeBase(dn: string): void {
  selectedBases.value = selectedBases.value.filter((entry) => entry !== dn);
}

async function loadOrganizationalUnits(): Promise<void> {
  loadingOus.value = true;

  try {
    ouUnits.value = await post<OrganizationalUnit[]>('/api/ad/organizational-units', {
      ...currentAdPayload(),
      base: probe.value?.defaultNamingContext,
    });
  } catch (e) {
    error.value =
      e instanceof Error ? e.message : 'Die Organisationseinheiten konnten nicht gelesen werden.';
  } finally {
    loadingOus.value = false;
  }
}

async function onCertificateFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) {
    return;
  }

  const text = await file.text();

  if (!text.includes('-----BEGIN CERTIFICATE-----')) {
    error.value =
      'Die Datei ist kein PEM-Zertifikat. Eine DER-kodierte .cer-Datei lässt sich mit ' +
      '"certutil -encode" umwandeln.';
    input.value = '';
    return;
  }

  ad.caCertificate = text.trim();
  error.value = null;
  input.value = '';
}

// --- Agent-Registrierung ---------------------------------------------------

const copied = ref(false);

async function copyToken(): Promise<void> {
  try {
    await navigator.clipboard.writeText(agent.enrollmentToken);
    copied.value = true;
  } catch {
    // Die Zwischenablage ist ohne HTTPS je nach Browser gesperrt. Kein Grund
    // für eine Fehlermeldung — das Feld lässt sich von Hand markieren.
    copied.value = false;
  }
}

async function rotateToken(): Promise<void> {
  rotating.value = true;
  error.value = null;

  try {
    Object.assign(agent, await put<AgentSettingsView>('/api/settings/agent/enrollment-token', {}));
    toast.success('Neues Enrollment-Token erzeugt.', {
      description: 'Bereits registrierte Geräte sind nicht betroffen.',
    });
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Das Token konnte nicht erneuert werden.';
  } finally {
    rotating.value = false;
  }
}

// --- Anmeldung -------------------------------------------------------------

type DnMode = 'upn' | 'netbios' | 'custom';

const dnMode = ref<DnMode>('upn');

/**
 * Der Domänenname für die Namensformen.
 *
 * Bevorzugt aus der Verbindungsprüfung, ersatzweise aus der Suchwurzel: Aus
 * `DC=firma,DC=local` wird `firma.local`. Vorher stand hier ein
 * Platzhaltertext, der ungeprüft in die Vorlage wanderte — wer die Prüfung
 * nicht laufen liess, speicherte am Ende `{username}@firma.local` und bekam
 * bei jeder Anmeldung ein „Benutzername oder Passwort ist falsch".
 */
const domainDns = computed(() => probe.value?.domainDnsName ?? domainOfDn(ad.baseDn) ?? '');

/** Der NetBIOS-Name ist üblicherweise der erste Bestandteil in Grossbuchstaben. */
const domainNetbios = computed(
  () => probe.value?.domainNetbiosName ?? domainDns.value.split('.')[0]?.toUpperCase() ?? '',
);

const dnModeOptions = computed(() => [
  {
    value: 'upn',
    label: `Benutzerprinzipalname (benutzer@${domainDns.value || 'firma.local'})`,
    disabled: domainDns.value === '',
  },
  {
    value: 'netbios',
    label: `Vorangestellte Domäne (${domainNetbios.value || 'FIRMA'}\\benutzer)`,
    disabled: domainNetbios.value === '',
  },
  { value: 'custom', label: 'Eigene Vorlage', disabled: false },
]);

function applyDnMode(mode: DnMode): void {
  dnMode.value = mode;

  if (mode === 'upn' && domainDns.value !== '') {
    authSettings.userDnTemplate = `{username}@${domainDns.value}`;
  } else if (mode === 'netbios' && domainNetbios.value !== '') {
    authSettings.userDnTemplate = `${domainNetbios.value}\\{username}`;
  }
}

function detectDnMode(template: string): DnMode {
  if (/^\{username\}@.+/.test(template)) return 'upn';
  if (/^[^\\]+\\\{username\}$/.test(template)) return 'netbios';
  return 'custom';
}

/**
 * Ein blosser Anmeldename genügt Active Directory nicht: Ein Bind braucht den
 * Benutzerprinzipalnamen oder die vorangestellte Domäne. Die Vorgabe
 * `{username}` ist damit für AD unbrauchbar — sie steht so nur da, weil sie für
 * einen beliebigen LDAP-Server die neutrale Wahl ist.
 */
const dnTemplateIncomplete = computed(
  () => authSettings.ldapEnabled && authSettings.userDnTemplate.trim() === '{username}',
);

// --- Aufbewahrung ----------------------------------------------------------

async function runRetention(): Promise<void> {
  cleaning.value = true;
  error.value = null;

  try {
    const result = await post<RetentionResult>('/api/maintenance/retention');
    toast.success(
      `${result.eventsDeleted} Ereignisse und ${result.checkinsDeleted} Check-ins entfernt`,
      { description: `älter als ${result.eventDays} bzw. ${result.checkinDays} Tage` },
    );
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Das Aufräumen ist fehlgeschlagen.';
  } finally {
    cleaning.value = false;
  }
}

onMounted(load);
</script>

<template>
  <Dialog v-model:open="ouDialogOpen">
    <DialogContent class="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Bereiche wählen</DialogTitle>
        <DialogDescription>
          Mehrere sind möglich; jeder angekreuzte Bereich wird samt allem darunter abgeglichen.
          Ohne Auswahl gilt die gesamte Domäne.
        </DialogDescription>
      </DialogHeader>

      <OuPicker v-model="draftBases" :units="ouUnits" :loading="loadingOus" />

      <DialogFooter class="sm:justify-between">
        <span class="text-muted-foreground self-center text-xs">
          {{ draftBases.length }} gewählt
        </span>
        <div class="flex gap-2">
          <Button variant="outline" @click="ouDialogOpen = false">Abbrechen</Button>
          <Button @click="confirmOuDialog">Übernehmen</Button>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <Dialog v-model:open="filterDialogOpen">
    <DialogContent class="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Filter bearbeiten</DialogTitle>
        <DialogDescription>
          Bestimmt, welche Computerkonten aus den gewählten Bereichen übernommen werden.
        </DialogDescription>
      </DialogHeader>

      <div class="space-y-4">
        <div class="space-y-2">
          <div class="flex items-center gap-2">
            <Checkbox
              id="excl-disabled"
              v-model="draftFilter.excludeDisabled"
              :disabled="draftFilter.mode === 'custom'"
            />
            <Label for="excl-disabled" class="font-normal">
              Deaktivierte Konten überspringen
            </Label>
          </div>

          <div class="flex items-center gap-2">
            <Checkbox
              id="excl-servers"
              v-model="draftFilter.excludeServers"
              :disabled="draftFilter.mode === 'custom'"
            />
            <Label for="excl-servers" class="font-normal">
              Server überspringen
              <span class="text-muted-foreground text-xs">
                (erkannt am Betriebssystem)
              </span>
            </Label>
          </div>

          <div class="flex items-center gap-2">
            <Checkbox
              id="custom-filter"
              :model-value="draftFilter.mode === 'custom'"
              @update:model-value="draftFilter.mode = $event === true ? 'custom' : 'guided'"
            />
            <Label for="custom-filter" class="font-normal">Eigener LDAP-Filter</Label>
          </div>
        </div>

        <div v-if="draftFilter.mode === 'custom'" class="space-y-1.5">
          <Label for="draft-filter">Ausdruck</Label>
          <Input id="draft-filter" v-model="draftFilter.custom" class="font-mono text-xs" />
          <p class="text-muted-foreground text-xs">
            Ein fehlerhafter Ausdruck wird vom Verzeichnis abgelehnt — die Verbindungsprüfung
            zeigt es sofort.
          </p>
        </div>

        <div class="space-y-1.5">
          <Label>Ergebnis</Label>
          <div class="bg-muted rounded-md border px-3 py-2 font-mono text-xs break-all">
            {{ draftFilterPreview }}
          </div>
        </div>
      </div>

      <DialogFooter>
        <Button variant="outline" @click="filterDialogOpen = false">Abbrechen</Button>
        <Button @click="confirmFilterDialog">Übernehmen</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>

  <div class="mx-auto max-w-[1600px] px-5 py-6">
    <h1 class="mb-5 text-xl font-semibold">Einstellungen</h1>

    <div class="flex flex-col gap-6 lg:flex-row">
      <!-- Linke Navigation: die Abschnitte, nicht die Seite. -->
      <nav class="flex shrink-0 gap-1 overflow-x-auto lg:w-52 lg:flex-col lg:overflow-visible">
        <button
          v-for="section in sections"
          :key="section.id"
          type="button"
          class="rounded-md px-3 py-2 text-left text-sm whitespace-nowrap transition-colors"
          :class="
            active === section.id
              ? 'bg-accent text-accent-foreground font-medium'
              : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
          "
          @click="show(section.id)"
        >
          {{ section.label }}
        </button>
      </nav>

      <div class="min-w-0 flex-1">
        <Alert v-if="error" variant="destructive" class="mb-4">
          <AlertDescription>{{ error }}</AlertDescription>
        </Alert>

        <!-- ================= Active Directory ================= -->
        <Card v-if="active === 'ad' && !loading">
          <CardHeader>
            <CardTitle>Active Directory</CardTitle>
            <CardDescription>
              Verbindung zum Verzeichnis und Auswahl der Computerkonten, die abgeglichen werden.
            </CardDescription>
          </CardHeader>

          <CardContent class="space-y-6">
            <!--
              Zwei Spalten: Verbindung links, Auswahl rechts. Die Reihenfolge
              entspricht dem Vorgehen — erst steht die Verbindung, dann sieht
              man, was sie hergibt.
            -->
            <div class="grid items-start gap-8 xl:grid-cols-2">
              <section class="space-y-4">
                <h3 class="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
                  1 · Verbindung
                </h3>

                <!-- Protokoll, Name und Port gehören zusammen — sie bilden
                     zusammen die Adresse und werden auch zusammen geändert. -->
                <div class="grid gap-3 sm:grid-cols-[8.5rem_1fr_6rem]">
                  <div class="space-y-1.5">
                    <Label>Protokoll</Label>
                    <Select v-model="protocol">
                      <SelectTrigger class="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ldaps">LDAPS</SelectItem>
                        <SelectItem value="ldap">LDAP</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div class="space-y-1.5">
                    <Label for="ad-host">Domänencontroller</Label>
                    <Input id="ad-host" v-model="url.host" placeholder="dc01.firma.local" />
                  </div>

                  <div class="space-y-1.5">
                    <Label for="ad-port">Port</Label>
                    <Input id="ad-port" v-model.number="url.port" type="number" min="1" max="65535" />
                  </div>
                </div>

                <p v-if="!url.secure" class="text-muted-foreground -mt-2 text-xs">
                  <strong>Über LDAP geht das Passwort des Dienstkontos im Klartext durchs Netz.</strong>
                </p>

                <div class="grid gap-3 sm:grid-cols-2">
                  <div class="space-y-1.5">
                    <Label for="ad-bind">Dienstkonto</Label>
                    <Input
                      id="ad-bind"
                      v-model="ad.bindDn"
                      :placeholder="
                        probe?.domainDnsName ? `wiupmo@${probe.domainDnsName}` : 'wiupmo@firma.local'
                      "
                    />
                  </div>

                  <div class="space-y-1.5">
                    <Label for="ad-password">Passwort</Label>
                    <Input
                      id="ad-password"
                      v-model="bindPassword"
                      type="password"
                      :placeholder="
                        ad.bindPasswordSet ? 'gesetzt — leer lassen für unverändert' : 'nicht gesetzt'
                      "
                    />
                  </div>
                </div>

                <div class="space-y-2">
                  <Label>Zertifikat des Domänencontrollers</Label>

                  <div class="flex flex-wrap items-center gap-3">
                    <label
                      class="border-input hover:bg-accent inline-flex h-8 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm"
                    >
                      <Upload class="size-4" />
                      CA-Zertifikat wählen
                      <input type="file" accept=".pem,.crt,.cer" hidden @change="onCertificateFile" />
                    </label>

                    <template v-if="ad.caCertificate">
                      <Badge class="bg-success text-success-foreground gap-1">
                        <Shield class="size-3" />
                        hinterlegt
                      </Badge>
                      <Button variant="ghost" size="sm" @click="ad.caCertificate = ''">
                        <Trash2 class="size-4" />
                        Entfernen
                      </Button>
                    </template>

                    <div v-else class="flex items-center gap-2">
                      <Switch id="ad-tls" v-model="ad.tlsRejectUnauthorized" />
                      <Label for="ad-tls" class="font-normal">Zertifikat prüfen</Label>
                    </div>
                  </div>

                  <p class="text-muted-foreground text-xs">
                    <template v-if="ad.caCertificate">
                      Die Gegenstelle wird gegen dieses Zertifikat geprüft — im Gegensatz zum
                      Abschalten der Prüfung fällt ein untergeschobener Server weiterhin auf.
                    </template>
                    <template v-else>
                      Bei einem internen Zertifikat hier das Zertifikat der CA hinterlegen (PEM). 
                      Nur wenn das nicht möglich ist, die Prüfung abschalten.
                    </template>
                  </p>
                </div>

                <Button variant="secondary" :disabled="!url.host || probing" @click="runProbe">
                  <Loader2 v-if="probing" class="size-4 animate-spin" />
                  <Link2 v-else class="size-4" />
                  Verbindung prüfen
                </Button>

              </section>

              <section class="space-y-4">
                <h3 class="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
                  2 · Was abgeglichen wird
                </h3>

                <div class="space-y-2">
                  <div class="flex items-center justify-between gap-2">
                    <Label>Bereiche im Verzeichnis</Label>
                    <Button
                      variant="outline"
                      size="sm"
                      :disabled="ouUnits.length === 0"
                      @click="openOuDialog"
                    >
                      <FolderTree class="size-4" />
                      Bereiche wählen
                    </Button>
                  </div>

                  <!--
                    Ausgewählte Bereiche als vollständige Pfade. Der DN ist
                    hier die einzige eindeutige Angabe — zwei Einheiten können
                    denselben Namen tragen und an ganz verschiedenen Stellen
                    hängen.
                  -->
                  <div
                    v-if="selectedBases.length === 0"
                    class="text-muted-foreground rounded-md border border-dashed p-3 text-sm"
                  >
                    <template v-if="ouUnits.length === 0">
                      Nach erfolgreicher Verbindungsprüfung lassen sich hier die Bereiche wählen.
                    </template>
                    <template v-else>
                      Keine Auswahl — es wird die gesamte Domäne abgeglichen.
                    </template>
                  </div>

                  <ul v-else class="divide-y rounded-md border">
                    <li
                      v-for="base in selectedBases"
                      :key="base"
                      class="flex items-center gap-2 px-2 py-1.5"
                    >
                      <Folder class="text-muted-foreground size-4 shrink-0" />
                      <!-- Der vollständige DN bleibt als Hinweistext erreichbar:
                           Zwei Einheiten können denselben Pfadnamen tragen. -->
                      <span class="min-w-0 flex-1 truncate text-sm" :title="base">
                        {{ formatDnPath(base) }}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-7 shrink-0"
                        title="Entfernen"
                        @click="removeBase(base)"
                      >
                        <X class="size-4" />
                      </Button>
                    </li>
                  </ul>

                  <p class="text-muted-foreground text-xs">
                    Jeder Bereich wird samt allem darunter abgeglichen.
                  </p>
                </div>

                <div class="space-y-2">
                  <div class="flex items-center justify-between gap-2">
                    <Label>Auswahl der Konten</Label>
                    <Button variant="outline" size="sm" @click="openFilterDialog">
                      <ListFilter class="size-4" />
                      Filter bearbeiten
                    </Button>
                  </div>

                  <div class="bg-muted rounded-md border px-3 py-2 font-mono text-xs break-all">
                    {{ filterText }}
                  </div>

                </div>
              </section>
            </div>

            <section class="space-y-4">
              <h3 class="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
                3 · Ablauf
              </h3>

              <div class="grid gap-4 sm:grid-cols-3">
                <div class="space-y-1.5">
                  <Label for="ad-interval">Intervall (Minuten)</Label>
                  <Input id="ad-interval" v-model.number="ad.intervalMinutes" type="number" min="5" />
                </div>
                <div class="space-y-1.5">
                  <Label for="ad-page">Seitengrösse</Label>
                  <Input id="ad-page" v-model.number="ad.pageSize" type="number" min="1" />
                  <p class="text-muted-foreground text-xs">
                    AD liefert ohne Paging höchstens 1000 Einträge.
                  </p>
                </div>
                <div class="space-y-1.5">
                  <Label for="ad-timeout">Zeitlimit (Sekunden)</Label>
                  <Input id="ad-timeout" v-model.number="ad.timeoutSeconds" type="number" min="5" />
                </div>
              </div>
            </section>
          </CardContent>

          <CardFooter>
            <Button :disabled="savingAd" @click="saveAd">
              <Loader2 v-if="savingAd" class="size-4 animate-spin" />
              Speichern
            </Button>
          </CardFooter>
        </Card>

        <AdSyncLog v-if="active === 'ad' && !loading" ref="syncLog" class="mt-4" />

        <!-- ================= Agent-Registrierung ================= -->
        <Card v-if="active === 'agent' && !loading" class="xl:w-1/2">
          <CardHeader>
            <CardTitle>Agent-Registrierung</CardTitle>
            <CardDescription>
              Dieses Token legt ein Agent beim erstmaligen Start vor. Danach arbeitet jedes Gerät
              mit einem eigenen, serverseitig erzeugten Secret.
            </CardDescription>
          </CardHeader>

          <CardContent class="space-y-4">
            <div class="space-y-1.5">
              <Label for="token">Enrollment-Token</Label>
              <div class="flex gap-2">
                <Input
                  id="token"
                  :model-value="agent.enrollmentToken"
                  readonly
                  class="font-mono"
                />
                <Button variant="secondary" size="icon" @click="copyToken">
                  <Check v-if="copied" class="size-4" />
                  <span v-else class="i">⧉</span>
                </Button>
              </div>
              <p class="text-muted-foreground text-xs">
                Ein neues Token betrifft nur Neuinstallationen — bereits registrierte Geräte
                laufen unverändert weiter. Rotieren ist deshalb billig.
              </p>
            </div>

            <div class="bg-muted overflow-x-auto rounded-md p-3 font-mono text-xs">
              wiupmo-agent.exe --install --backend-url {{ backendUrl }} --enrollment-token
              {{ agent.enrollmentToken }}
            </div>
          </CardContent>

          <CardFooter>
            <Button variant="secondary" :disabled="rotating" @click="rotateToken">
              <RefreshCw class="size-4" :class="rotating ? 'animate-spin' : ''" />
              Neues Token erzeugen
            </Button>
          </CardFooter>
        </Card>

        <!-- ================= Anmeldung ================= -->
        <Card v-if="active === 'auth' && !loading" class="xl:w-1/2">
          <CardHeader>
            <CardTitle>Anmeldung</CardTitle>
            <CardDescription>
              Lokale Benutzer oder ein Bind gegen das Verzeichnis. Die Verbindungsdaten kommen aus
              der AD-Konfiguration — gebunden wird aber mit den Zugangsdaten des jeweiligen
              Benutzers, nicht mit dem Dienstkonto.
            </CardDescription>
          </CardHeader>

          <CardContent class="space-y-4">
            <div class="space-y-2">
              <Label>Zugelassene Anmeldewege</Label>

              <div class="flex items-center gap-2">
                <Checkbox
                  id="auth-local"
                  v-model="authSettings.localEnabled"
                  :disabled="authSettings.localEnabled && onlyRemainingWay"
                />
                <Label for="auth-local" class="font-normal">Lokale Benutzer</Label>
              </div>

              <div class="flex items-center gap-2">
                <Checkbox
                  id="auth-ldap"
                  v-model="authSettings.ldapEnabled"
                  :disabled="authSettings.ldapEnabled && onlyRemainingWay"
                />
                <Label for="auth-ldap" class="font-normal">
                  LDAP-Bind gegen das Verzeichnis
                </Label>
              </div>

              <p class="text-muted-foreground text-xs">
                Beide sind gleichwertig und lassen sich zusammen betreiben; beim Anmelden wird
                zuerst das Verzeichnis gefragt. Mindestens einer muss offen bleiben — deshalb
                lässt sich der letzte nicht abwählen.
                <template v-if="authSettings.ldapEnabled && !authSettings.localEnabled">
                  <strong>
                    Ohne lokale Benutzer sperrt ein ausgefallener Domänencontroller jeden aus.
                  </strong>
                </template>
              </p>
            </div>

            <div v-if="authSettings.ldapEnabled" class="space-y-1.5">
              <Label>Namensform bei der Anmeldung</Label>
              <Select :model-value="dnMode" @update:model-value="applyDnMode($event as DnMode)">
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem
                    v-for="option in dnModeOptions"
                    :key="option.value"
                    :value="option.value"
                    :disabled="option.disabled"
                  >
                    {{ option.label }}
                  </SelectItem>
                </SelectContent>
              </Select>
              <p class="text-muted-foreground text-xs">
                <template v-if="dnMode === 'custom'">
                  Eigene Vorlage, muss <code>{username}</code> enthalten.
                </template>
                <template v-else>
                  Ergibt: <code>{{ authSettings.userDnTemplate }}</code>
                </template>
              </p>

              <Alert v-if="dnTemplateIncomplete" class="border-warning/40">
                <AlertDescription>
                  <code>{username}</code> allein genügt einem Active Directory nicht — es nimmt
                  einen blossen Anmeldenamen bei der Anmeldung nicht an. Wähle oben eine
                  Namensform; die Domäne wird dann angehängt, und der Benutzer tippt weiterhin nur
                  seinen Namen.
                  <template v-if="domainDns === ''">
                    Dafür fehlt noch die Suchwurzel unter „Active Directory".
                  </template>
                </AlertDescription>
              </Alert>
            </div>

            <div v-if="authSettings.ldapEnabled && dnMode === 'custom'" class="space-y-1.5">
              <Label for="dn">Vorlage</Label>
              <Input id="dn" v-model="authSettings.userDnTemplate" class="font-mono" />
            </div>

            <div v-if="authSettings.ldapEnabled" class="space-y-2">
              <Label>Freigegebene Gruppen</Label>

              <div class="flex gap-2">
                <Input
                  v-model="groupSearch"
                  placeholder="Gruppe suchen"
                  class="h-9"
                  @keyup.enter="loadGroups"
                />
                <Button variant="secondary" :disabled="loadingGroups" @click="loadGroups">
                  <Loader2 v-if="loadingGroups" class="size-4 animate-spin" />
                  Suchen
                </Button>
              </div>

              <GroupPicker
                v-model="authSettings.allowedGroups"
                :groups="groupRows"
                :loading="loadingGroups"
                empty-hint="Noch keine Gruppen geladen. Suchbegriff eingeben und „Suchen“ — oder leer lassen, um die ersten 500 zu sehen."
              />

              <p class="text-muted-foreground text-xs">
                <template v-if="authSettings.allowedGroups.length === 0">
                  Keine Einschränkung: Jedes Konto, das sich am Verzeichnis anmelden kann, kommt
                  auch hier hinein.
                </template>
                <template v-else>
                  {{ authSettings.allowedGroups.length }} Gruppe(n) freigegeben. Verschachtelte
                  Mitgliedschaften zählen mit — wer nur über eine untergeordnete Gruppe drinsteckt,
                  kommt ebenfalls herein.
                </template>
              </p>
            </div>

            <Alert v-if="authSettings.ldapEnabled && !ad.configured" class="border-warning/50">
              <AlertDescription>
                Es ist kein Verzeichnis konfiguriert. Die LDAP-Anmeldung kann so nicht
                funktionieren.
              </AlertDescription>
            </Alert>
          </CardContent>

          <CardFooter>
            <Button :disabled="savingAuth" @click="saveAuth">
              <Loader2 v-if="savingAuth" class="size-4 animate-spin" />
              Speichern
            </Button>
          </CardFooter>
        </Card>

        <!-- ================= Betrieb ================= -->
        <!-- Was den laufenden Betrieb taktet und begrenzt: wie oft sich Agents melden,
             wie lange Aufträge warten, ab wann etwas auffällt, wie lange Daten bleiben. -->
        <div
          v-if="active === 'operation' && !loading"
          class="grid items-start gap-4 xl:grid-cols-2"
        >
          <Card>
            <CardHeader>
              <CardTitle>Melde-Intervall und Update-Suche</CardTitle>
              <CardDescription>
                Wie oft sich die Agents melden und wie oft sie dabei nach Updates suchen. Zusätzlich
                meldet sich ein Agent, sobald sich am Netzwerk etwas ändert — beim VPN-Aufbau also
                sofort.
              </CardDescription>
            </CardHeader>

            <CardContent>
              <div class="space-y-1.5">
                <Label for="interval">Melde-Intervall (Minuten)</Label>
                <div class="flex items-center gap-3">
                  <Input
                    id="interval"
                    v-model.number="agent.checkIntervalMinutes"
                    type="number"
                    min="2"
                    max="360"
                    step="1"
                    class="w-40"
                  />
                  <span class="text-muted-foreground text-sm">{{ intervalHint }}</span>
                </div>
                <p class="text-muted-foreground text-xs">
                  Zwischen 2 Minuten und 6 Stunden. Der Wert geht mit jeder Check-in-Antwort an die
                  Geräte und ersetzt dort die örtliche Einstellung — wirksam wird er entsprechend
                  erst beim nächsten Durchlauf, im ungünstigsten Fall also nach dem bisherigen
                  Abstand. Agents vor Version 0.8.1 melden sich höchstens alle 5 Minuten.
                </p>
              </div>

              <div class="mt-5 space-y-1.5">
                <Label for="search-interval">Update-Suche alle (Minuten)</Label>
                <div class="flex items-center gap-3">
                  <Input
                    id="search-interval"
                    v-model.number="agent.searchIntervalMinutes"
                    type="number"
                    min="5"
                    max="1440"
                    step="5"
                    class="w-40"
                  />
                  <span class="text-muted-foreground text-sm">
                    {{ searchHint }}
                    <template v-if="searchesPerDay !== null">
                      · {{ searchesPerDay }} {{ searchesPerDay === 1 ? 'Suche' : 'Suchen' }} pro Gerät und Tag
                    </template>
                  </span>
                </div>
                <p class="text-muted-foreground text-xs">
                  Zwischen 5 Minuten und einem Tag. So oft fragt ein Agent WSUS bzw. Microsoft Update
                  nach offenen Updates; die Check-ins dazwischen gehen ohne Update-Liste hinaus, und
                  der letzte Stand bleibt stehen. Sofort gesucht wird nach dem Start des Agents — also
                  nach jedem Neustart — und nach einer Installation. Windows selbst sucht etwa einmal
                  am Tag. Gilt ab Agent 0.10.1; ältere suchen bei jedem Durchlauf.
                </p>
              </div>
            </CardContent>

            <CardFooter>
              <Button :disabled="savingAgent" @click="saveAgent">
                <Loader2 v-if="savingAgent" class="size-4 animate-spin" />
                Speichern
              </Button>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Installationsaufträge</CardTitle>
              <CardDescription>
                Wie lange ein Auftrag zum Installieren offener Updates auf das Gerät wartet. Wer im
                Urlaub ist, holt ihn nach der Rückkehr noch ab — danach verfällt er.
              </CardDescription>
            </CardHeader>

            <CardContent>
              <div class="space-y-1.5">
                <Label for="install-expiry">Tage ab dem geplanten Zeitpunkt</Label>
                <Input
                  id="install-expiry"
                  v-model.number="install.expiryDays"
                  type="number"
                  min="1"
                  max="90"
                  class="w-40"
                />
                <p class="text-muted-foreground text-xs">
                  Zwischen 1 und 90 Tagen, Standard 14. Gilt für neu angelegte Aufträge; bestehende
                  behalten ihre Frist.
                </p>
              </div>
            </CardContent>

            <CardFooter>
              <Button :disabled="savingInstall" @click="saveInstall">
                <Loader2 v-if="savingInstall" class="size-4 animate-spin" />
                Speichern
              </Button>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Neustarts</CardTitle>
              <CardDescription>
                Wie ein angeforderter Neustart beim angemeldeten Benutzer abläuft. Gilt für neu
                angeforderte Neustarts; laufende behalten ihre Regeln.
              </CardDescription>
            </CardHeader>

            <CardContent class="space-y-4">
              <fieldset class="space-y-1.5">
                <legend class="mb-1.5 text-sm font-medium">Verschieben um</legend>
                <div class="flex flex-wrap gap-x-4 gap-y-1.5">
                  <label
                    v-for="minutes in deferralChoices"
                    :key="minutes"
                    class="flex items-center gap-2 text-sm"
                  >
                    <Checkbox
                      :model-value="restart.deferralMinutes.includes(minutes)"
                      @update:model-value="toggleDeferral(minutes, $event === true)"
                    />
                    {{ durationLabel(minutes) }}
                  </label>
                </div>
              </fieldset>

              <div class="flex flex-wrap items-center gap-3">
                <Switch
                  id="r-morning"
                  :model-value="restart.nextMorningHour !== null"
                  @update:model-value="toggleNextMorning($event === true)"
                />
                <Label for="r-morning">Bis zum nächsten Morgen um</Label>
                <Input
                  v-if="restart.nextMorningHour !== null"
                  v-model.number="restart.nextMorningHour"
                  type="number"
                  min="0"
                  max="23"
                  class="w-20"
                  aria-label="Uhrzeit (Stunde)"
                />
                <span v-if="restart.nextMorningHour !== null" class="text-sm">Uhr</span>
              </div>

              <div class="grid gap-4 sm:grid-cols-2">
                <div class="space-y-1.5">
                  <Label for="r-max">Höchstens so oft verschieben</Label>
                  <Input id="r-max" v-model.number="restart.maxDeferrals" type="number" min="0" max="10" class="w-40" />
                </div>
                <div class="space-y-1.5">
                  <Label for="r-deadline">Spätestens nach (Stunden)</Label>
                  <Input id="r-deadline" v-model.number="restart.deadlineHours" type="number" min="1" max="168" class="w-40" />
                </div>
                <div class="space-y-1.5">
                  <Label for="r-countdown">Letzter Countdown (Minuten)</Label>
                  <Input id="r-countdown" v-model.number="restart.countdownMinutes" type="number" min="1" max="60" class="w-40" />
                </div>
                <div class="space-y-1.5">
                  <Label for="r-expiry">Nicht abgeholt verfällt nach (Tagen)</Label>
                  <Input id="r-expiry" v-model.number="restart.expiryDays" type="number" min="1" max="30" class="w-40" />
                </div>
              </div>
              <p class="text-muted-foreground text-xs">
                Die Frist zählt ab der ersten Meldung. Ist niemand angemeldet, startet das Gerät
                sofort neu; Server werden nie neu gestartet.
              </p>

              <div class="space-y-1.5">
                <Label for="r-prompt">Text der Meldung</Label>
                <Textarea id="r-prompt" v-model="restart.promptText" maxlength="1000" rows="4" />
                <p class="text-muted-foreground text-xs">
                  Steht zwischen der Überschrift und „Bitte speichern Sie Ihre Arbeit …". Platzhalter:
                  <template v-for="(placeholder, index) in PROMPT_PLACEHOLDERS" :key="placeholder.name">
                    <code class="bg-muted rounded px-1">{{ '{' + placeholder.name + '}' }}</code>
                    {{ placeholder.description }}{{ index < PROMPT_PLACEHOLDERS.length - 1 ? ',' : '.' }}
                  </template>
                  Eine Zeile, deren Platzhalter alle leer bleiben, fällt weg. Gilt ab Agent 0.9.1.
                </p>
              </div>

              <!-- Wie die Meldung beim Benutzer ungefähr aussieht, mit Beispielwerten. -->
              <div class="rounded-md border">
                <div class="bg-primary h-1 rounded-t-md" />
                <div class="space-y-2 px-4 py-3 text-sm">
                  <p class="text-muted-foreground text-xs">Vorschau</p>
                  <p class="text-base font-semibold">Ihr Computer muss neu gestartet werden</p>
                  <p v-if="promptPreview" class="whitespace-pre-line">{{ promptPreview }}</p>
                  <p>
                    Bitte speichern Sie Ihre Arbeit. Spätestens <strong>heute um 14:00 Uhr</strong> wird
                    der Computer neu gestartet.
                  </p>
                </div>
              </div>
            </CardContent>

            <CardFooter>
              <Button :disabled="savingRestart" @click="saveRestart">
                <Loader2 v-if="savingRestart" class="size-4 animate-spin" />
                Speichern
              </Button>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Schwellwerte</CardTitle>
              <CardDescription>
                Ab wann ein Zustand in den Auswertungen auffällig wird.
              </CardDescription>
            </CardHeader>

            <CardContent class="space-y-4">
              <div class="space-y-1.5">
                <Label for="t-stale">Kein Check-in seit (Tage)</Label>
                <Input id="t-stale" v-model.number="thresholds.staleAgentDays" type="number" min="1" class="w-40" />
                <p class="text-muted-foreground text-xs">
                  Unterscheidet „gepatcht" von „meldet sich nicht mehr".
                </p>
              </div>

              <div class="space-y-1.5">
                <Label for="t-critical">Kritisch offen seit (Tage)</Label>
                <Input id="t-critical" v-model.number="thresholds.criticalOpenDays" type="number" min="1" class="w-40" />
              </div>

              <div class="space-y-1.5">
                <Label for="t-reboot">Neustart ausstehend seit (Tage)</Label>
                <Input id="t-reboot" v-model.number="thresholds.pendingRebootDays" type="number" min="1" class="w-40" />
              </div>
            </CardContent>

            <CardFooter>
              <Button :disabled="savingThresholds" @click="saveThresholds">
                <Loader2 v-if="savingThresholds" class="size-4 animate-spin" />
                Speichern
              </Button>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Aufbewahrung</CardTitle>
              <CardDescription>
                Ein Job räumt nachts um 03:15 auf: Ereignisse, Check-ins und Anmeldungen, die älter
                sind als die Fristen. Die aktuellen Update-Zustände bleiben unberührt.
              </CardDescription>
            </CardHeader>

            <CardContent class="space-y-4">
              <div class="space-y-1.5">
                <Label for="r-events">Ereignisse (Tage)</Label>
                <Input id="r-events" v-model.number="retention.eventDays" type="number" min="7" class="w-40" />
                <p class="text-muted-foreground text-xs">
                  Betrifft die Zeitreihe. Der aktuelle Update-Zustand bleibt unberührt.
                </p>
              </div>

              <div class="space-y-1.5">
                <Label for="r-checkins">Check-ins und Anmeldungen (Tage)</Label>
                <Input id="r-checkins" v-model.number="retention.checkinDays" type="number" min="7" class="w-40" />
                <p class="text-muted-foreground text-xs">
                  Gilt auch für die Anmeldungen an den Geräten — wer sich wann angemeldet hat.
                </p>
              </div>
            </CardContent>

            <CardFooter class="flex-wrap gap-3">
              <Button :disabled="savingRetention" @click="saveRetention">
                <Loader2 v-if="savingRetention" class="size-4 animate-spin" />
                Speichern
              </Button>
              <Button variant="outline" :disabled="cleaning" @click="runRetention">
                <Trash2 class="size-4" />
                Jetzt aufräumen
              </Button>
              <span class="text-muted-foreground text-xs">
                Löscht endgültig. Sinnvoll, um zu sehen, was eine geänderte Frist tatsächlich trifft.
              </span>
            </CardFooter>
          </Card>
        </div>
      </div>
    </div>
  </div>
</template>
