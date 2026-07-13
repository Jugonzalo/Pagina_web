<script>
  import { onMount, onDestroy } from 'svelte';
  import { getMqttClient } from '$lib/mqtt.js';
  import { mqttStatus } from '$lib/dataSource.js';

  // ============================================================
  // ESTADO DEL VIDEO
  // ============================================================

  const TOPICO_VIDEO = 'robot/camara/video';

  /** URL del último frame recibido (objectURL del Blob JPEG). */
  let urlFrame = '';

  /** Contador de frames para calcular FPS. */
  let fpsActual = 0;
  let _fpsCount = 0;
  let _fpsInterval;

  /** Dimensiones del último frame (se leen del <img> al cargar). */
  let imgWidth = 0;
  let imgHeight = 0;

  /** Referencia al listener para poder quitarlo al destruir. */
  let messageHandler = null;

  // ============================================================
  // SUSCRIPCIÓN DIRECTA AL CLIENTE MQTT
  // ============================================================
  // No usamos subscribeTopic() porque convierte el payload a string,
  // lo cual destruye los bytes JPEG. Usamos getMqttClient() y
  // escuchamos 'message' directamente para recibir el Buffer crudo.

  function iniciarVideo() {
    const cl = getMqttClient();
    if (!cl) return;

    messageHandler = (topic, payload) => {
      if (topic !== TOPICO_VIDEO) return;

      // payload llega como Uint8Array → Blob → objectURL
      const blob = new Blob([payload], { type: 'image/jpeg' });
      const nueva = URL.createObjectURL(blob);

      // Liberar el frame anterior para no filtrar memoria
      if (urlFrame) URL.revokeObjectURL(urlFrame);
      urlFrame = nueva;
      _fpsCount++;
    };

    cl.subscribe(TOPICO_VIDEO, { qos: 0 });
    cl.on('message', messageHandler);
  }

  function detenerVideo() {
    const cl = getMqttClient();
    if (cl && messageHandler) {
      cl.unsubscribe(TOPICO_VIDEO);
      cl.removeListener('message', messageHandler);
      messageHandler = null;
    }
    if (urlFrame) {
      URL.revokeObjectURL(urlFrame);
      urlFrame = '';
    }
  }

  function onImgLoad(e) {
    imgWidth = e.target.naturalWidth;
    imgHeight = e.target.naturalHeight;
  }

  onMount(() => {
    iniciarVideo();

    // Contador de FPS: cada segundo actualizamos y reseteamos
    _fpsInterval = setInterval(() => {
      fpsActual = _fpsCount;
      _fpsCount = 0;
    }, 1000);
  });

  onDestroy(() => {
    detenerVideo();
    if (_fpsInterval) clearInterval(_fpsInterval);
  });

  // Si MQTT se reconecta, re-suscribirse
  $: if ($mqttStatus === 'connected' && !messageHandler) {
    iniciarVideo();
  }
</script>

<!-- ════════════════════════════════════════════════════════════ -->
<!--  MARKUP                                                     -->
<!-- ════════════════════════════════════════════════════════════ -->

<div class="camara-container">

  <!-- Barra de estado -->
  <div class="camara-status-bar">
    <div class="status-left">
      <span class="status-dot {urlFrame ? 'status-dot--live' : ''}"></span>
      <span class="status-label">
        {#if urlFrame}
          EN VIVO
        {:else if $mqttStatus === 'connected'}
          Esperando frames…
        {:else}
          MQTT desconectado
        {/if}
      </span>
    </div>
    <div class="status-right">
      {#if urlFrame}
        <span class="status-meta">{imgWidth}×{imgHeight}</span>
        <span class="status-divider">|</span>
      {/if}
      <span class="status-meta">{fpsActual} fps</span>
      <span class="status-divider">|</span>
      <span class="status-meta status-topic">{TOPICO_VIDEO}</span>
    </div>
  </div>

  <!-- Feed de video -->
  <div class="camara-feed">
    {#if urlFrame}
      <img
        class="camara-img"
        src={urlFrame}
        alt="Feed de cámara del robot"
        on:load={onImgLoad}
      />
    {:else}
      <div class="camara-placeholder">
        <div class="placeholder-icon">◎</div>
        <div class="placeholder-text">
          {#if $mqttStatus !== 'connected'}
            Conecta al broker MQTT para recibir video
          {:else}
            Esperando frames en <code>{TOPICO_VIDEO}</code>
          {/if}
        </div>
        <div class="placeholder-hint">
          Ejecuta <code>python 09_stream_mqtt.py</code> en la Jetson
        </div>
      </div>
    {/if}
  </div>

</div>

<!-- ════════════════════════════════════════════════════════════ -->
<!--  ESTILOS                                                    -->
<!-- ════════════════════════════════════════════════════════════ -->

<style>
  .camara-container {
    display: flex;
    flex-direction: column;
    height: 100%;
    gap: 0;
  }

  /* ── Barra de estado ────────────────────────────────────── */

  .camara-status-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.6rem 1rem;
    background: rgba(255, 255, 255, 0.04);
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
    flex-shrink: 0;
  }

  .status-left {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #555;
    transition: background 0.3s;
  }

  .status-dot--live {
    background: #4ade80;
    box-shadow: 0 0 6px rgba(74, 222, 128, 0.6);
    animation: pulse-dot 1.5s ease-in-out infinite;
  }

  @keyframes pulse-dot {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.5; }
  }

  .status-label {
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--on-surface, #e0e0e0);
  }

  .status-right {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .status-meta {
    font-size: 0.7rem;
    color: rgba(255, 255, 255, 0.45);
    font-family: 'JetBrains Mono', 'Fira Code', monospace;
  }

  .status-topic {
    color: rgba(255, 255, 255, 0.3);
  }

  .status-divider {
    color: rgba(255, 255, 255, 0.15);
    font-size: 0.7rem;
  }

  /* ── Feed de video ──────────────────────────────────────── */

  .camara-feed {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 1rem;
    min-height: 300px;
  }

  .camara-img {
    max-width: 100%;
    max-height: 100%;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    box-shadow: 0 4px 24px rgba(0, 0, 0, 0.4);
    object-fit: contain;
  }

  /* ── Placeholder (sin video) ────────────────────────────── */

  .camara-placeholder {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1rem;
    text-align: center;
    opacity: 0.5;
  }

  .placeholder-icon {
    font-size: 3rem;
    opacity: 0.3;
    animation: pulse-icon 3s ease-in-out infinite;
  }

  @keyframes pulse-icon {
    0%, 100% { opacity: 0.3; transform: scale(1); }
    50% { opacity: 0.5; transform: scale(1.05); }
  }

  .placeholder-text {
    font-size: 0.9rem;
    color: var(--on-surface, #e0e0e0);
    line-height: 1.5;
  }

  .placeholder-text code {
    background: rgba(255, 255, 255, 0.08);
    padding: 0.15em 0.4em;
    border-radius: 4px;
    font-size: 0.85em;
  }

  .placeholder-hint {
    font-size: 0.75rem;
    color: rgba(255, 255, 255, 0.3);
  }

  .placeholder-hint code {
    background: rgba(255, 255, 255, 0.06);
    padding: 0.15em 0.4em;
    border-radius: 4px;
    font-size: 0.9em;
  }
</style>
