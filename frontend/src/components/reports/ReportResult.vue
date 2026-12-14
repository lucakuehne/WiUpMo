<script setup lang="ts">
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight } from '@lucide/vue';
import type { ChartData, ChartOptions } from 'chart.js';
import { computed, ref } from 'vue';
import type { ReportDefinition, ReportResult } from '@/api/types';
import ChartCanvas from '@/components/ChartCanvas.vue';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { baseOptions, palette } from '@/chart';
import { columnHeader, detailRows, formatCell } from '@/report-format';

/**
 * Das Ergebnis einer Auswertung: wahlweise ein Diagramm, darunter die Tabelle.
 *
 * Das Diagramm hat eine Achse. Es zeigt die erste Kennzahl und weitere nur,
 * wenn sie dieselbe Einheit haben — „Anzahl“ und „Median in Tagen“ auf einer
 * Achse liessen sich nicht ablesen. Ein Kreis zeigt nur die erste; mehr als
 * sechs Stücke fallen unter „Übrige“, die Farben reichen nicht weiter.
 *
 * Mit Gliederung werden die ersten Spalten zu aufklappbaren Ebenen: eine
 * Zeile je Hersteller mit seinen Summen, darunter seine Modelle. Die Summen
 * rechnet der Server; das Diagramm zeigt die Detailzeilen.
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

/** Im Diagramm nur Detailzeilen — Zwischensummen daneben verzerrten die Achse. */
const chartRows = computed(() => detailRows(props.result));

const showChart = computed(
  () =>
    !!props.definition.chart &&
    dimensionColumns.value.length > 0 &&
    chartedMeasures.value.length > 0 &&
    chartRows.value.length > 0,
);

const indexOf = (key: string): number => props.result.columns.findIndex((c) => c.key === key);

function rowLabel(row: unknown[]): string {
  return dimensionColumns.value.map((column) => formatCell(row[indexOf(column.key)], column)).join(' · ');
}

