<script setup lang="ts">
import { ArrowDown, ArrowUp, Plus, X } from '@lucide/vue';
import { computed } from 'vue';
import type {
  ReportAggregate,
  ReportBucket,
  ReportCatalog,
  ReportChartType,
  ReportDefinition,
  ReportField,
  ReportFilter,
  ReportFilterOp,
} from '@/api/types';
import MultiSelectFilter from '@/components/MultiSelectFilter.vue';
import ReportFieldItems from '@/components/reports/ReportFieldItems.vue';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AGGREGATE_LABELS,
  BUCKET_LABELS,
  CHART_LABELS,
  FILTER_OP_LABELS,
  SETTING_LABELS,
  VALUELESS_OPS,
} from '@/report-format';

/**
 * Der Aufbau einer Auswertung: Datenquelle, Spalten, Kennzahlen, Filter und
 * Darstellung. Jede Änderung geht als neue Beschreibung hinaus; ausgeführt
 * wird ausserhalb.
 *
 * Spalten ohne Kennzahlen ergeben eine Liste. Mit Kennzahlen werden die
 * Spalten zur Gruppierung — eine Zeile je Kombination.
 */
const props = defineProps<{
  modelValue: ReportDefinition;
  catalog: ReportCatalog;
}>();

const emit = defineEmits<{ 'update:modelValue': [ReportDefinition] }>();

const source = computed(() => props.catalog.sources.find((s) => s.key === props.modelValue.source));
const fields = computed(() => source.value?.fields ?? []);
const fieldOf = (key: string | undefined): ReportField | undefined => fields.value.find((f) => f.key === key);

/** Ändert eine Kopie und gibt sie hinaus — die Beschreibung des Aufrufers bleibt unberührt. */
function change(mutate: (draft: ReportDefinition) => void): void {
  const draft = JSON.parse(JSON.stringify(props.modelValue)) as ReportDefinition;
  mutate(draft);
  // Eine Sortierung auf eine Spalte, die es nicht mehr gibt, fällt weg.
  draft.sort = (draft.sort ?? []).filter((s) => {
    const index = Number(s.column.slice(1));
    return s.column.startsWith('d') ? index < draft.dimensions.length : index < draft.measures.length;
  });
  if (draft.measures.length === 0 || draft.dimensions.length === 0) draft.chart = null;
  // Eine Gliederung braucht Kennzahlen und lässt mindestens eine Spalte für die Zeilen.
  const maxHierarchy = draft.measures.length > 0 ? Math.max(draft.dimensions.length - 1, 0) : 0;
  if (draft.hierarchy && draft.hierarchy > maxHierarchy) draft.hierarchy = maxHierarchy;
  if (!draft.hierarchy) delete draft.hierarchy;
  emit('update:modelValue', draft);
}

function setSource(key: unknown): void {
  const next = props.catalog.sources.find((s) => s.key === key);
  if (!next) return;
  change((d) => {
    d.source = next.key;
    d.dimensions = [{ field: next.fields[0].key }];
    d.measures = [];
    d.filters = [];
    d.sort = [];
  });
}

// --- Spalten ---------------------------------------------------------------------

function addDimension(key: unknown): void {
  if (typeof key === 'string' && key) change((d) => d.dimensions.push({ field: key }));
}

function moveDimension(index: number, by: number): void {
  change((d) => {
    const [item] = d.dimensions.splice(index, 1);
    d.dimensions.splice(index + by, 0, item);
    d.sort = [];
  });
}

function setBucket(index: number, value: unknown): void {
  change((d) => {
    d.dimensions[index].bucket = value === 'exact' ? undefined : (value as ReportBucket);
  });
}

// --- Kennzahlen -----------------------------------------------------------------

const AGGREGATES = Object.keys(AGGREGATE_LABELS) as ReportAggregate[];

