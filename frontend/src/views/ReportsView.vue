<script setup lang="ts">
import { ChevronDown, ChevronRight, Copy, Download, FilePlus2, Loader2, Save, Trash2 } from '@lucide/vue';
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { toast } from 'vue-sonner';
import { del, get, post, put } from '@/api/client';
import type { ReportCatalog, ReportDefinition, ReportResult, SavedReport } from '@/api/types';
import ReportEditor from '@/components/reports/ReportEditor.vue';
import ReportResultView from '@/components/reports/ReportResult.vue';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { detailRows, toCsv } from '@/report-format';

/**
 * Auswertungen aus dem Baukasten: links die vorbereiteten und die
 * gespeicherten, rechts Aufbau und Ergebnis.
 *
 * Gespeicherte sehen alle; ändern und löschen kann, wer sie angelegt hat. Eine
 * vorbereitete lässt sich anpassen und als Kopie speichern. Die gewählte
 * Auswertung steht in der Adresse — so lässt sie sich verlinken.
 */
const route = useRoute();
const router = useRouter();

const catalog = ref<ReportCatalog | null>(null);
const reports = ref<SavedReport[]>([]);
const error = ref<string | null>(null);

/** `new` für eine noch nicht gespeicherte. */
const selectedId = ref<string>('');
const definition = ref<ReportDefinition | null>(null);
const name = ref('');
const description = ref('');
const showEditor = ref(false);

const result = ref<ReportResult | null>(null);
const running = ref(false);
const runError = ref<string | null>(null);

const saveDialog = ref(false);
const saveName = ref('');
const saveDescription = ref('');
const saving = ref(false);
const confirmDelete = ref(false);

const NEW_REPORT: ReportDefinition = {
  source: 'devices',
  dimensions: [{ field: 'hostname' }],
  measures: [],
  filters: [],
};

const selected = computed(() => reports.value.find((r) => r.id === selectedId.value) ?? null);
const systemReports = computed(() => reports.value.filter((r) => r.system));
const savedReports = computed(() => reports.value.filter((r) => !r.system));
const editable = computed(() => selected.value?.editable ?? false);

/** Gegenüber dem gespeicherten Stand verändert. */
const dirty = computed(() => {
  if (!definition.value) return false;
  if (!selected.value) return true;
  return JSON.stringify(definition.value) !== JSON.stringify(selected.value.definition);
});

function select(id: string): void {
  if (id === selectedId.value) return;
  void router.replace({ query: { ...route.query, report: id } });
}

function open(id: string): void {
  const report = reports.value.find((r) => r.id === id);
  selectedId.value = report ? report.id : 'new';
  definition.value = JSON.parse(JSON.stringify(report?.definition ?? NEW_REPORT)) as ReportDefinition;
  name.value = report?.name ?? 'Neue Auswertung';
  description.value = report?.description ?? '';
  // Eine neue fängt beim Aufbau an, eine bestehende beim Ergebnis.
  showEditor.value = !report;
}

// --- Ausführen --------------------------------------------------------------------

let runTimer: ReturnType<typeof setTimeout> | undefined;
let runSequence = 0;

async function run(): Promise<void> {
  if (!definition.value) return;
  const sequence = ++runSequence;
  running.value = true;
  runError.value = null;
  try {
    const next = await post<ReportResult>('/api/report-builder/run', definition.value);
    // Nur die jüngste Antwort zählt; eine langsamere ältere überschreibt sie nicht.
    if (sequence === runSequence) result.value = next;
  } catch (e) {
    if (sequence === runSequence) {
      runError.value = e instanceof Error ? e.message : 'Die Auswertung liess sich nicht ausführen.';
      result.value = null;
    }
  } finally {
    if (sequence === runSequence) running.value = false;
  }
}

watch(
  definition,
  () => {
    clearTimeout(runTimer);
    runTimer = setTimeout(() => void run(), 300);
  },
  { deep: true },
);

/** Klick auf einen Spaltenkopf: aufsteigend, absteigend, dann wieder aufsteigend. */
function sortBy(column: string): void {
  if (!definition.value) return;
  const current = definition.value.sort?.[0];
  const dir = current?.column === column && current.dir === 'asc' ? 'desc' : 'asc';
  definition.value = { ...definition.value, sort: [{ column, dir }] };
}

// --- Speichern, löschen, exportieren --------------------------------------------

async function loadReports(): Promise<void> {
  reports.value = await get<SavedReport[]>('/api/saved-reports');
}

