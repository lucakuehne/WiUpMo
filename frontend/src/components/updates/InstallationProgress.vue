<script setup lang="ts">
import { computed } from 'vue';
import type { InstallJobPhase } from '@/api/types';
import JobProgress from '@/components/JobProgress.vue';
import { INSTALL_JOB_STATE_LABELS } from '@/format';

/** Der Fortschritt einer Installation, in den Farben der Zustandsabzeichen. */
const props = defineProps<{ states: Record<InstallJobPhase, number> }>();

/**
 * Abgeschlossenes zuerst, dann was auf den Neustart wartet, was läuft und was
 * noch kommt; Verfallenes und Abgebrochenes zuletzt.
 */
const ORDER: InstallJobPhase[] = [
  'done',
  'failed',
  'awaitingReboot',
  'running',
  'delivered',
  'pending',
  'expired',
  'cancelled',
];

const SEGMENT_CLASS: Record<InstallJobPhase, string> = {
  done: 'bg-success',
  failed: 'bg-destructive',
  awaitingReboot: 'bg-success/40',
  running: 'bg-warning',
  delivered: 'bg-chart-4',
  pending: 'bg-chart-1',
  expired: 'bg-muted-foreground/40',
  cancelled: 'bg-muted-foreground/25',
};

const segments = computed(() =>
  ORDER.map((state) => ({
    key: state,
    // Ein Backend vor der Umstellung kennt den Zustand nicht.
    count: props.states[state] ?? 0,
    label: INSTALL_JOB_STATE_LABELS[state],
    class: SEGMENT_CLASS[state],
  })),
);
</script>

<template>
  <JobProgress :segments="segments" />
</template>
