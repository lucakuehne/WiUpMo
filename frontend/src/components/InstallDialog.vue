<script setup lang="ts">
import { Loader2 } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { toast } from 'vue-sonner';
import { get, post } from '@/api/client';
import type {
  CreateInstallJobsResult,
  InstallJobScope,
  InstallPreview,
  RestartRules,
  SettingsView,
  UpdateClassification,
} from '@/api/types';
import RestartRulesFields from '@/components/RestartRulesFields.vue';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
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
import { UPDATE_CLASSIFICATION_LABELS } from '@/format';

/**
 * Legt Installationsaufträge an — für ein Gerät aus dem Gerätedetail oder für
 * eine Auswahl aus der Geräteliste.
 *
 * Ausgeführt wird erst vom Agent ab 0.7.0; ältere übergeht das Backend und
 * zählt sie in der Antwort. Einen Neustart gibt es nur, wenn er mitbestellt
 * ist — dann fordert ihn das Backend an, sobald ein Gerät meldet, dass ein
 * installiertes Update einen braucht.
 */
const props = defineProps<{
  open: boolean;
  deviceIds: string[];
  /** Katalog-IDs aus dem Gerätedetail; ohne sie gibt es den Umfang „ausgewählte" nicht. */
  selectedUpdateIds?: string[];
  /** Für den Titel, wenn es um ein einzelnes Gerät geht. */
  hostname?: string;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
  created: [result: CreateInstallJobsResult];
}>();

const router = useRouter();

const ALL_TYPES = Object.keys(UPDATE_CLASSIFICATION_LABELS) as UpdateClassification[];

const scope = ref<InstallJobScope>('types');
const types = ref(new Set<UpdateClassification>(ALL_TYPES));
const preview = ref<InstallPreview['classifications'] | null>(null);
const timing = ref<'now' | 'later'>('now');
const notBeforeLocal = ref('');
const spreadMinutes = ref(15);
const restartAfter = ref(true);
/** Vorbelegt aus Einstellungen → Betrieb → Neustarts, hier je Installation änderbar. */
const suspendBitLocker = ref(true);
const expiryDays = ref<number | null>(null);

/**
 * Regeln für den Neustart dieses Laufs, vorbelegt mit denen aus den
 * Einstellungen. Noch nicht änderbar: Die Felder stehen ausgegraut da und
 * gehen nicht mit. Zum Freischalten hier `true` setzen, die Regeln mit dem
 * Auftrag schicken und im Backend an der Anforderung der Installation
 * speichern statt der aus den Einstellungen.
 */
const RULES_EDITABLE = false;
const restartRules = ref<RestartRules | null>(null);
const busy = ref(false);
const error = ref<string | null>(null);

const selectedCount = computed(() => props.selectedUpdateIds?.length ?? 0);
const multiple = computed(() => props.deviceIds.length > 1);

/** Bis die Vorschau da ist, stehen die Typen ohne Zahlen da. */
const rows = computed(() =>
  ALL_TYPES.map((classification) => {
    const counts = preview.value?.find((row) => row.classification === classification);
    return { classification, updates: counts?.updates ?? null, devices: counts?.devices ?? null };
  }),
);

const allTypesState = computed<boolean | 'indeterminate'>(() => {
  if (types.value.size === 0) return false;
  return types.value.size === ALL_TYPES.length ? true : 'indeterminate';
});

function toggleType(type: UpdateClassification, checked: boolean): void {
  const next = new Set(types.value);
  if (checked) next.add(type);
  else next.delete(type);
  types.value = next;
}

function toggleAllTypes(checked: boolean): void {
  types.value = new Set(checked ? ALL_TYPES : []);
}

function countLabel(row: { updates: number | null; devices: number | null }): string {
  if (row.updates === null) return '';
  if (row.updates === 0) return '—';
  return multiple.value ? `${row.updates} auf ${row.devices} Geräten` : `${row.updates} offen`;
}

const canSubmit = computed(() => (scope.value === 'selected' ? selectedCount.value > 0 : types.value.size > 0));