async function saveOwn(): Promise<void> {
  if (!definition.value || !selected.value) return;
  saving.value = true;
  try {
    await put<SavedReport>(`/api/saved-reports/${selected.value.id}`, {
      name: name.value.trim() || selected.value.name,
      description: description.value.trim() || undefined,
      definition: definition.value,
    });
    await loadReports();
    toast.success('Auswertung gespeichert.');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Speichern fehlgeschlagen.');
  } finally {
    saving.value = false;
  }
}

function openSaveAs(): void {
  saveName.value = selected.value?.system || !selected.value ? name.value : `${name.value} (Kopie)`;
  saveDescription.value = description.value;
  saveDialog.value = true;
}

async function saveAs(): Promise<void> {
  if (!definition.value || !saveName.value.trim()) return;
  saving.value = true;
  try {
    const created = await post<SavedReport>('/api/saved-reports', {
      name: saveName.value.trim(),
      description: saveDescription.value.trim() || undefined,
      definition: definition.value,
    });
    await loadReports();
    saveDialog.value = false;
    toast.success('Auswertung gespeichert.');
    select(created.id);
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Speichern fehlgeschlagen.');
  } finally {
    saving.value = false;
  }
}

async function remove(): Promise<void> {
  if (!selected.value) return;
  try {
    await del(`/api/saved-reports/${selected.value.id}`);
    confirmDelete.value = false;
    await loadReports();
    toast.success('Auswertung gelöscht.');
    select(systemReports.value[0]?.id ?? 'new');
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Löschen fehlgeschlagen.');
  }
}

