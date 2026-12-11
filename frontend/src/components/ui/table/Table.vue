<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { cn } from "@/lib/utils"

const props = defineProps<{
  class?: HTMLAttributes["class"]
}>()
</script>

<template>
  <!-- Nur waagrecht scrollen, und nur wenn es nicht anders geht (schmaler
       Bildschirm). Senkrecht scrollt die Seite, nie die Tabelle in sich. -->
  <div data-slot="table-container" class="relative w-full overflow-x-auto overflow-y-hidden">
    <table data-slot="table" :class="cn('w-full caption-bottom text-sm', props.class)">
      <slot />
    </table>
  </div>
</template>