/** Für das Eingabefeld: lokale Zeit ohne Sekunden, eine Stunde voraus, auf die volle Viertelstunde. */
function defaultLater(): string {
  const date = new Date(Date.now() + 3_600_000);
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    scope.value = selectedCount.value > 0 ? 'selected' : 'types';
    types.value = new Set(ALL_TYPES);
    preview.value = null;
    timing.value = 'now';
    notBeforeLocal.value = defaultLater();
    spreadMinutes.value = 15;
    restartAfter.value = true;
    suspendBitLocker.value = true;
    error.value = null;

    // Beides nur zur Anzeige; fehlt es, lässt sich trotzdem anlegen.
    const [previewResult, settings] = await Promise.allSettled([
      post<InstallPreview>('/api/install-jobs/preview', { deviceIds: props.deviceIds }),
      get<SettingsView>('/api/settings'),
    ]);
    preview.value = previewResult.status === 'fulfilled' ? previewResult.value.classifications : null;
    expiryDays.value = settings.status === 'fulfilled' ? settings.value.install.expiryDays : null;

    // Vorgewählt ist nur, wofür auch etwas offen ist. Ohne Vorschau bleiben alle.
    if (preview.value) {
      types.value = new Set(preview.value.filter((row) => row.updates > 0).map((row) => row.classification));
    }
    if (settings.status === 'fulfilled' && typeof settings.value.install.spreadMinutes === 'number') {
      spreadMinutes.value = settings.value.install.spreadMinutes;
    }

    if (settings.status === 'fulfilled') {
      suspendBitLocker.value = settings.value.restart.suspendBitLocker !== false;
      const { deferralMinutes, nextMorningHour, maxDeferrals, deadlineHours, countdownMinutes } =
        settings.value.restart;
      restartRules.value = {
        deferralMinutes: [...deferralMinutes],
        nextMorningHour,
        maxDeferrals,
        deadlineHours,
        countdownMinutes,
      };
    } else {
      restartRules.value = null;
    }
  },
);

function close(): void {
  emit('update:open', false);
}

