<script setup lang="ts">
import { ChevronRight } from '@lucide/vue';
import { ref } from 'vue';
import type { DeviceLogonUser, DeviceSession } from '@/api/types';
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
 * Oben, wer beim letzten Check-in angemeldet war — wie `query user`. Darunter
 * alle Konten, die sich angemeldet haben, zuletzt angemeldete zuerst;
 * aufgeklappt der Verlauf des Kontos.
 *
 * Beides vom Agent ab 0.11.1. Eine Anmeldung ist eine neue Sitzung an der
 * Konsole oder per Remotedesktop; Entsperren und Wiederverbinden zählen nicht.
 */
const props = defineProps<{
  users: DeviceLogonUser[];
  /** Null: Der Agent meldet die Sitzungen noch nicht. */
  sessions: DeviceSession[] | null;
  sessionsReportedAt: string | null;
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

function displayName(user: string): string | null {
  return props.lastLogonDisplayName && props.lastLogonUser?.toLowerCase() === user.toLowerCase()
    ? props.lastLogonDisplayName
    : null;
}

/** Ob das Konto beim letzten Check-in eine Sitzung hatte; über die SID, sonst den Namen. */
function signedIn(user: DeviceLogonUser): boolean {
  return (props.sessions ?? []).some((session) =>
    session.sid ? session.sid === user.sid : session.user.toLowerCase() === user.user.toLowerCase(),
  );
}

/**
 * Leerlauf bis zum Stand des Check-ins, wie `query user`. Nur bei
 * Remotedesktop: An der Konsole führt Windows die letzte Eingabe nicht, der
 * Wert ist veraltet. Vor der Anmeldung kann sie ohnehin nicht liegen.
 */
function idleLabel(session: DeviceSession): string {
  if (!session.lastInputAt || !props.sessionsReportedAt || session.kind !== 'remote') return '—';
  if (session.logonAt && new Date(session.lastInputAt) < new Date(session.logonAt)) return '—';
  const minutes = Math.floor(
    (new Date(props.sessionsReportedAt).getTime() - new Date(session.lastInputAt).getTime()) / 60_000,
  );
  if (minutes < 1) return 'kein';
  if (minutes < 60) return `${minutes} Min.`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} Std. ${minutes % 60} Min.`;
  return `${Math.floor(minutes / (24 * 60))} Tage`;
}
</script>

<template>
  <div class="space-y-6">
    <section aria-labelledby="sessions-title">
      <div class="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="sessions-title" class="font-medium">Aktuell angemeldet</h3>
        <span
          v-if="sessionsReportedAt"
          class="text-muted-foreground text-xs"
          :title="formatDateTime(sessionsReportedAt)"
        >
          Stand vom letzten Check-in, {{ formatRelative(sessionsReportedAt) }}
        </span>
      </div>

      <p v-if="sessions === null" class="text-muted-foreground text-sm">
        Noch nicht gemeldet — erst Agents ab 0.11.1 melden, wer angemeldet ist.
      </p>
      <p v-else-if="sessions.length === 0" class="text-muted-foreground text-sm">Niemand angemeldet.</p>

      <div v-else class="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Benutzer</TableHead>
              <TableHead class="w-44">Sitzung</TableHead>
              <TableHead class="w-44">Status</TableHead>
              <TableHead class="w-56">Angemeldet seit</TableHead>
              <TableHead class="w-32">Leerlauf</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow v-for="session in sessions" :key="session.sessionId">
              <TableCell class="font-medium" :title="session.sid">
                <template v-if="displayName(session.user)">
                  {{ displayName(session.user) }}
                  <span class="text-muted-foreground text-xs font-normal">{{ session.user }}</span>
                </template>
                <template v-else>{{ session.user }}</template>
              </TableCell>
              <TableCell>
                {{ session.kind ? logonKindLabel(session.kind) : '—' }}
                <span class="text-muted-foreground text-xs">· ID {{ session.sessionId }}</span>
              </TableCell>
              <TableCell>
                <span class="flex flex-wrap gap-1">
                  <Badge
                    variant="outline"
                    :class="session.state === 'active' ? 'bg-success/15 text-success border-success/30' : 'text-muted-foreground'"
                  >
                    {{ session.state === 'active' ? 'aktiv' : session.state === 'disconnected' ? 'getrennt' : session.state }}
                  </Badge>
                  <Badge v-if="session.locked" variant="outline" class="text-muted-foreground">gesperrt</Badge>
                </span>
              </TableCell>
              <TableCell :title="session.logonAt ? formatRelative(session.logonAt) : undefined">
                {{ session.logonAt ? formatDateTime(session.logonAt) : '—' }}
              </TableCell>
              <TableCell class="tabular">{{ idleLabel(session) }}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>
    </section>

    <section aria-labelledby="logons-title">
      <h3 id="logons-title" class="mb-1 font-medium">Alle Anmeldungen</h3>
      <p class="text-muted-foreground mb-3 text-sm">
        Jedes Konto, das eine Sitzung begonnen hat — an der Konsole oder per Remotedesktop, ohne
        Entsperren und Wiederverbinden —, zuletzt angemeldete zuerst. Aufgeklappt der Verlauf.
        Aufbewahrt so lange wie die Check-ins.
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
                  <span class="inline-flex flex-wrap items-center gap-2">
                    <template v-if="displayName(user.user)">
                      {{ displayName(user.user) }}
                      <span class="text-muted-foreground text-xs font-normal">{{ user.user }}</span>
                    </template>
                    <template v-else>{{ user.user }}</template>
                    <Badge v-if="signedIn(user)" variant="outline" class="bg-success/15 text-success border-success/30">
                      angemeldet
                    </Badge>
                  </span>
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
    </section>
  </div>
</template>
