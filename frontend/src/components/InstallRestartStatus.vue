<script setup lang="ts">
import type { InstallJob } from '@/api/types';
import { RESTART_JOB_STATE_LABELS, RESTART_SKIP_LABELS } from '@/format';

/**
 * Was aus dem Neustart nach einer Installation wurde, als Zusatz unter dem
 * Zustand des Auftrags — der Zustand selbst sagt schon „wartet auf Neustart“.
 * Nur bei Installationen, die ihn mitbestellt haben, und erst, wenn einer
 * nötig war. Der Verweis führt zur Anforderung, dort steht, ob verschoben
 * wurde und von wem.
 */
defineProps<{ job: InstallJob }>();
</script>

<template>
  <div v-if="job.restart" class="mt-1 text-xs">
    <RouterLink
      v-if="job.restart.requestId && job.restart.state"
      :to="{ name: 'restarts', query: { request: job.restart.requestId } }"
      class="text-muted-foreground hover:text-foreground hover:underline"
    >
      Neustart: {{ RESTART_JOB_STATE_LABELS[job.restart.state] }}
    </RouterLink>
    <span v-else-if="job.restart.skipped" class="text-muted-foreground">
      Kein Neustart angefordert: {{ RESTART_SKIP_LABELS[job.restart.skipped] }}.
    </span>
  </div>
</template>
