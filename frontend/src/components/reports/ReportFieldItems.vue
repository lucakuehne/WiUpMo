<script setup lang="ts">
import { computed } from 'vue';
import type { ReportField } from '@/api/types';
import { SelectGroup, SelectItem, SelectLabel, SelectSeparator } from '@/components/ui/select';

/**
 * Die Felder einer Auswahlliste, nach Gruppe („Gerät“, „Hardware“ …) unter
 * Überschriften. Die Reihenfolge kommt schon geordnet vom Server.
 */
const props = defineProps<{ fields: ReportField[] }>();

const groups = computed(() => {
  const result: { name: string; fields: ReportField[] }[] = [];
  for (const field of props.fields) {
    const name = field.group ?? '';
    const last = result[result.length - 1];
    if (last && last.name === name) last.fields.push(field);
    else result.push({ name, fields: [field] });
  }
  return result;
});
</script>

<template>
  <template v-for="(group, g) in groups" :key="group.name || g">
    <SelectSeparator v-if="g > 0" />
    <SelectGroup>
      <SelectLabel v-if="group.name" class="font-medium">{{ group.name }}</SelectLabel>
      <SelectItem v-for="f in group.fields" :key="f.key" :value="f.key">{{ f.label }}</SelectItem>
    </SelectGroup>
  </template>
</template>
