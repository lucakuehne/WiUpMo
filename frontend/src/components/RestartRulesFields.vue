<script setup lang="ts">
import { computed } from 'vue';
import type { RestartRules } from '@/api/types';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { durationLabel } from '@/format';

/**
 * Die Felder für die Regeln eines Neustarts: in den Einstellungen für alle
 * Neustarts, im Installationsdialog für einen Lauf. Geändert wird das
 * übergebene, reaktive Objekt selbst, wie bei einem Formular.
 *
 * Der Slot landet im Raster der Zahlenfelder; die Einstellungen setzen dort
 * die Frist für nicht abgeholte Aufträge dazu.
 */
const props = defineProps<{
  rules: RestartRules;
  /** Präfix der Element-IDs, damit Label und Feld auch bei zwei Formularen auf einer Seite passen. */
  idPrefix: string;
  disabled?: boolean;
}>();

/** Die Wahlen zum Verschieben, die angeboten werden — plus bereits gespeicherte, falls andere. */
const choices = computed(() =>
  [...new Set([15, 30, 60, 120, 240, 480, ...props.rules.deferralMinutes])].sort((a, b) => a - b),
);

function toggleDeferral(minutes: number, checked: boolean): void {
  const next = new Set(props.rules.deferralMinutes);
  if (checked) next.add(minutes);
  else next.delete(minutes);
  props.rules.deferralMinutes = [...next].sort((a, b) => a - b);
}

/** „Bis morgen" an oder aus; beim Einschalten gilt 8 Uhr. */
function toggleNextMorning(enabled: boolean): void {
  props.rules.nextMorningHour = enabled ? 8 : null;
}
</script>

<template>
  <div class="space-y-4" :class="disabled ? 'opacity-60' : ''">
    <fieldset class="space-y-1.5" :disabled="disabled">
      <legend class="mb-1.5 text-sm font-medium">Verschieben um</legend>
      <div class="flex flex-wrap gap-x-4 gap-y-1.5">
        <label v-for="minutes in choices" :key="minutes" class="flex items-center gap-2 text-sm">
          <Checkbox
            :model-value="rules.deferralMinutes.includes(minutes)"
            :disabled="disabled"
            @update:model-value="toggleDeferral(minutes, $event === true)"
          />
          {{ durationLabel(minutes) }}
        </label>
      </div>
    </fieldset>

    <div class="flex flex-wrap items-center gap-3">
      <Switch
        :id="`${idPrefix}-morning`"
        :model-value="rules.nextMorningHour !== null"
        :disabled="disabled"
        @update:model-value="toggleNextMorning($event === true)"
      />
      <Label :for="`${idPrefix}-morning`">Bis zum nächsten Morgen um</Label>
      <Input
        v-if="rules.nextMorningHour !== null"
        v-model.number="rules.nextMorningHour"
        type="number"
        min="0"
        max="23"
        class="w-20"
        aria-label="Uhrzeit (Stunde)"
        :disabled="disabled"
      />
      <span v-if="rules.nextMorningHour !== null" class="text-sm">Uhr</span>
    </div>

    <div class="grid gap-4 sm:grid-cols-2">
      <div class="space-y-1.5">
        <Label :for="`${idPrefix}-max`">Höchstens so oft verschieben</Label>
        <Input
          :id="`${idPrefix}-max`"
          v-model.number="rules.maxDeferrals"
          type="number"
          min="0"
          max="10"
          class="w-40"
          :disabled="disabled"
        />
      </div>
      <div class="space-y-1.5">
        <Label :for="`${idPrefix}-deadline`">Spätestens nach (Stunden)</Label>
        <Input
          :id="`${idPrefix}-deadline`"
          v-model.number="rules.deadlineHours"
          type="number"
          min="1"
          max="168"
          class="w-40"
          :disabled="disabled"
        />
      </div>
      <div class="space-y-1.5">
        <Label :for="`${idPrefix}-countdown`">Letzter Countdown (Minuten)</Label>
        <Input
          :id="`${idPrefix}-countdown`"
          v-model.number="rules.countdownMinutes"
          type="number"
          min="1"
          max="60"
          class="w-40"
          :disabled="disabled"
        />
      </div>
      <slot />
    </div>
  </div>
</template>