const chartData = computed<ChartData>(() => {
  const series = palette.value.series;
  const rows = chartRows.value;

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

// --- Gliederung -------------------------------------------------------------------

/** Ebenen der Gliederung; 0 = flache Tabelle. */
const depth = computed(() => (props.result.levels ? props.result.hierarchy : 0));
/** Die Spalten, die zur Baumspalte zusammenfallen: die Ebenen und die erste darunter. */
const treeColumns = computed(() => dimensionColumns.value.slice(0, depth.value + 1));
/** Was in der Tabelle als eigene Spalte bleibt. */
const tableColumns = computed(() =>
  depth.value > 0 ? props.result.columns.filter((c) => !treeColumns.value.includes(c)) : props.result.columns,
);

interface TreeNode {
  key: string;
  level: number;
  row: unknown[];
  children: TreeNode[];
}

/** Der Baum aus den Zeilen: Ebene 0 ist die Gesamtsumme, die tiefste die Detailzeilen. */
const tree = computed(() => {
  const levels = props.result.levels;
  const k = depth.value;
  if (!levels || k === 0) return null;
  const n = dimensionColumns.value.length;
  const nodes = new Map<string, TreeNode>();
  const roots: TreeNode[] = [];
  let total: unknown[] | null = null;
  const pathKey = (row: unknown[], length: number): string => JSON.stringify(row.slice(0, length));

  // Der Server liefert die gröberen Ebenen zuerst — Eltern sind also schon da.
  props.result.rows.forEach((row, i) => {
    const level = levels[i];
    if (level === 0) {
      total = row;
      return;
    }
    const own = level === n ? k + 1 : level;
    const node: TreeNode = { key: `${pathKey(row, own)}#${i}`, level: own, row, children: [] };
    if (level < n) nodes.set(pathKey(row, level), node);
    const parent = own > 1 ? nodes.get(pathKey(row, own - 1)) : undefined;
    (parent ? parent.children : roots).push(node);
  });
  return { roots, total: total as unknown[] | null };
});

const expanded = ref(new Set<string>());

/** Aufklappen merkt sich den Pfad, nicht die Zeile — so bleibt es beim Umsortieren offen. */
const pathOf = (node: TreeNode): string => node.key.slice(0, node.key.lastIndexOf('#'));

function toggle(node: TreeNode): void {
  const next = new Set(expanded.value);
  const path = pathOf(node);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  expanded.value = next;
}

function expandAll(open: boolean): void {
  const next = new Set<string>();
  if (open) {
    const walk = (list: TreeNode[]): void =>
      list.forEach((node) => {
        if (node.children.length > 0) next.add(pathOf(node));
        walk(node.children);
      });
    walk(tree.value?.roots ?? []);
  }
  expanded.value = next;
}

/** Die sichtbaren Zeilen in Baumreihenfolge. */
const visibleNodes = computed(() => {
  const list: TreeNode[] = [];
  const walk = (nodes: TreeNode[]): void =>
    nodes.forEach((node) => {
      list.push(node);
      if (expanded.value.has(pathOf(node))) walk(node.children);
    });
  walk(tree.value?.roots ?? []);
  return list;
});

/** Der Wert der Baumspalte in einer Zeile: der Wert ihrer Ebene. */
function treeValue(node: TreeNode): string {
  const column = treeColumns.value[node.level - 1];
  return formatCell(node.row[indexOf(column.key)], column);
}

/** Andere Spalten bleiben in Summenzeilen leer — sie gelten für die Detailzeilen. */
function isGroup(node: TreeNode): boolean {
  return node.level <= depth.value;
}

const cellClass = (column: ReportResult['columns'][number]): string[] => [
  column.measure || column.type === 'number' ? 'tabular text-right' : '',
  column.measure ? 'font-medium' : '',
];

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

    <!-- Gegliedert: Ebenen zum Aufklappen, Summen je Ebene, Gesamt am Ende. -->
    <div v-if="tree" class="space-y-2">
      <div class="flex gap-2">
        <Button variant="outline" size="sm" @click="expandAll(true)">Alle aufklappen</Button>
        <Button variant="outline" size="sm" @click="expandAll(false)">Alle zuklappen</Button>
      </div>
      <div class="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                <span class="inline-flex flex-wrap items-center gap-1">
                  <template v-for="(column, i) in treeColumns" :key="column.key">
                    <span v-if="i > 0" class="text-muted-foreground">›</span>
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
                  </template>
                </span>
              </TableHead>
              <TableHead
                v-for="column in tableColumns"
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
            <TableRow v-if="visibleNodes.length === 0">
              <TableCell :colspan="tableColumns.length + 1" class="text-muted-foreground py-8 text-center">
                Keine Daten für diese Auswahl.
              </TableCell>
            </TableRow>
            <TableRow
              v-for="node in visibleNodes"
              :key="node.key"
              :class="isGroup(node) ? 'bg-muted/40' : ''"
              :data-level="node.level"
            >
              <TableCell class="min-w-48 whitespace-normal break-words">
                <span class="flex items-start gap-1" :style="{ paddingLeft: `${(node.level - 1) * 1.5}rem` }">
                  <button
                    v-if="isGroup(node) && node.children.length > 0"
                    type="button"
                    class="hover:text-foreground text-muted-foreground mt-0.5 shrink-0"
                    :aria-label="expanded.has(pathOf(node)) ? 'Zuklappen' : 'Aufklappen'"
                    :aria-expanded="expanded.has(pathOf(node))"
                    @click="toggle(node)"
                  >
                    <ChevronDown v-if="expanded.has(pathOf(node))" class="size-4" />
                    <ChevronRight v-else class="size-4" />
                  </button>
                  <span v-else class="w-4 shrink-0" />
                  <span :class="isGroup(node) ? 'font-medium' : ''">{{ treeValue(node) }}</span>
                  <span v-if="isGroup(node)" class="text-muted-foreground ml-1 text-xs">({{ node.children.length }})</span>
                </span>
              </TableCell>
              <TableCell v-for="column in tableColumns" :key="column.key" :class="cellClass(column)">
                <template v-if="column.measure || !isGroup(node)">
                  {{ formatCell(node.row[indexOf(column.key)], column) }}
                </template>
              </TableCell>
            </TableRow>
            <TableRow v-if="tree.total" class="border-t-2 font-semibold">
              <TableCell>Gesamt</TableCell>
              <TableCell v-for="column in tableColumns" :key="column.key" :class="cellClass(column)">
                <template v-if="column.measure">{{ formatCell(tree.total[indexOf(column.key)], column) }}</template>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </div>

    <div v-else class="rounded-md border">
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
