<script setup lang="ts">
import { ArrowDown, ArrowUp } from '@lucide/vue';
import type { ChartData, ChartOptions } from 'chart.js';
import { computed } from 'vue';
import type { ReportDefinition, ReportResult } from '@/api/types';
import ChartCanvas from '@/components/ChartCanvas.vue';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { baseOptions, palette } from '@/chart';
import { columnHeader, formatCell } from '@/report-format';

/**
 * Das Ergebnis einer Auswertung: wahlweise ein Diagramm, darunter die Tabelle.
 *
 * Das Diagramm hat eine Achse. Es zeigt die erste Kennzahl und weitere nur,
 * wenn sie dieselbe Einheit haben — „Anzahl“ und „Median in Tagen“ auf einer
 * Achse liessen sich nicht ablesen. Ein Kreis zeigt nur die erste; mehr als
 * sechs Stücke fallen unter „Übrige“, die Farben reichen nicht weiter.
 */
const props = defineProps<{
  result: ReportResult;
  definition: ReportDefinition;
}>();

const emit = defineEmits<{ sort: [column: string] }>();

const MAX_PIE_SLICES = 6;

const dimensionColumns = computed(() => props.result.columns.filter((c) => !c.measure));
const measureColumns = computed(() => props.result.columns.filter((c) => c.measure && c.type === 'number'));

/** Die Kennzahlen im Diagramm: die erste und alle mit derselben Einheit. */
const chartedMeasures = computed(() => {
  const first = measureColumns.value[0];
  if (!first) return [];
  return props.definition.chart?.type === 'pie'
    ? [first]
    : measureColumns.value.filter((column) => (column.unit ?? '') === (first.unit ?? ''));
});

const showChart = computed(
  () =>
    !!props.definition.chart &&
    dimensionColumns.value.length > 0 &&
    chartedMeasures.value.length > 0 &&
    props.result.rows.length > 0,
);

const indexOf = (key: string): number => props.result.columns.findIndex((c) => c.key === key);

function rowLabel(row: unknown[]): string {
  return dimensionColumns.value.map((column) => formatCell(row[indexOf(column.key)], column)).join(' · ');
}

const chartData = computed<ChartData>(() => {
  const series = palette.value.series;
  const rows = props.result.rows;

  if (props.definition.chart?.type === 'pie') {
    const measure = chartedMeasures.value[0];
    const at = indexOf(measure.key);
    const shown = rows.length > MAX_PIE_SLICES ? rows.slice(0, MAX_PIE_SLICES - 1) : rows;
    const rest = rows.length > MAX_PIE_SLICES ? rows.slice(MAX_PIE_SLICES - 1) : [];
    const labels = [...shown.map(rowLabel), ...(rest.length ? ['Übrige'] : [])];
    const data = [
      ...shown.map((row) => Number(row[at] ?? 0)),
      ...(rest.length ? [rest.reduce((sum, row) => sum + Number(row[at] ?? 0), 0)] : []),
    ];
    return {
      labels,
      datasets: [
        {
          label: measure.label,
          data,
          backgroundColor: labels.map((_, i) => series[i % series.length]),
          borderColor: palette.value.surface,
          borderWidth: 2,
        },
      ],
    };
  }

  return {
    labels: rows.map(rowLabel),
    datasets: chartedMeasures.value.map((measure, i) => ({
      label: measure.label,
      data: rows.map((row) => (row[indexOf(measure.key)] === null ? null : Number(row[indexOf(measure.key)]))),
      backgroundColor: series[i % series.length],
      borderColor: series[i % series.length],
      borderWidth: 2,
      borderRadius: 4,
      // Bei wenigen Gruppen sonst flächige Blöcke statt Balken.
      maxBarThickness: 48,
      pointRadius: 3,
      tension: 0.2,
    })),
  } as ChartData;
});

const chartOptions = computed<ChartOptions>(() => {
  const unit = chartedMeasures.value[0]?.unit;
  const base = baseOptions.value;
  if (props.definition.chart?.type === 'pie') {
    return { ...base, plugins: { ...base.plugins, legend: { ...base.plugins.legend, position: 'right' } } } as ChartOptions;
  }
  return {
    ...base,
    interaction: { mode: 'index', intersect: false },
    scales: {
      x: { ticks: { color: palette.value.muted, autoSkip: true, maxRotation: 45 }, grid: { display: false } },
      y: {
        beginAtZero: true,
        title: { display: !!unit, text: unit ?? '', color: palette.value.muted },
        ticks: { color: palette.value.muted },
        grid: { color: palette.value.grid },
      },
    },
  } as ChartOptions;
});

const chartType = computed(() => (props.definition.chart?.type === 'pie' ? 'doughnut' : (props.definition.chart?.type ?? 'bar')));

/** Die aktuelle Sortierung einer Spalte, für den Pfeil im Kopf. */
function sortOf(key: string): 'asc' | 'desc' | null {
  const sort = props.definition.sort?.[0];
  return sort?.column === key ? sort.dir : null;
}

/** Wo ein Verweis aufs Gerät hingehört: die Spalte mit dem Gerätenamen. */
const linkColumn = computed(() =>
  props.result.deviceIds ? props.result.columns.findIndex((c) => c.field === 'hostname') : -1,
);
</script>

<template>
  <div class="space-y-4">
    <div v-if="showChart" class="rounded-md border p-4">
      <ChartCanvas :type="chartType" :data="chartData" :options="chartOptions" height="22rem" />
      <p v-if="measureColumns.length > chartedMeasures.length" class="text-muted-foreground mt-2 text-xs">
        Im Diagramm nur Kennzahlen mit derselben Einheit wie die erste; alle stehen in der Tabelle.
      </p>
    </div>

    <div class="rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead
              v-for="column in result.columns"
              :key="column.key"
              :class="column.measure || column.type === 'number' ? 'text-right' : ''"
            >
              <button
                type="button"
                class="hover:text-foreground inline-flex items-center gap-1"
                :title="`Nach „${column.label}“ sortieren`"
                @click="emit('sort', column.key)"
              >
                {{ columnHeader(column) }}
                <ArrowUp v-if="sortOf(column.key) === 'asc'" class="size-3.5" />
                <ArrowDown v-else-if="sortOf(column.key) === 'desc'" class="size-3.5" />
              </button>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow v-if="result.rows.length === 0">
            <TableCell :colspan="result.columns.length" class="text-muted-foreground py-8 text-center">
              Keine Daten für diese Auswahl.
            </TableCell>
          </TableRow>
          <TableRow v-for="(row, r) in result.rows" :key="r">
            <TableCell
              v-for="(value, c) in row"
              :key="c"
              :class="[
                result.columns[c].measure || result.columns[c].type === 'number' ? 'tabular text-right' : '',
                result.columns[c].measure ? 'font-medium' : '',
              ]"
            >
              <RouterLink
                v-if="c === linkColumn && result.deviceIds?.[r]"
                :to="{ name: 'device', params: { id: result.deviceIds[r] } }"
                class="hover:underline"
              >
                {{ formatCell(value, result.columns[c]) }}
              </RouterLink>
              <template v-else>{{ formatCell(value, result.columns[c]) }}</template>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  </div>
</template>