/** Felder, für die eine Kennzahl taugt. */
function fieldsFor(aggregate: ReportAggregate): ReportField[] {
  const types = props.catalog.aggregateTypes[aggregate] ?? [];
  return fields.value.filter((f) => types.includes(f.type));
}

function setAggregate(index: number, value: unknown): void {
  const aggregate = value as ReportAggregate;
  change((d) => {
    const measure = d.measures[index];
    measure.aggregate = aggregate;
    delete measure.label;
    if (aggregate === 'count') {
      delete measure.field;
    } else if (!fieldsFor(aggregate).some((f) => f.key === measure.field)) {
      measure.field = fieldsFor(aggregate)[0]?.key;
    }
  });
}

// --- Filter ----------------------------------------------------------------------

function opsFor(field: ReportField | undefined): ReportFilterOp[] {
  return field ? (props.catalog.filterOps[field.type] ?? []) : [];
}

function defaultValue(field: ReportField, op: ReportFilterOp): ReportFilter['value'] {
  if (VALUELESS_OPS.includes(op)) return undefined;
  if (op === 'in' || op === 'notIn') return field.options ? [] : '';
  if (op === 'withinDays' || op === 'olderThanDays') return 30;
  return '';
}

function addFilter(key: unknown): void {
  const field = fieldOf(String(key));
  if (!field) return;
  const op = opsFor(field)[0];
  change((d) => d.filters.push({ field: field.key, op, value: defaultValue(field, op) }));
}

function setFilterField(index: number, key: unknown): void {
  const field = fieldOf(String(key));
  if (!field) return;
  const op = opsFor(field)[0];
  change((d) => {
    d.filters[index] = { field: field.key, op, value: defaultValue(field, op) };
  });
}

function setFilterOp(index: number, value: unknown): void {
  const op = value as ReportFilterOp;
  change((d) => {
    const filter = d.filters[index];
    const field = fieldOf(filter.field);
    const listBefore = filter.op === 'in' || filter.op === 'notIn';
    const listAfter = op === 'in' || op === 'notIn';
    filter.op = op;
    if (field && (VALUELESS_OPS.includes(op) || listBefore !== listAfter || filter.value === undefined)) {
      filter.value = defaultValue(field, op);
    }
  });
}

function setFilterValue(index: number, value: ReportFilter['value']): void {
  change((d) => {
    d.filters[index].value = value;
  });
}

/** Ein Filter, der einen Schwellwert aus den Einstellungen benutzt. */
function settingOf(filter: ReportFilter): keyof typeof SETTING_LABELS | null {
  const value = filter.value;
  return value && typeof value === 'object' && !Array.isArray(value) && 'setting' in value ? value.setting : null;
}

function asNumber(text: string | number): number | '' {
  const value = Number(text);
  return String(text).trim() === '' || Number.isNaN(value) ? '' : value;
}

/** Freitext-Liste, durch Komma getrennt. */
function listText(value: ReportFilter['value']): string {
  return Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : '';
}

// --- Darstellung -----------------------------------------------------------------

const canChart = computed(() => props.modelValue.measures.length > 0 && props.modelValue.dimensions.length > 0);

function setChart(value: unknown): void {
  change((d) => {
    d.chart = value === 'none' ? null : { type: value as ReportChartType };
  });
}

/** Die möglichen Gliederungen: nach der ersten Spalte, nach den ersten beiden … */
const hierarchyOptions = computed(() => {
  if (props.modelValue.measures.length === 0) return [];
  const labels = props.modelValue.dimensions.map((d) => fieldOf(d.field)?.label ?? d.field);
  return labels.slice(0, -1).map((_, i) => ({ value: String(i + 1), label: `Nach ${labels.slice(0, i + 1).join(' › ')}` }));
});

function setHierarchy(value: unknown): void {
  change((d) => {
    d.hierarchy = Number(value) || undefined;
  });
}

function setLimit(value: string | number): void {
  const limit = asNumber(value);
  change((d) => {
    d.limit = limit === '' ? undefined : Math.min(Math.max(Math.trunc(limit), 1), 10000);
  });
}
</script>

