<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { ref } from 'vue';
import type { DeviceLogonUser } from '@/api/types';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { LOGON_KIND_HINTS, formatDateTime, formatRelative, logonKindLabel } from '@/format';

/**
 * Wer sich am Gerät angemeldet hat, ein Konto je Zeile, zuletzt angemeldete
 * zuerst; aufgeklappt der Verlauf des Kontos. Gemeldet vom Agent ab 0.11.0
 * aus dem Sicherheitsprotokoll — Anmeldungen an der Konsole und per
 * Remotedesktop, kein Entsperren.
 */
const props = defineProps<{
  users: DeviceLogonUser[];
  /** Der Anzeigename aus dem Anmeldebildschirm gehört zum zuletzt angemeldeten Konto. */
  lastLogonUser: string | null;
  lastLogonDisplayName: string | null;
}>();

const expanded = ref(new Set<string>());

function toggle(sid: string): void {
  const next = new Set(expanded.value);
  if (!next.delete(sid)) next.add(sid);
  expanded.value = next;
}

function displayName(user: DeviceLogonUser): string | null {
  return props.lastLogonDisplayName && props.lastLogonUser?.toLowerCase() === user.user.toLowerCase()
    ? props.lastLogonDisplayName
    : null;
}
</script>

<template>
  <div>
    <p class="text-muted-foreground mb-3 text-sm">
      Alle Konten, die sich angemeldet haben — an der Konsole oder per Remotedesktop, ohne
      Entsperren —, zuletzt angemeldete zuerst. Aufgeklappt der Verlauf. Gemeldet von Agents ab
      0.11.0; aufbewahrt so lange wie die Check-ins.
    </p>

    <div class="rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead class="w-10" />
            <TableHead>Konto</TableHead>
            <TableHead class="w-56">Letzte Anmeldung</TableHead>
            <TableHead class="w-44">Art</TableHead>
            <TableHead class="w-32 text-right">Anmeldungen</TableHead>
          </TableRow>
        </TableHeader>

        <TableBody>
          <TableRow v-if="users.length === 0">
            <TableCell :colspan="5" class="text-muted-foreground py-8 text-center">
              Noch keine Anmeldungen gemeldet.
            </TableCell>
          </TableRow>

          <template v-for="user in users" :key="user.sid">
            <TableRow class="cursor-pointer" :aria-expanded="expanded.has(user.sid)" @click="toggle(user.sid)">
              <TableCell>
                <ChevronRight
                  class="text-muted-foreground size-4 transition-transform"
                  :class="expanded.has(user.sid) ? 'rotate-90' : ''"
                />
              </TableCell>
              <TableCell class="font-medium" :title="user.sid">
                <template v-if="displayName(user)">
                  {{ displayName(user) }}
                  <span class="text-muted-foreground text-xs font-normal">{{ user.user }}</span>
                </template>
                <template v-else>{{ user.user }}</template>
              </TableCell>
              <TableCell :title="formatDateTime(user.lastLogonAt)">
                {{ formatRelative(user.lastLogonAt) }}
              </TableCell>
              <TableCell>
                <Badge variant="outline" :title="LOGON_KIND_HINTS[user.lastKind]">
                  {{ logonKindLabel(user.lastKind) }}
                </Badge>
              </TableCell>
              <TableCell class="tabular text-right">{{ user.logons }}</TableCell>
            </TableRow>

            <TableRow v-if="expanded.has(user.sid)" class="bg-muted/30 hover:bg-muted/30">
              <TableCell />
              <TableCell :colspan="4" class="py-2">
                <!-- Untereinander, neueste oben: liest sich wie ein Protokoll. -->
                <ul class="space-y-1 text-sm">
                  <li v-for="logon in user.history" :key="logon.at" class="flex items-center gap-3">
                    <span class="tabular w-32 shrink-0">{{ formatDateTime(logon.at) }}</span>
                    <span class="text-muted-foreground text-xs" :title="LOGON_KIND_HINTS[logon.kind]">
                      {{ logonKindLabel(logon.kind) }}
                    </span>
                  </li>
                </ul>
                <p v-if="user.logons > user.history.length" class="text-muted-foreground mt-2 text-xs">
                  Die jüngsten {{ user.history.length }} von {{ user.logons }} Anmeldungen.
                </p>
              </TableCell>
            </TableRow>
          </template>
        </TableBody>
      </Table>
    </div>
  </div>
</template>