function exportCsv(): void {
  if (!result.value) return;
  const blob = new Blob([toCsv(result.value)], { type: 'text/csv;charset=utf-8' });
  const link = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  const file = name.value.trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'auswertung';
  link.href = URL.createObjectURL(blob);
  link.download = `${file}-${stamp}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

// --- Laden -----------------------------------------------------------------------

watch(
  () => route.query.report,
  (value) => {
    if (reports.value.length === 0) return;
    open(typeof value === 'string' && value ? value : (systemReports.value[0]?.id ?? 'new'));
  },
);

onMounted(async () => {
  try {
    const [loadedCatalog] = await Promise.all([get<ReportCatalog>('/api/report-builder/catalog'), loadReports()]);
    catalog.value = loadedCatalog;
    const wanted = route.query.report;
    open(typeof wanted === 'string' && wanted ? wanted : (systemReports.value[0]?.id ?? 'new'));
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Die Auswertungen konnten nicht geladen werden.';
  }
});
</script>

<template>
  <div class="mx-auto max-w-[1600px] px-5 py-6">
    <h1 class="mb-4 text-xl font-semibold">Auswertungen</h1>

    <Alert v-if="error" variant="destructive" class="mb-4">
      <AlertDescription>{{ error }}</AlertDescription>
    </Alert>

    <div class="grid gap-6 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <!-- Liste -->
      <nav class="space-y-4" aria-label="Auswertungen">
        <Button variant="outline" class="w-full justify-start" @click="select('new')">
          <FilePlus2 class="size-4" /> Neue Auswertung
        </Button>

        <div>
          <h2 class="text-muted-foreground mb-1 px-2 text-xs font-medium uppercase">Vorbereitet</h2>
          <ul class="space-y-0.5">
            <li v-for="report in systemReports" :key="report.id">
              <button
                type="button"
                class="hover:bg-muted w-full rounded-md px-2 py-1.5 text-left text-sm"
                :class="report.id === selectedId ? 'bg-muted font-medium' : ''"
                :aria-current="report.id === selectedId ? 'page' : undefined"
                @click="select(report.id)"
              >
                {{ report.name }}
              </button>
            </li>
          </ul>
        </div>

        <div>
          <h2 class="text-muted-foreground mb-1 px-2 text-xs font-medium uppercase">Gespeichert</h2>
          <p v-if="savedReports.length === 0" class="text-muted-foreground px-2 text-sm">
            Noch keine. Eine Auswertung anpassen und „Speichern als“ wählen.
          </p>
          <ul class="space-y-0.5">
            <li v-for="report in savedReports" :key="report.id">
              <button
                type="button"
                class="hover:bg-muted w-full rounded-md px-2 py-1.5 text-left text-sm"
                :class="report.id === selectedId ? 'bg-muted font-medium' : ''"
                :aria-current="report.id === selectedId ? 'page' : undefined"
                @click="select(report.id)"
              >
                <span class="block truncate">{{ report.name }}</span>
                <span class="text-muted-foreground block text-xs">{{ report.createdBy }}</span>
              </button>
            </li>
          </ul>
        </div>
      </nav>

      <!-- Auswertung -->
      <div v-if="definition && catalog" class="min-w-0 space-y-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0 flex-1 space-y-1">
            <Input
              v-if="editable"
              v-model="name"
              class="h-auto border-transparent px-0 text-lg font-semibold shadow-none focus-visible:border-input focus-visible:px-2"
              aria-label="Name der Auswertung"
            />
            <h2 v-else class="text-lg font-semibold">{{ name }}</h2>
            <p v-if="description" class="text-muted-foreground text-sm">{{ description }}</p>
            <p class="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
              <Badge v-if="selected?.system" variant="secondary">vorbereitet</Badge>
              <span v-else-if="selected">von {{ selected.createdBy }}</span>
              <Badge v-if="dirty && selected" variant="outline">geändert</Badge>
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <Button v-if="editable" :disabled="saving || (!dirty && name === selected?.name)" @click="saveOwn">
              <Loader2 v-if="saving" class="size-4 animate-spin" /><Save v-else class="size-4" /> Speichern
            </Button>
            <Button variant="outline" @click="openSaveAs">
              <Copy class="size-4" /> {{ selected ? 'Speichern als …' : 'Speichern …' }}
            </Button>
            <Button variant="outline" :disabled="!result || result.rows.length === 0" @click="exportCsv">
              <Download class="size-4" /> CSV
            </Button>
            <Button v-if="editable" variant="outline" aria-label="Auswertung löschen" @click="confirmDelete = true">
              <Trash2 class="size-4" />
            </Button>
          </div>
        </div>

        <Card>
          <button
            type="button"
            class="flex w-full items-center gap-2 px-6 text-left text-sm font-medium"
            :aria-expanded="showEditor"
            @click="showEditor = !showEditor"
          >
            <ChevronDown v-if="showEditor" class="size-4" />
            <ChevronRight v-else class="size-4" />
            Aufbau: Datenquelle, Spalten, Kennzahlen, Filter
          </button>
          <CardContent v-if="showEditor">
            <ReportEditor v-model="definition" :catalog="catalog" />
          </CardContent>
        </Card>

        <Alert v-if="runError" variant="destructive">
          <AlertDescription>{{ runError }}</AlertDescription>
        </Alert>

        <div v-if="result" class="space-y-2" :class="running ? 'opacity-60 transition-opacity' : ''">
          <p class="text-muted-foreground text-sm">
            {{ detailRows(result).length }} {{ detailRows(result).length === 1 ? 'Zeile' : 'Zeilen' }}
            <template v-if="result.truncated"> — abgeschnitten; mehr Zeilen unter „Höchstens Zeilen“ oder einen Filter.</template>
          </p>
          <ReportResultView :result="result" :definition="definition" @sort="sortBy" />
        </div>
        <div v-else-if="running" class="space-y-2">
          <Skeleton v-for="n in 6" :key="n" class="h-8 w-full" />
        </div>
      </div>

      <div v-else-if="!error" class="space-y-2">
        <Skeleton v-for="n in 6" :key="n" class="h-8 w-full" />
      </div>
    </div>

    <Dialog :open="saveDialog" @update:open="saveDialog = $event">
      <DialogContent class="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Auswertung speichern</DialogTitle>
          <DialogDescription>Gespeicherte Auswertungen sehen alle; ändern und löschen kannst nur du.</DialogDescription>
        </DialogHeader>
        <div class="space-y-4">
          <div class="space-y-1.5">
            <Label for="save-name">Name</Label>
            <Input id="save-name" v-model="saveName" maxlength="120" @keydown.enter="saveAs" />
          </div>
          <div class="space-y-1.5">
            <Label for="save-description">Beschreibung (optional)</Label>
            <Textarea id="save-description" v-model="saveDescription" maxlength="1000" rows="3" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" @click="saveDialog = false">Abbrechen</Button>
          <Button :disabled="saving || !saveName.trim()" @click="saveAs">
            <Loader2 v-if="saving" class="size-4 animate-spin" /> Speichern
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog :open="confirmDelete" @update:open="confirmDelete = $event">
      <DialogContent class="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>„{{ selected?.name }}“ löschen?</DialogTitle>
          <DialogDescription>Die Auswertung verschwindet für alle. Das lässt sich nicht rückgängig machen.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" @click="confirmDelete = false">Abbrechen</Button>
          <Button variant="destructive" @click="remove">Löschen</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