async function submit(): Promise<void> {
  busy.value = true;
  error.value = null;

  try {
    const result = await post<CreateInstallJobsResult>('/api/install-jobs', {
      deviceIds: props.deviceIds,
      scope: scope.value,
      updateIds: scope.value === 'selected' ? props.selectedUpdateIds : undefined,
      classifications: scope.value === 'types' ? [...types.value] : undefined,
      notBefore: timing.value === 'later' ? new Date(notBeforeLocal.value).toISOString() : undefined,
      spreadMinutes: multiple.value ? spreadMinutes.value : undefined,
      restartAfter: restartAfter.value,
      suspendBitLocker: restartAfter.value ? suspendBitLocker.value : undefined,
    });

    const skipped = [
      result.skipped.agentTooOld > 0 ? `${result.skipped.agentTooOld} mit Agent älter als ${result.minimumAgentVersion}` : '',
      result.skipped.openJob > 0 ? `${result.skipped.openJob} mit bereits offenem Auftrag` : '',
      result.skipped.nothingOpen > 0 ? `${result.skipped.nothingOpen} ohne passendes installierbares Update` : '',
      result.skipped.notEligible > 0 ? `${result.skipped.notEligible} archiviert oder ohne Agent` : '',
    ].filter(Boolean);

    const installationId = result.installationId;
    if (result.created > 0 && installationId) {
      toast.success(`${result.created} Installationsauftrag/-aufträge angelegt.`, {
        description: skipped.length > 0 ? `Übergangen: ${skipped.join(', ')}.` : undefined,
        action: {
          label: 'Anzeigen',
          onClick: () =>
            void router.push({
              name: 'updates',
              params: { section: 'installations' },
              query: { installation: installationId },
            }),
        },
      });
    } else {
      toast.info('Kein Auftrag angelegt.', { description: `Übergangen: ${skipped.join(', ')}.` });
    }

    emit('created', result);
    close();
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Die Aufträge konnten nicht angelegt werden.';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Dialog :open="open" @update:open="(value: boolean) => emit('update:open', value)">
    <DialogContent class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>
          Offene Updates installieren
          <template v-if="hostname"> — {{ hostname }}</template>
          <template v-else-if="multiple"> — {{ deviceIds.length }} Geräte</template>
        </DialogTitle>
        <DialogDescription>
          Der Agent installiert über Windows Update aus der Quelle des Geräts — am WSUS also nur,
          was dort freigegeben ist. Der Agent selbst startet nie neu; braucht ein Update einen
          Neustart, meldet das Gerät „Neustart ausstehend".
        </DialogDescription>
      </DialogHeader>

      <div class="space-y-5 text-sm">
        <fieldset class="space-y-2">
          <legend class="mb-1 font-medium">Umfang</legend>
          <template v-if="selectedCount > 0">
            <label class="flex items-center gap-2">
              <input v-model="scope" type="radio" name="scope" value="selected" class="accent-primary" />
              Ausgewählte Updates ({{ selectedCount }})
            </label>
            <label class="flex items-center gap-2">
              <input v-model="scope" type="radio" name="scope" value="types" class="accent-primary" />
              Nach Update-Typ
            </label>
          </template>

          <!-- Alle Typen stehen da, auch ohne Treffer: So springt die Liste
               nicht, und die Zahlen zeigen, was tatsächlich offen ist. -->
          <div v-if="scope === 'types'" class="rounded-md border">
            <label class="flex items-center gap-2 border-b px-3 py-2 font-medium">
              <Checkbox :model-value="allTypesState" @update:model-value="toggleAllTypes($event === true)" />
              Alle Typen
            </label>
            <div class="grid gap-x-4 px-3 py-1.5 sm:grid-cols-2">
              <label
                v-for="row in rows"
                :key="row.classification"
                class="flex items-center gap-2 py-1"
              >
                <Checkbox
                  :model-value="types.has(row.classification)"
                  @update:model-value="toggleType(row.classification, $event === true)"
                />
                <span class="flex-1 truncate" :class="row.updates === 0 ? 'text-muted-foreground' : ''">
                  {{ UPDATE_CLASSIFICATION_LABELS[row.classification] }}
                </span>
                <span class="text-muted-foreground tabular shrink-0 text-xs">{{ countLabel(row) }}</span>
              </label>
            </div>
          </div>
          <p v-if="scope === 'types' && types.has('upgrades')" class="text-muted-foreground text-xs">
            Upgrades heben Windows auf eine neue Version. Sie sind gross und dauern lange.
          </p>
        </fieldset>

        <fieldset class="space-y-2">
          <legend class="mb-1 font-medium">Zeitpunkt</legend>
          <label class="flex items-center gap-2">
            <input v-model="timing" type="radio" name="timing" value="now" class="accent-primary" />
            Beim nächsten Check-in
          </label>
          <label class="flex flex-wrap items-center gap-2">
            <input v-model="timing" type="radio" name="timing" value="later" class="accent-primary" />
            Ab
            <Input
              v-model="notBeforeLocal"
              type="datetime-local"
              class="w-56"
              :disabled="timing !== 'later'"
              aria-label="Zeitpunkt"
            />
          </label>
        </fieldset>

        <div v-if="multiple" class="space-y-1.5">
          <Label for="spread">Start verteilen über … Minuten</Label>
          <Input id="spread" v-model.number="spreadMinutes" type="number" min="0" max="240" class="w-32" />
          <p class="text-muted-foreground text-xs">
            Jedes Gerät beginnt zufällig innerhalb dieser Spanne, damit nicht alle gleichzeitig
            herunterladen. 0 heisst: alle zur selben Zeit.
          </p>
        </div>

        <label class="flex items-start gap-2">
          <Checkbox
            class="mt-0.5"
            :model-value="restartAfter"
            aria-describedby="restart-after-hint"
            @update:model-value="restartAfter = $event === true"
          />
          <span>
            <span class="font-medium">Neustart danach anfordern, falls nötig</span>
            <span id="restart-after-hint" class="text-muted-foreground block text-xs">
              Braucht ein Gerät nach der Installation einen Neustart, fordert WiUpMo ihn sofort an:
              Der Benutzer kann nach den Regeln unten verschieben; ist niemand angemeldet, startet das
              Gerät gleich neu. Server werden nicht neu gestartet.
            </span>
          </span>
        </label>

        <!-- Vorbereitet für Regeln je Lauf; bis dahin ausgegraut mit den Standardwerten. -->
        <section v-if="restartAfter" class="ml-6 space-y-3 rounded-md border p-3" aria-labelledby="restart-rules-title">
          <div>
            <h3 id="restart-rules-title" class="font-medium">Regeln für diesen Neustart</h3>
            <p v-if="!RULES_EDITABLE" class="text-muted-foreground text-xs">
              Verschieben und Frist noch nicht je Installation einstellbar — es gelten die Standardwerte
              unter Einstellungen → Betrieb → Neustarts. BitLocker lässt sich unten je Lauf wählen.
            </p>
          </div>
          <RestartRulesFields
            v-if="restartRules"
            :rules="restartRules"
            id-prefix="install-restart"
            :disabled="!RULES_EDITABLE"
          />
          <p v-else class="text-muted-foreground text-xs">Die Standardwerte liessen sich nicht laden.</p>

          <label class="flex items-start gap-2">
            <Checkbox
              id="install-suspend-bitlocker"
              class="mt-0.5"
              :model-value="suspendBitLocker"
              aria-describedby="install-bitlocker-hint"
              @update:model-value="suspendBitLocker = $event === true"
            />
            <span>
              <span class="font-medium">BitLocker für diesen Neustart aussetzen</span>
              <span id="install-bitlocker-hint" class="text-muted-foreground block text-xs">
                Das Gerät startet einmal ohne BitLocker-PIN; danach ist der Schutz sofort wieder aktiv.
                Ausgeschaltet muss beim Neustart jemand die PIN eingeben. Vorbelegt aus
                Einstellungen → Betrieb → Neustarts.
              </span>
            </span>
          </label>
        </section>

        <p class="text-muted-foreground text-xs">
          Ausgeführt von Agents ab 0.7.0; ältere werden übergangen.
          <template v-if="expiryDays">
            Holt ein Gerät den Auftrag nicht innerhalb von {{ expiryDays }} Tagen ab, verfällt er.
          </template>
        </p>

        <Alert v-if="error" variant="destructive">
          <AlertDescription>{{ error }}</AlertDescription>
        </Alert>
      </div>

      <DialogFooter>
        <Button variant="outline" @click="close">Abbrechen</Button>
        <Button :disabled="busy || !canSubmit" @click="submit">
          <Loader2 v-if="busy" class="size-4 animate-spin" />
          Aufträge anlegen
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
