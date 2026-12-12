<script setup lang="ts">
import { ref } from 'vue'
import Crab from './Crab.vue'

const paused = ref(false)
</script>

<template>
  <div class="coast" aria-hidden="true" :class="{ paused }">
    <div class="stars" />
    <div class="cloud high" />
    <div class="cloud low" />
    <div class="cloud west" />
    <div class="landscape">
      <div class="cloud bank" />
      <div class="cloud east" />
      <svg class="gulls" viewBox="0 0 68 32" fill="currentColor" shape-rendering="crispEdges">
        <path id="gull" d="M0 0h5v2h3v2h2V2h3V0h5v2h-4v2h-3v2H7V4H4V2H0z"/>
        <use href="#gull" x="34" y="17"/>
        <use href="#gull" transform="translate(13 24) scale(.65)"/>
      </svg>
      <div class="shore" />
      <div class="glints" />
      <Crab class="crab" />
    </div>
  </div>
  <button class="motion" type="button" :aria-label="paused ? 'Play animations' : 'Pause animations'"
    :title="paused ? 'Play animations' : 'Pause animations'" @click="paused = !paused">
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path v-if="paused" d="M4 2v12l10-6z" />
      <path v-else d="M3 2h4v12H3zm6 0h4v12H9z" />
    </svg>
  </button>
</template>

<style scoped>
.coast {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: linear-gradient(#8ad3ff, #b4e7ff 40%, #fffae1 79%);
  pointer-events: none;
  z-index: -1;
}
.dark .coast { background: linear-gradient(#121e43, #293e72 48%, #c5829a 80%); }
.landscape, .shore {
  position: absolute;
  bottom: 0;
  left: 50%;
  transform: translateX(-50%);
  width: max(1120px, 100%);
  aspect-ratio: 540 / 136;
  max-height: 450px;
}
.shore {
  background: url(./day.png) center bottom / 100% 100% no-repeat;
  image-rendering: pixelated;
}
.dark .shore { background-image: url(./night.png); }
.crab {
  position: absolute;
  bottom: 38%;
  left: 72%;
  transform: translateX(-50%);
  height: 101%;
  overflow: visible;
}
.cloud {
  background: url(./cloud0.png) center / contain no-repeat;
  position: absolute;
  aspect-ratio: 156 / 60;
  width: 27%;
  image-rendering: pixelated;
  animation: drift 20s ease-in-out infinite alternate;
}
.high { top: 13%; right: -4%; }
.low { width: 13%; top: 19%; right: 37%; background-image: url(./cloud1.png); animation-delay: -12s; }
.west { left: -15%; bottom: 42%; width: 20%; animation-delay: -5s; }
.bank { bottom: 45%; left: 27%; background-image: url(./cloud2.png); }
.east { right: -5%; bottom: 50%; background-image: url(./cloud1.png); animation-delay: -14s; }
.dark .cloud { opacity: .17; }
.gulls {
  position: absolute;
  bottom: 84%;
  left: 51%;
  width: 10%;
  color: #37648a;
  animation: soar 10s ease-in-out infinite alternate;
}
.dark .gulls { color: #ffdfbe; }
.stars, .glints {
  position: absolute;
  width: 3px;
  height: 3px;
  color: white;
  animation: shimmer 3s steps(3) infinite;
}
.glints {
  top: 66%;
  left: 24%;
  box-shadow: 4px 0, -4px 0, 0 4px, 0 -4px, 6vw 4vw, 8vw 2vw, 10vw 6vw,
    15vw 2vw, 20vw 3vw, 20vw calc(3vw - 4px), 20vw calc(3vw + 4px),
    calc(20vw - 4px) 3vw, calc(20vw + 4px) 3vw, -5vw 4vw, -11vw 1vw;
}
.stars { display: none; }
.dark .stars {
  display: block;
  left: 50%;
  top: 22%;
  box-shadow: -47vw 8vh, -20vw -3vh, -43vw -5vh, -38vw 29vh, -10vw -4vh, 5vw 0,
    17vw -1vh, 21vw 17vh, 24vw -2vh, 32vw 5vh, 39vw -3vh, 45vw 19vh, 30vw 15vh,
    13vw 24vh, 9vw 16vh, -5vw 15vh, 2vw -6vh, 16vw -4vh, 48vw 1vh;
}
.motion {
  position: absolute;
  bottom: 16px;
  right: 20px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  background: #14203fc9;
  color: white;
  border: 1px solid #ffffff7a;
  border-radius: 8px;
}
.motion:hover { background: #14203f; }
@keyframes drift { to { transform: translateX(16%); } }
@keyframes shimmer { 50% { opacity: .15; } }
@keyframes soar { to { transform: translate(22%, -24%); } }
.paused :deep(*) { animation-play-state: paused; }
@media (prefers-reduced-motion: reduce) {
  .coast :deep(*) { animation: none; }
  .motion { display: none; }
}
@media (max-width: 959px) {
  .landscape, .shore { width: 980px; }
  .crab { left: 70%; height: 96%; }
  .gulls { bottom: 86%; left: 53%; width: 8%; }
}
@media (max-width: 759px) {
  .landscape, .shore { width: 900px; }
  .landscape { left: max(50% - 150px, 100% - 450px); }
  .crab { left: 70%; height: 96%; }
  .gulls { left: 48%; bottom: 88%; }
  .high { top: 19%; width: 40%; right: -23%; }
  .west { width: 42%; left: -29%; bottom: 53%; }
  .low { display: none; }
  .motion { bottom: 10px; right: 12px; }
}
@media (max-width: 370px) {
  .landscape { left: calc(50% - 172px); }
}
</style>