<template>
  <div class="grid gap-6 lg:grid-cols-2">
    <!-- Datenquelle -->
    <section class="space-y-2">
      <Label for="report-source">Datenquelle</Label>
      <Select :model-value="modelValue.source" @update:model-value="setSource">
        <SelectTrigger id="report-source" class="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem v-for="s in catalog.sources" :key="s.key" :value="s.key">{{ s.label }}</SelectItem>
        </SelectContent>
      </Select>
      <p class="text-muted-foreground text-xs">{{ source?.description }}</p>
    </section>

    <!-- Darstellung -->
    <section class="grid grid-cols-2 gap-3">
      <div class="col-span-2 space-y-2">
        <Label for="report-hierarchy">Gliederung</Label>
        <Select
          :model-value="String(modelValue.hierarchy ?? 0)"
          :disabled="hierarchyOptions.length === 0"
          @update:model-value="setHierarchy"
        >
          <SelectTrigger id="report-hierarchy" class="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="0">Keine — alle Zeilen flach</SelectItem>
            <SelectItem v-for="o in hierarchyOptions" :key="o.value" :value="o.value">{{ o.label }}</SelectItem>
          </SelectContent>
        </Select>
        <p class="text-muted-foreground text-xs">
          <template v-if="hierarchyOptions.length === 0">Braucht eine Kennzahl und mindestens zwei Spalten.</template>
          <template v-else>
            Aufklappbare Ebenen mit Zwischensummen; die übrigen Spalten bleiben darunter flach.
          </template>
        </p>
      </div>
      <div class="space-y-2">
        <Label for="report-chart">Diagramm</Label>
        <Select
          :model-value="modelValue.chart?.type ?? 'none'"
          :disabled="!canChart"
          @update:model-value="setChart"
        >
          <SelectTrigger id="report-chart" class="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Keines</SelectItem>
            <SelectItem v-for="(label, type) in CHART_LABELS" :key="type" :value="type">{{ label }}</SelectItem>
          </SelectContent>
        </Select>
        <p v-if="!canChart" class="text-muted-foreground text-xs">Braucht eine Spalte und eine Kennzahl.</p>
      </div>
      <div class="space-y-2">
        <Label for="report-limit">Höchstens Zeilen</Label>
        <Input
          id="report-limit"
          type="number"
          min="1"
          max="10000"
          placeholder="1000"
          :model-value="modelValue.limit ?? ''"
          @update:model-value="setLimit"
        />
      </div>
    </section>

    <!-- Spalten -->
    <section class="space-y-2">
      <div>
        <h3 class="text-sm font-medium">Spalten</h3>
        <p class="text-muted-foreground text-xs">
          <template v-if="modelValue.measures.length > 0">Gruppiert nach diesen Spalten — eine Zeile je Kombination.</template>
          <template v-else>Ohne Kennzahl eine Zeile je {{ source?.rowLabel ?? 'Datensatz' }}.</template>
        </p>
      </div>
      <div v-for="(dimension, i) in modelValue.dimensions" :key="i" class="flex items-center gap-2">
        <Select
          :model-value="dimension.field"
          @update:model-value="(v) => change((d) => { d.dimensions[i] = { field: String(v) }; })"
        >
          <SelectTrigger class="min-w-0 flex-1" :aria-label="`Spalte ${i + 1}`"><SelectValue /></SelectTrigger>
          <SelectContent>
            <ReportFieldItems :fields="fields" />
          </SelectContent>
        </Select>
        <Select
          v-if="fieldOf(dimension.field)?.type === 'date'"
          :model-value="dimension.bucket ?? 'exact'"
          @update:model-value="(v) => setBucket(i, v)"
        >
          <SelectTrigger class="w-32" aria-label="Zeitstufe"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="exact">genau</SelectItem>
            <SelectItem v-for="(label, bucket) in BUCKET_LABELS" :key="bucket" :value="bucket">{{ label }}</SelectItem>
          </SelectContent>
        </Select>
        <Button variant="ghost" size="icon" :disabled="i === 0" aria-label="Nach oben" @click="moveDimension(i, -1)">
          <ArrowUp class="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          :disabled="i === modelValue.dimensions.length - 1"
          aria-label="Nach unten"
          @click="moveDimension(i, 1)"
        >
          <ArrowDown class="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Spalte entfernen"
          @click="change((d) => { d.dimensions.splice(i, 1); d.sort = []; })"
        >
          <X class="size-4" />
        </Button>
      </div>
      <Select :model-value="''" @update:model-value="addDimension">
        <SelectTrigger class="w-full border-dashed" aria-label="Spalte hinzufügen">
          <span class="text-muted-foreground flex items-center gap-1.5"><Plus class="size-4" /> Spalte hinzufügen</span>
        </SelectTrigger>
        <SelectContent>
          <ReportFieldItems :fields="fields" />
        </SelectContent>
      </Select>
    </section>

    <!-- Kennzahlen -->
    <section class="space-y-2">
      <div>
        <h3 class="text-sm font-medium">Kennzahlen</h3>
        <p class="text-muted-foreground text-xs">Anzahl, Summe, Durchschnitt, Median … über die gruppierten Zeilen.</p>
      </div>
      <div v-for="(measure, i) in modelValue.measures" :key="i" class="flex items-center gap-2">
        <Select :model-value="measure.aggregate" @update:model-value="(v) => setAggregate(i, v)">
          <SelectTrigger class="w-44" :aria-label="`Kennzahl ${i + 1}`"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="a in AGGREGATES" :key="a" :value="a" :disabled="a !== 'count' && fieldsFor(a).length === 0">
              {{ AGGREGATE_LABELS[a] }}
            </SelectItem>
          </SelectContent>
        </Select>
        <Select
          v-if="measure.aggregate !== 'count'"
          :model-value="measure.field ?? ''"
          @update:model-value="(v) => change((d) => { d.measures[i].field = String(v); delete d.measures[i].label; })"
        >
          <SelectTrigger class="min-w-0 flex-1" aria-label="Feld der Kennzahl"><SelectValue placeholder="Feld" /></SelectTrigger>
          <SelectContent>
            <ReportFieldItems :fields="fieldsFor(measure.aggregate)" />
          </SelectContent>
        </Select>
        <span v-else class="text-muted-foreground flex-1 text-sm">{{ source?.rowLabel }}</span>
        <Button variant="ghost" size="icon" aria-label="Kennzahl entfernen" @click="change((d) => d.measures.splice(i, 1))">
          <X class="size-4" />
        </Button>
      </div>
      <Button variant="outline" class="w-full border-dashed" @click="change((d) => d.measures.push({ aggregate: 'count' }))">
        <Plus class="size-4" /> Kennzahl hinzufügen
      </Button>
    </section>

    <!-- Filter -->
    <section class="space-y-2 lg:col-span-2">
      <div>
        <h3 class="text-sm font-medium">Filter</h3>
        <p class="text-muted-foreground text-xs">Alle Bedingungen müssen zutreffen.</p>
      </div>
      <div
        v-for="(filter, i) in modelValue.filters"
        :key="i"
        class="flex flex-wrap items-center gap-2"
      >
        <Select :model-value="filter.field" @update:model-value="(v) => setFilterField(i, v)">
          <SelectTrigger class="w-56" :aria-label="`Filter ${i + 1}`"><SelectValue /></SelectTrigger>
          <SelectContent>
            <ReportFieldItems :fields="fields" />
          </SelectContent>
        </Select>
        <Select :model-value="filter.op" @update:model-value="(v) => setFilterOp(i, v)">
          <SelectTrigger class="w-52" aria-label="Bedingung"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem v-for="op in opsFor(fieldOf(filter.field))" :key="op" :value="op">{{ FILTER_OP_LABELS[op] }}</SelectItem>
          </SelectContent>
        </Select>

        <template v-if="!VALUELESS_OPS.includes(filter.op)">
          <!-- Schwellwert aus den Einstellungen: bleibt mit ihnen in Takt, bis man eine Zahl einträgt. -->
          <span v-if="settingOf(filter)" class="flex items-center gap-2">
            <Badge variant="outline">
              {{ SETTING_LABELS[settingOf(filter)!] }} ({{ catalog.settings[settingOf(filter)!] }})
            </Badge>
            <Button variant="ghost" size="sm" @click="setFilterValue(i, catalog.settings[settingOf(filter)!])">
              Eigene Zahl
            </Button>
          </span>
          <MultiSelectFilter
            v-else-if="fieldOf(filter.field)?.options && (filter.op === 'in' || filter.op === 'notIn')"
            class="w-64"
            placeholder="Werte wählen"
            :options="fieldOf(filter.field)!.options!"
            :model-value="Array.isArray(filter.value) ? filter.value : []"
            @update:model-value="(v) => setFilterValue(i, v)"
          />
          <Select
            v-else-if="fieldOf(filter.field)?.options"
            :model-value="typeof filter.value === 'string' ? filter.value : ''"
            @update:model-value="(v) => setFilterValue(i, String(v))"
          >
            <SelectTrigger class="w-64" aria-label="Wert"><SelectValue placeholder="Wert" /></SelectTrigger>
            <SelectContent>
              <SelectItem v-for="o in fieldOf(filter.field)!.options" :key="o.value" :value="o.value">{{ o.label }}</SelectItem>
            </SelectContent>
          </Select>
          <Input
            v-else-if="filter.op === 'before' || filter.op === 'after'"
            type="date"
            class="w-44"
            aria-label="Datum"
            :model-value="typeof filter.value === 'string' ? filter.value : ''"
            @update:model-value="(v) => setFilterValue(i, String(v))"
          />
          <Input
            v-else-if="fieldOf(filter.field)?.type === 'number' || filter.op === 'withinDays' || filter.op === 'olderThanDays'"
            type="number"
            class="w-32"
            aria-label="Zahl"
            :model-value="typeof filter.value === 'number' ? filter.value : ''"
            @update:model-value="(v) => setFilterValue(i, asNumber(v) === '' ? '' : (asNumber(v) as number))"
          />
          <Input
            v-else-if="filter.op === 'in' || filter.op === 'notIn'"
            class="w-64"
            aria-label="Werte, durch Komma getrennt"
            placeholder="Werte, durch Komma getrennt"
            :model-value="listText(filter.value)"
            @update:model-value="(v) => setFilterValue(i, String(v).split(',').map((t) => t.trim()).filter(Boolean))"
          />
          <Input
            v-else
            class="w-64"
            aria-label="Wert"
            :model-value="typeof filter.value === 'string' ? filter.value : ''"
            @update:model-value="(v) => setFilterValue(i, String(v))"
          />
          <span v-if="fieldOf(filter.field)?.unit && fieldOf(filter.field)?.type === 'number'" class="text-muted-foreground text-sm">
            {{ fieldOf(filter.field)!.unit }}
          </span>
        </template>

        <Button variant="ghost" size="icon" aria-label="Filter entfernen" @click="change((d) => d.filters.splice(i, 1))">
          <X class="size-4" />
        </Button>
      </div>
      <Select :model-value="''" @update:model-value="addFilter">
        <SelectTrigger class="w-full border-dashed sm:w-72" aria-label="Filter hinzufügen">
          <span class="text-muted-foreground flex items-center gap-1.5"><Plus class="size-4" /> Filter hinzufügen</span>
        </SelectTrigger>
        <SelectContent>
          <ReportFieldItems :fields="fields" />
        </SelectContent>
      </Select>
    </section>
  </div>
</template>
