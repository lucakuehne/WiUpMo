<script setup lang="ts">
import type { InstallJob } from '@/api/types';
import { Badge } from '@/components/ui/badge';
import { RESTART_JOB_STATE_LABELS, RESTART_SKIP_LABELS, restartJobBadgeClass } from '@/format';

/**
 * Was aus dem Neustart nach einer Installation wurde — nur bei Installationen,
 * die ihn mitbestellt haben, und erst, wenn einer nötig war. Der Verweis
 * führt zur Anforderung, dort steht, ob verschoben wurde und von wem.
 */
defineProps<{ job: InstallJob }>();
</script>

<template>
  <div v-if="job.restart" class="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
    <template v-if="job.restart.requestId && job.restart.state">
      <RouterLink
        :to="{ name: 'restarts', query: { request: job.restart.requestId } }"
        class="text-muted-foreground hover:text-foreground hover:underline"
      >
        Neustart
      </RouterLink>
      <Badge variant="outline" :class="restartJobBadgeClass(job.restart.state)">
        {{ RESTART_JOB_STATE_LABELS[job.restart.state] }}
      </Badge>
    </template>
    <span v-else-if="job.restart.skipped" class="text-muted-foreground">
      Kein Neustart angefordert: {{ RESTART_SKIP_LABELS[job.restart.skipped] }}.
    </span>
  </div>
</template>
