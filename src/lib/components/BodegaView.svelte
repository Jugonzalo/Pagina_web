<script>
  import { onDestroy } from 'svelte';
  import { mqttTopics } from '$lib/mqtt.js';

  /** @type {any} */
  export let robotMapPos;
  /** @type {any} */
  export let telemetry = { posX: 0, posY: 0 };
  /** @type {(paths: {firebase: string, mqtt: string}, value: string|number) => void} */
  export let writeValue;

  // Track the last selected node for visual feedback
  let selectedNode = '';

  // ── MISSION QUEUE (FIFO) ──────────────────────────────────────
  /**
   * @typedef {{
   *   id: number,
   *   targetNode: string,
   *   startTime: number,
   *   elapsedSeconds: number,
   *   completed: boolean,
   *   intervalId: ReturnType<typeof setInterval> | null
   * }} Mission
   */

  /** @type {Mission[]} */
  let missionQueue = [];
  let missionCounter = 0;

  /**
   * Creates a new mission and starts its timer.
   * @param {string} nodeLabel
   */
  function createMission(nodeLabel) {
    missionCounter++;
    const now = Date.now();

    /** @type {Mission} */
    const mission = {
      id: missionCounter,
      targetNode: nodeLabel,
      startTime: now,
      elapsedSeconds: 0,
      completed: false,
      intervalId: null,
    };

    // Start a 1-second interval timer for this mission
    mission.intervalId = setInterval(() => {
      const idx = missionQueue.findIndex(m => m.id === mission.id);
      if (idx !== -1 && !missionQueue[idx].completed) {
        missionQueue[idx].elapsedSeconds = Math.floor((Date.now() - missionQueue[idx].startTime) / 1000);
        missionQueue = missionQueue; // trigger Svelte reactivity
      }
    }, 1000);

    missionQueue = [...missionQueue, mission];
  }

  /**
   * Marks a mission as completed and stops its timer.
   * @param {number} missionId
   */
  function completeMission(missionId) {
    const idx = missionQueue.findIndex(m => m.id === missionId);
    if (idx !== -1 && !missionQueue[idx].completed) {
      missionQueue[idx].completed = true;
      missionQueue[idx].elapsedSeconds = Math.floor((Date.now() - missionQueue[idx].startTime) / 1000);
      if (missionQueue[idx].intervalId) {
        clearInterval(missionQueue[idx].intervalId);
        missionQueue[idx].intervalId = null;
      }
      missionQueue = missionQueue; // trigger Svelte reactivity
    }
  }

  /**
   * Removes a mission from the queue and clears its timer.
   * @param {number} missionId
   */
  function removeMission(missionId) {
    const idx = missionQueue.findIndex(m => m.id === missionId);
    if (idx !== -1) {
      if (missionQueue[idx].intervalId) {
        clearInterval(missionQueue[idx].intervalId);
      }
      missionQueue = missionQueue.filter(m => m.id !== missionId);
    }
  }

  /**
   * Formats seconds into mm:ss display
   * @param {number} totalSeconds
   * @returns {string}
   */
  function formatTime(totalSeconds) {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  // ── ARRIVAL DETECTION ────────────────────────────────────────
  // Watch robotNode changes and check if any active mission's target has been reached
  $: if (robotNode) {
    const currentLabel = robotNode.label;
    // Find the first incomplete mission whose target matches the robot's current node
    for (const mission of missionQueue) {
      if (!mission.completed && mission.targetNode === currentLabel) {
        completeMission(mission.id);
      }
    }
  }

  // Clean up all intervals on component destroy
  onDestroy(() => {
    for (const mission of missionQueue) {
      if (mission.intervalId) {
        clearInterval(mission.intervalId);
      }
    }
  });

  // Define nodes in the maze
  const nodes = [
    // Row 4 (y = 120 cm)
    { label: "04", x: 0, y: 120, col: 0, row: 4, id: "ID 8", idX: 0, idY: -25, anchor: "middle" },
    { label: "14", x: 30, y: 120, col: 1, row: 4, id: null },
    { label: "24", x: 60, y: 120, col: 2, row: 4, id: "ID 9", idX: 0, idY: -25, anchor: "middle" },
    { label: "44", x: 120, y: 120, col: 4, row: 4, id: "ID 12", idX: 0, idY: -25, anchor: "middle" },
    { label: "54", x: 150, y: 120, col: 5, row: 4, id: "ID 13", idX: 0, idY: -25, anchor: "middle" },

    // Row 3 (y = 90 cm)
    { label: "03", x: 0, y: 90, col: 0, row: 3, id: "ID 7", idX: 0, idY: -25, anchor: "middle" },
    { label: "13", x: 30, y: 90, col: 1, row: 3, id: "ID 6", idX: 0, idY: -25, anchor: "middle" },
    { label: "23", x: 60, y: 90, col: 2, row: 3, id: "ID 10", idX: -25, idY: 20, anchor: "end" },
    { label: "33", x: 90, y: 90, col: 3, row: 3, id: null },
    { label: "43", x: 120, y: 90, col: 4, row: 3, id: "ID 11", idX: 25, idY: 20, anchor: "start" },
    { label: "53", x: 150, y: 90, col: 5, row: 3, id: null },

    // Row 2 (y = 60 cm)
    { label: "02", x: 0, y: 60, col: 0, row: 2, id: "ID 0", idX: 0, idY: -25, anchor: "middle" },
    { label: "12", x: 30, y: 60, col: 1, row: 2, id: null },
    { label: "22", x: 60, y: 60, col: 2, row: 2, id: "ID 3", idX: -22, idY: -20, anchor: "end" },
    { label: "32", x: 90, y: 60, col: 3, row: 2, id: "ID 2", idX: 22, idY: -20, anchor: "start" },
    { label: "42", x: 120, y: 60, col: 4, row: 2, id: "ID 16", idX: 22, idY: -20, anchor: "start" },
    { label: "52", x: 150, y: 60, col: 5, row: 2, id: null },

    // Row 1 (y = 30 cm)
    { label: "01", x: 0, y: 30, col: 0, row: 1, id: null },
    { label: "11", x: 30, y: 30, col: 1, row: 1, id: "ID 5", idX: -22, idY: 20, anchor: "end" },
    { label: "21", x: 60, y: 30, col: 2, row: 1, id: "ID 4", idX: 22, idY: 20, anchor: "start" },
    { label: "31", x: 90, y: 30, col: 3, row: 1, id: null },
    { label: "41", x: 120, y: 30, col: 4, row: 1, id: null },
    { label: "51", x: 150, y: 30, col: 5, row: 1, id: null },

    // Row 0 (y = 0 cm)
    { label: "00", x: 0, y: 0, col: 0, row: 0, id: null },
    { label: "10", x: 30, y: 0, col: 1, row: 0, id: null },
    { label: "20", x: 60, y: 0, col: 2, row: 0, id: null },
    { label: "30", x: 90, y: 0, col: 3, row: 0, id: "ID 1", idX: 0, idY: -25, anchor: "middle" },
    { label: "40", x: 120, y: 0, col: 4, row: 0, id: "ID 15", idX: 22, idY: -20, anchor: "start" },
    { label: "50", x: 150, y: 0, col: 5, row: 0, id: "ID 14", idX: 22, idY: -20, anchor: "start" },
  ];

  // Define edges with their style (thick or thin)
  // Starting from scratch: no connections yet — all nodes are isolated
  /** @type {Array<{from: string, to: string, type: string}>} */
  const edges = [];

  // Map node col/row to SVG canvas coordinates
  /**
   * @param {{col: number, row: number}} node
   */
  function getSvgCoords(node) {
    const startX = 80;
    const startY = 430;
    const stepX = 90;
    const stepY = 90;
    return {
      cx: startX + node.col * stepX,
      cy: startY - node.row * stepY
    };
  }

  // Pre-calculate SVG coordinates for all nodes
  const svgNodes = nodes.map(node => {
    const coords = getSvgCoords(node);
    return {
      ...node,
      cx: coords.cx,
      cy: coords.cy
    };
  });

  // Find node by label helper
  /**
   * @param {string} label
   */
  function findSvgNode(label) {
    return svgNodes.find(n => n.label === label);
  }

  // Find closest node to robot x, y coordinates
  /**
   * @param {number} x
   * @param {number} y
   */
  function getRobotNode(x, y) {
    if (x === undefined || y === undefined) return null;
    const rx = x;
    const ry = y;

    let minDistance = Infinity;
    let closestNode = null;

    for (const node of nodes) {
      const dist = Math.hypot(node.x - rx, node.y - ry);
      if (dist < minDistance) {
        minDistance = dist;
        closestNode = node;
      }
    }
    
    // Map closestNode to svgNode to get cx, cy
    if (closestNode) {
      return findSvgNode(closestNode.label);
    }
    return null;
  }

  // Reactive value for the robot's current node
  $: robotNode = (telemetry && telemetry.posX !== undefined && telemetry.posY !== undefined)
    ? getRobotNode(telemetry.posX, telemetry.posY)
    : findSvgNode("00") || null;
</script>

<section class="view" id="view-bodega">

  <header class="view-header">
    <h1 class="view-title">ESTADO DE BODEGA</h1>
  </header>

  <div class="bodega-grid">

    <!-- Columna izquierda: Mapa + Misión actual -->
    <div class="bodega-col">

      <!-- Mapa esquemático de la bodega -->
      <div class="map-card">
        <div class="card-title">MAPA DE LA BODEGA (PLANIFICADOR A*)</div>
        <div class="warehouse-map-container">
          <svg viewBox="0 0 620 500" class="maze-svg" width="100%" height="100%">
            <!-- Grilla / Papel Milimetrado de Fondo -->
            <defs>
              <pattern id="grid-pattern" width="30" height="30" patternUnits="userSpaceOnUse">
                <path d="M 30 0 L 0 0 0 30" fill="none" stroke="rgba(176, 198, 255, 0.05)" stroke-width="0.5" />
              </pattern>
              <!-- Filtro de resplandor (glow) para el camino y robot -->
              <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="4" result="blur" />
                <feComposite in="SourceGraphic" in2="blur" operator="over" />
              </filter>
              <filter id="red-glow" x="-25%" y="-25%" width="150%" height="150%">
                <feGaussianBlur stdDeviation="6" result="blur" />
                <feComposite in="SourceGraphic" in2="blur" operator="over" />
              </filter>
            </defs>

            <!-- Fondo de grilla -->
            <rect width="620" height="500" fill="var(--surface-low)" rx="8" />
            <rect width="620" height="500" fill="url(#grid-pattern)" rx="8" />

            <!-- Ejes y grilla principal -->
            <!-- Líneas de eje Y (horizontales) -->
            {#each [0, 1, 2, 3, 4] as rowIdx}
              {@const y = 430 - rowIdx * 90}
              <line x1="80" y1={y} x2="530" y2={y} stroke="rgba(176, 198, 255, 0.15)" stroke-width="1" />
              <!-- Etiqueta Y (distancia) -->
              <text x="45" y={y + 4} class="axis-label" text-anchor="end">{rowIdx * 30} cm</text>
            {/each}

            <!-- Líneas de eje X (verticales) -->
            {#each [0, 1, 2, 3, 4, 5] as colIdx}
              {@const x = 80 + colIdx * 90}
              <line x1={x} y1="70" x2={x} y2="430" stroke="rgba(176, 198, 255, 0.15)" stroke-width="1" />
              <!-- Etiqueta X (distancia) -->
              <text x={x} y="455" class="axis-label" text-anchor="middle">{colIdx * 30} cm</text>
            {/each}

            <!-- Etiquetas de Ejes -->
            <text x="80" y="485" class="axis-title-label" text-anchor="middle">Eje X</text>
            <text x="45" y="40" class="axis-title-label" text-anchor="end">Eje Y</text>

            <!-- Título del Planificador -->
            <text x="305" y="35" class="planner-title-label" text-anchor="middle">Planificador A*</text>

            <!-- Dibujar Conexiones (Aristas) -->
            {#each edges as edge}
              {@const fromNode = findSvgNode(edge.from)}
              {@const toNode = findSvgNode(edge.to)}
              {#if fromNode && toNode}
                <line
                  x1={fromNode.cx}
                  y1={fromNode.cy}
                  x2={toNode.cx}
                  y2={toNode.cy}
                  class="map-edge map-edge--{edge.type}"
                />
              {/if}
            {/each}

            <!-- Dibujar Nodos -->
            {#each svgNodes as node}
              <!-- Círculo del nodo -->
              <circle
                cx={node.cx}
                cy={node.cy}
                r="16"
                class="map-node-circle {robotNode?.label === node.label ? 'map-node-circle--robot' : ''}"
              />
              <!-- Texto dentro del nodo (número de celda, ej: "04") -->
              <text
                x={node.cx}
                y={node.cy + 4}
                class="map-node-text"
                text-anchor="middle"
              >
                {node.label}
              </text>

              <!-- Dibujar ID si corresponde -->
              {#if node.id}
                <text
                  x={node.cx + (node.idX ?? 0)}
                  y={node.cy + (node.idY ?? 0)}
                  class="map-node-id"
                  text-anchor={node.anchor ?? 'middle'}
                >
                  {node.id}
                </text>
              {/if}
            {/each}

            <!-- Indicador Rojo de Posición del Robot -->
            {#if robotNode}
              <!-- Halo pulsante de fondo -->
              <circle
                cx={robotNode.cx}
                cy={robotNode.cy}
                r="22"
                fill="rgba(255, 69, 58, 0.4)"
                class="robot-pulsing-halo"
                filter="url(#red-glow)"
              />
              <!-- Círculo rojo principal -->
              <circle
                cx={robotNode.cx}
                cy={robotNode.cy}
                r="8"
                fill="#ff453a"
                stroke="#ffffff"
                stroke-width="2.5"
                class="robot-active-marker"
              />
            {/if}
          </svg>
        </div>
        <!-- Leyenda del mapa -->
        <div class="map-legend">
          <span class="legend-item"><span class="robot-marker-sm" style="color: #ff453a;">●</span> Robot</span>
          <span class="legend-item"><span class="node-marker-sm">○</span> Nodos</span>
          <span class="legend-item"><span class="edge-thick-marker-sm">━</span> Principal</span>
          <span class="legend-item"><span class="edge-thin-marker-sm">╌</span> Secundario</span>
          <span class="legend-item" style="margin-left: auto;">
            Telemetría: <span style="color: var(--secondary); font-family: var(--font-mono); font-weight: bold;">
              ({telemetry?.posX?.toFixed(1) ?? '0.0'}, {telemetry?.posY?.toFixed(1) ?? '0.0'}) cm
            </span>
          </span>
        </div>
      </div>


    </div><!-- /bodega-col left -->

    <!-- Columna derecha: Log + Nueva misión -->
    <div class="bodega-col">


      <!-- Tablero de nodos tipo ascensor (5×6) -->
      <div class="new-mission-card">
        <div class="card-title">ASIGNACIÓN DE OBJETIVO</div>
        <div class="elevator-panel">
          {#each [4, 3, 2, 1, 0] as row}
            <div class="elevator-row">
              {#each [0, 1, 2, 3, 4, 5] as col}
                {@const label = `${col}${row}`}
                {@const nodeExists = nodes.some(n => n.label === label)}
                {#if nodeExists}
                  <button
                    class="elevator-btn {selectedNode === label ? 'elevator-btn--active' : ''} {robotNode?.label === label ? 'elevator-btn--robot' : ''}"
                    on:click={() => {
                      selectedNode = label;
                      writeValue(
                        { firebase: 'Comandos/nodo_des', mqtt: mqttTopics.comandos.nodo_des },
                        label
                      );
                      createMission(label);
                    }}
                  >
                    {label}
                  </button>
                {:else}
                  <div class="elevator-btn elevator-btn--empty"></div>
                {/if}
              {/each}
            </div>
          {/each}
        </div>
        {#if selectedNode}
          <div class="elevator-feedback">
            Destino seleccionado: <span class="elevator-feedback-node">{selectedNode}</span>
          </div>
        {/if}
      </div>

      <!-- Registro de Misiones (Cola FIFO) -->
      <div class="mission-registry-card">
        <div class="card-title">REGISTRO DE MISIONES</div>
        <div class="registry-container">
          {#if missionQueue.length === 0}
            <div class="registry-empty">
              <span class="registry-empty-icon">📋</span>
              <span>Sin misiones en cola</span>
            </div>
          {:else}
            {#each missionQueue as mission, i (mission.id)}
              <div class="registry-entry {mission.completed ? 'registry-entry--completed' : 'registry-entry--active'}">
                <div class="registry-entry-index">
                  {#if mission.completed}
                    <span class="registry-check">✓</span>
                  {:else}
                    <span class="registry-number">{i + 1}</span>
                  {/if}
                </div>
                <div class="registry-entry-info">
                  <div class="registry-entry-node">
                    Nodo destino <span class="registry-node-label">{mission.targetNode}</span>
                  </div>
                  <div class="registry-entry-time">
                    Tiempo de ejecución: <span class="registry-time-value {mission.completed ? 'time-stopped' : 'time-running'}">{formatTime(mission.elapsedSeconds)}</span>
                    {#if mission.completed}
                      <span class="registry-status-badge badge-complete">COMPLETA</span>
                    {:else}
                      <span class="registry-status-badge badge-running">EN CURSO</span>
                    {/if}
                  </div>
                </div>
                <button
                  class="registry-delete-btn"
                  title="Eliminar misión"
                  on:click={() => removeMission(mission.id)}
                >
                  ✕
                </button>
              </div>
            {/each}
          {/if}
        </div>
        {#if missionQueue.length > 0}
          <div class="registry-footer">
            <span class="registry-count">{missionQueue.filter(m => !m.completed).length} en cola</span>
            <span class="registry-separator">·</span>
            <span class="registry-count">{missionQueue.filter(m => m.completed).length} completadas</span>
          </div>
        {/if}
      </div>

    </div><!-- /bodega-col right -->

  </div><!-- /bodega-grid -->

</section>

<style>


  /* ── VISTA BODEGA ───────────────────────────────────────── */
  .bodega-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1.5rem;
  }
  .bodega-col { display: flex; flex-direction: column; gap: 1rem; }

  /* Tarjeta genérica de sección */
  .map-card, .mission-card, .log-card, .new-mission-card {
    background: var(--surface-mid);
    border-radius: var(--radius-md);
    padding: 1.25rem;
  }
  .card-title {
    font-size: 0.6rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: var(--on-surface-variant);
    text-transform: uppercase;
    margin-bottom: 1rem;
  }

  /* Mapa de bodega (SVG) */
  .warehouse-map-container {
    background: var(--surface-low);
    border-radius: var(--radius-sm);
    padding: 0.5rem;
    border: 1px solid rgba(176, 198, 255, 0.05);
    display: flex;
    justify-content: center;
    align-items: center;
    overflow: hidden;
  }
  .maze-svg {
    max-width: 100%;
    height: auto;
    display: block;
  }
  
  /* Estilos de texto SVG */
  .axis-label {
    fill: var(--on-surface-variant);
    font-size: 10px;
    font-family: inherit;
    font-weight: 500;
    opacity: 0.85;
  }
  .axis-title-label {
    fill: var(--on-surface-variant);
    font-size: 11px;
    font-family: inherit;
    font-weight: 600;
    letter-spacing: 0.05em;
  }
  .planner-title-label {
    fill: var(--on-surface);
    font-size: 14px;
    font-family: inherit;
    font-weight: 700;
    letter-spacing: 0.05em;
  }
  
  /* Estilos de aristas y nodos */
  .map-edge {
    stroke-linecap: round;
  }
  .map-edge--thick {
    stroke: #2e78d6;
    stroke-width: 6px;
  }
  .map-edge--thin {
    stroke: var(--on-surface-variant);
    stroke-width: 1.5px;
    stroke-dasharray: 4 4;
    opacity: 0.5;
  }
  
  .map-node-circle {
    fill: #1a2238;
    stroke: #2e78d6;
    stroke-width: 2.5px;
    transition: fill 0.3s, stroke 0.3s;
  }
  .map-node-circle--robot {
    stroke: #ff453a;
  }
  .map-node-text {
    fill: #ffffff;
    font-size: 11px;
    font-family: inherit;
    font-weight: 700;
  }
  .map-node-id {
    fill: var(--on-surface-variant);
    font-size: 9px;
    font-family: inherit;
    font-weight: 600;
    opacity: 0.9;
  }
  
  /* Animación del robot */
  .robot-pulsing-halo {
    animation: pulse-halo 2.5s infinite ease-in-out;
  }
  .robot-active-marker {
    filter: drop-shadow(0 0 5px rgba(255, 69, 58, 0.7));
  }
  
  @keyframes pulse-halo {
    0% {
      r: 8;
      opacity: 0.85;
    }
    70% {
      r: 25;
      opacity: 0;
    }
    100% {
      r: 25;
      opacity: 0;
    }
  }
  
  /* Leyenda */
  .map-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
    margin-top: 0.75rem;
    font-size: 0.65rem;
    color: var(--on-surface-variant);
    letter-spacing: 0.04em;
    align-items: center;
  }
  .legend-item {
    display: flex;
    align-items: center;
    gap: 0.35rem;
  }
  .node-marker-sm {
    color: #2e78d6;
    font-size: 1rem;
    line-height: 1;
  }
  .edge-thick-marker-sm {
    color: #2e78d6;
    font-weight: bold;
    font-size: 1rem;
  }
  .edge-thin-marker-sm {
    color: var(--on-surface-variant);
    font-size: 1rem;
    opacity: 0.6;
  }





  /* Elevator panel */
  .elevator-panel {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 1rem;
    background: var(--surface-low);
    border-radius: var(--radius-sm);
    border: 1px solid rgba(176, 198, 255, 0.08);
  }
  .elevator-row {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: 0.5rem;
  }
  .elevator-btn {
    aspect-ratio: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: var(--font-mono, 'Courier New', monospace);
    font-size: 0.8rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--on-surface);
    background: linear-gradient(145deg, #1e2336, #161a2b);
    border: 1.5px solid rgba(46, 120, 214, 0.35);
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: all 0.2s ease;
    position: relative;
    overflow: hidden;
    outline: none;
  }
  .elevator-btn::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: radial-gradient(circle at 50% 30%, rgba(46, 120, 214, 0.12), transparent 70%);
    pointer-events: none;
  }
  .elevator-btn:hover {
    border-color: rgba(46, 120, 214, 0.7);
    background: linear-gradient(145deg, #242a42, #1a2038);
    box-shadow: 0 0 14px rgba(46, 120, 214, 0.2), inset 0 1px 0 rgba(255,255,255,0.05);
    transform: scale(1.05);
  }
  .elevator-btn:active {
    transform: scale(0.95);
    box-shadow: 0 0 8px rgba(46, 120, 214, 0.4), inset 0 2px 4px rgba(0,0,0,0.3);
  }
  .elevator-btn--active {
    border-color: #2e78d6;
    background: linear-gradient(145deg, #1a3a6e, #162d55);
    color: #ffffff;
    box-shadow: 0 0 16px rgba(46, 120, 214, 0.35), inset 0 0 8px rgba(46, 120, 214, 0.15);
  }
  .elevator-btn--active::after {
    content: '';
    position: absolute;
    bottom: 3px;
    left: 50%;
    transform: translateX(-50%);
    width: 8px;
    height: 3px;
    background: #2e78d6;
    border-radius: 2px;
    box-shadow: 0 0 6px rgba(46, 120, 214, 0.8);
  }
  .elevator-btn--robot {
    border-color: rgba(255, 69, 58, 0.6);
    box-shadow: 0 0 12px rgba(255, 69, 58, 0.25);
  }
  .elevator-btn--robot::before {
    background: radial-gradient(circle at 50% 30%, rgba(255, 69, 58, 0.15), transparent 70%);
  }
  .elevator-btn--empty {
    visibility: hidden;
  }

  .elevator-feedback {
    margin-top: 0.75rem;
    text-align: center;
    font-size: 0.7rem;
    color: var(--on-surface-variant);
    letter-spacing: 0.05em;
  }
  .elevator-feedback-node {
    font-family: var(--font-mono, 'Courier New', monospace);
    font-weight: 700;
    color: #2e78d6;
    font-size: 0.85rem;
  }

  /* ── MISSION REGISTRY ───────────────────────────────────────── */
  .mission-registry-card {
    background: var(--surface-mid);
    border-radius: var(--radius-md);
    padding: 1.25rem;
  }

  .registry-container {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    max-height: 320px;
    overflow-y: auto;
    padding-right: 0.25rem;
  }

  /* Scrollbar styling */
  .registry-container::-webkit-scrollbar {
    width: 4px;
  }
  .registry-container::-webkit-scrollbar-track {
    background: transparent;
  }
  .registry-container::-webkit-scrollbar-thumb {
    background: rgba(176, 198, 255, 0.15);
    border-radius: 2px;
  }
  .registry-container::-webkit-scrollbar-thumb:hover {
    background: rgba(176, 198, 255, 0.3);
  }

  /* Empty state */
  .registry-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.5rem;
    padding: 2rem 1rem;
    color: var(--on-surface-variant);
    font-size: 0.7rem;
    letter-spacing: 0.04em;
    opacity: 0.6;
  }
  .registry-empty-icon {
    font-size: 1.5rem;
    opacity: 0.5;
  }

  /* Entry */
  .registry-entry {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.75rem 0.85rem;
    border-radius: var(--radius-sm);
    border: 1px solid rgba(176, 198, 255, 0.08);
    background: var(--surface-low);
    transition: all 0.3s ease;
    animation: entry-slide-in 0.3s ease-out;
  }
  @keyframes entry-slide-in {
    from {
      opacity: 0;
      transform: translateY(-8px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  .registry-entry--active {
    border-left: 3px solid #2e78d6;
    box-shadow: 0 0 12px rgba(46, 120, 214, 0.08);
  }
  .registry-entry--completed {
    border-left: 3px solid #34c759;
    opacity: 0.75;
  }

  /* Index circle */
  .registry-entry-index {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 0.7rem;
    font-weight: 700;
    flex-shrink: 0;
  }
  .registry-number {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: linear-gradient(135deg, rgba(46, 120, 214, 0.2), rgba(46, 120, 214, 0.05));
    border: 1px solid rgba(46, 120, 214, 0.3);
    color: #2e78d6;
    font-size: 0.65rem;
    font-weight: 700;
  }
  .registry-check {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: linear-gradient(135deg, rgba(52, 199, 89, 0.2), rgba(52, 199, 89, 0.05));
    border: 1px solid rgba(52, 199, 89, 0.3);
    color: #34c759;
    font-size: 0.75rem;
    font-weight: 700;
  }

  /* Info */
  .registry-entry-info {
    flex: 1;
    min-width: 0;
  }
  .registry-entry-node {
    font-size: 0.72rem;
    color: var(--on-surface);
    font-weight: 500;
    letter-spacing: 0.03em;
    margin-bottom: 0.2rem;
  }
  .registry-node-label {
    font-family: var(--font-mono, 'Courier New', monospace);
    font-weight: 700;
    color: #2e78d6;
    font-size: 0.8rem;
    background: rgba(46, 120, 214, 0.1);
    padding: 0.1rem 0.35rem;
    border-radius: 3px;
  }
  .registry-entry--completed .registry-node-label {
    color: #34c759;
    background: rgba(52, 199, 89, 0.1);
  }
  .registry-entry-time {
    font-size: 0.62rem;
    color: var(--on-surface-variant);
    letter-spacing: 0.03em;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  .registry-time-value {
    font-family: var(--font-mono, 'Courier New', monospace);
    font-weight: 700;
    font-size: 0.7rem;
  }
  .time-running {
    color: #ffcc00;
    animation: time-pulse 2s infinite ease-in-out;
  }
  .time-stopped {
    color: #34c759;
  }
  @keyframes time-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.5; }
  }

  /* Status badges */
  .registry-status-badge {
    font-size: 0.5rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    padding: 0.15rem 0.4rem;
    border-radius: 3px;
    text-transform: uppercase;
  }
  .badge-running {
    color: #ffcc00;
    background: rgba(255, 204, 0, 0.12);
    border: 1px solid rgba(255, 204, 0, 0.25);
  }
  .badge-complete {
    color: #34c759;
    background: rgba(52, 199, 89, 0.12);
    border: 1px solid rgba(52, 199, 89, 0.25);
  }

  /* Delete button */
  .registry-delete-btn {
    width: 26px;
    height: 26px;
    border-radius: 50%;
    border: 1px solid rgba(255, 69, 58, 0.2);
    background: rgba(255, 69, 58, 0.06);
    color: #ff453a;
    font-size: 0.7rem;
    font-weight: 700;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: all 0.2s ease;
    outline: none;
  }
  .registry-delete-btn:hover {
    background: rgba(255, 69, 58, 0.2);
    border-color: rgba(255, 69, 58, 0.5);
    box-shadow: 0 0 10px rgba(255, 69, 58, 0.25);
    transform: scale(1.1);
  }
  .registry-delete-btn:active {
    transform: scale(0.9);
  }

  /* Footer */
  .registry-footer {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    margin-top: 0.75rem;
    padding-top: 0.65rem;
    border-top: 1px solid rgba(176, 198, 255, 0.08);
    font-size: 0.6rem;
    color: var(--on-surface-variant);
    letter-spacing: 0.04em;
  }
  .registry-separator {
    opacity: 0.4;
  }
</style>
