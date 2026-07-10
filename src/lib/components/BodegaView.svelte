<script>
  import { onDestroy } from 'svelte';
  import { mqttTopics } from '$lib/mqtt.js';

  /** @type {any} */
  export let robotMapPos;
  /** @type {any} */
  export let telemetry = { posX: 0, posY: 0 };
  /** @type {(paths: {firebase: string, mqtt: string}, value: string|number) => void} */
  export let writeValue;

  /**
   * Estructura del laberinto publicada por Ayolo_cuda (`robot/planificador/grafo`).
   * Es la fuente de verdad de qué nodos y conexiones existen. Null en modo
   * Firebase o antes del primer mensaje: entonces se usa FALLBACK_CONNECTIONS.
   * @type {{ cell_size: number, nodes: string[], graph_connections: Record<string, string[]>, positions: Record<string, number[]> } | null}
   */
  export let mazeGraph = null;

  /**
   * Ruta A* vigente (`robot/planificador/ruta`).
   * @type {{ nodo_actual: string|null, nodo_siguiente: string|null, nodo_destino: string|null, ruta_completa: string[], nodo_bloqueado: string|null } | null}
   */
  export let plannerRoute = null;

  /** Nodo del robot según `robot/camara/nodo_actual`. @type {string} */
  export let robotNodeLabel = '';

  /**
   * Acuse del backend a la última edición del laberinto.
   * @type {{ ok: boolean, mensaje: string, timestamp: number } | null}
   */
  export let graphEdit = null;

  /** Publica el laberinto editado. @type {(conns: Record<string, string[]>) => void} */
  export let publishGraph = () => {};

  /** Solo se puede editar con MQTT conectado: es el único canal hacia el planificador. */
  export let canEdit = false;

  /**
   * Pose inicial vigente según el planificador (eco retenido).
   * @type {{ nodo: string, theta: number, x0: number, y0: number, ok: boolean, mensaje: string } | null}
   */
  export let initialPose = null;

  /** Declara la pose inicial del robot. @type {(pose: {nodo: string, theta: number}) => void} */
  export let publishInitialPose = () => {};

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
    if (echoTimer) clearTimeout(echoTimer);
  });

  // ── GRAFO DE RESPALDO ─────────────────────────────────────────
  // Espejo de `graph_connections` de Ayolo_cuda. Solo se usa cuando el
  // planificador no está publicando (modo Firebase o MQTT aún sin datos).
  /** @type {Record<string, string[]>} */
  const FALLBACK_CONNECTIONS = {
    "00": ["10", "01"], "01": ["00", "02"], "02": ["01"], "03": ["04", "13"], "04": ["03", "14"],
    "10": ["00", "20"], "11": ["12", "21"], "12": ["11", "13", "22"], "13": ["03", "12"], "14": ["04", "24"],
    "20": ["10", "30"], "21": ["22", "11"], "22": ["21", "32", "12", "23"], "23": ["24", "33", "22"], "24": ["14", "23", "34"],
    "30": ["31", "20"], "31": ["30", "32"], "32": ["22", "31"], "33": ["23", "43"], "34": ["24"],
    "40": ["50", "41"], "41": ["40", "42"], "42": ["41"], "43": ["33", "44"], "44": ["43", "54"],
    "50": ["40", "51"], "51": ["50", "52"], "52": ["51", "53"], "53": ["52", "54"], "54": ["53", "44"],
  };

  const FALLBACK_CELL_SIZE = 30;

  // Metadata visual por nodo (marcadores ArUco y offsets de su etiqueta).
  // No define qué nodos existen — eso lo dicta el grafo del planificador.
  const nodeMeta = [
    { label: "04", id: "ID 8",  idX: 0,   idY: -25, anchor: "middle" },
    { label: "24", id: "ID 9",  idX: 0,   idY: -25, anchor: "middle" },
    { label: "44", id: "ID 12", idX: 0,   idY: -25, anchor: "middle" },
    { label: "54", id: "ID 13", idX: 0,   idY: -25, anchor: "middle" },

    { label: "03", id: "ID 7",  idX: 0,   idY: -25, anchor: "middle" },
    { label: "13", id: "ID 6",  idX: 0,   idY: -25, anchor: "middle" },
    { label: "23", id: "ID 10", idX: -25, idY: 20,  anchor: "end" },
    { label: "43", id: "ID 11", idX: 25,  idY: 20,  anchor: "start" },

    { label: "02", id: "ID 0",  idX: 0,   idY: -25, anchor: "middle" },
    { label: "22", id: "ID 3",  idX: -22, idY: -20, anchor: "end" },
    { label: "32", id: "ID 2",  idX: 22,  idY: -20, anchor: "start" },
    { label: "42", id: "ID 16", idX: 22,  idY: -20, anchor: "start" },

    { label: "11", id: "ID 5",  idX: -22, idY: 20,  anchor: "end" },
    { label: "21", id: "ID 4",  idX: 22,  idY: 20,  anchor: "start" },

    { label: "30", id: "ID 1",  idX: 0,   idY: -25, anchor: "middle" },
    { label: "40", id: "ID 15", idX: 22,  idY: -20, anchor: "start" },
    { label: "50", id: "ID 14", idX: 22,  idY: -20, anchor: "start" },
  ];

  /** @type {Map<string, {id: string, idX: number, idY: number, anchor: string}>} */
  const metaByLabel = new Map(nodeMeta.map(m => [m.label, m]));

  // Map node col/row to SVG canvas coordinates
  /**
   * @param {number} col
   * @param {number} row
   */
  function getSvgCoords(col, row) {
    const startX = 80;
    const startY = 430;
    const stepX = 90;
    const stepY = 90;
    return {
      cx: startX + col * stepX,
      cy: startY - row * stepY
    };
  }

  // ── CONSTRUCCIÓN REACTIVA DEL LABERINTO ───────────────────────
  // El grafo del planificador manda; si no llegó, se usa el de respaldo.
  $: connections = mazeGraph?.graph_connections ?? FALLBACK_CONNECTIONS;
  $: cellSize    = mazeGraph?.cell_size ?? FALLBACK_CELL_SIZE;
  $: livePlanner = mazeGraph !== null;

  /**
   * Convierte cada nodo del grafo en su representación SVG. La posición sale de
   * `positions` (en cm) cuando viene del planificador; si no, del propio label,
   * donde el primer dígito es la columna y el segundo la fila.
   * @param {Record<string, string[]>} conns
   * @param {{ nodes: string[], positions: Record<string, number[]> } | null} graph
   * @param {number} cell
   */
  function buildSvgNodes(conns, graph, cell) {
    const labels = graph?.nodes ?? Object.keys(conns);

    return labels.map(label => {
      const pos = graph?.positions?.[label];
      const col = pos ? pos[0] / cell : Number(label[0]);
      const row = pos ? pos[1] / cell : Number(label[1]);
      const meta = metaByLabel.get(label);

      return {
        label,
        col,
        row,
        x: col * cell,
        y: row * cell,
        id: meta?.id ?? null,
        idX: meta?.idX ?? 0,
        idY: meta?.idY ?? 0,
        anchor: meta?.anchor ?? 'middle',
        ...getSvgCoords(col, row),
      };
    });
  }

  $: svgNodes = buildSvgNodes(connections, mazeGraph, cellSize);
  $: nodesByLabel = new Map(svgNodes.map(n => [n.label, n]));

  /**
   * Aristas no dirigidas. Igual que `construir_grafo_base` en Ayolo_cuda, una
   * conexión solo cuenta si ambos nodos se declaran vecinos mutuamente.
   * @param {Record<string, string[]>} conns
   * @param {Map<string, any>} byLabel
   */
  function buildEdges(conns, byLabel) {
    /** @type {Array<{from: string, to: string, key: string}>} */
    const result = [];
    for (const [from, neighbors] of Object.entries(conns)) {
      for (const to of neighbors) {
        if (from >= to) continue;                       // dedupe: una sola dirección
        if (!conns[to]?.includes(from)) continue;       // debe ser mutua
        if (!byLabel.has(from) || !byLabel.has(to)) continue;
        result.push({ from, to, key: `${from}|${to}` });
      }
    }
    return result;
  }

  // ── MODO EDITOR DEL LABERINTO ─────────────────────────────────
  let editMode = false;
  /** Copia editable de `connections`. Null fuera del modo editor. @type {Record<string, string[]> | null} */
  let draft = null;
  /** Primer nodo de la arista que se está trazando. @type {string | null} */
  let pendingNode = null;
  let editError = '';

  // ── ACTUALIZACIÓN OPTIMISTA AL GUARDAR ────────────────────────
  // Al pulsar Guardar el mapa muestra el resultado de inmediato y lo mantiene
  // hasta que el backend confirme con su eco (robot/planificador/grafo). Antes
  // el borrador se descartaba y el mapa quedaba a la espera del eco: si el
  // planificador tardaba o no estaba corriendo, la edición "desaparecía" y todo
  // se veía igual que antes. Ahora la edición persiste y, cuando el eco llega,
  // el backend reconcilia (confirma o revierte si rechazó).
  /** Grafo aplicado localmente tras Guardar, a la espera del eco. @type {Record<string, string[]> | null} */
  let optimisticConnections = null;
  let awaitingEcho = false;
  let echoTimedOut = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let echoTimer = null;
  /** Última referencia de `mazeGraph` ya reconciliada con lo optimista. */
  let lastEcho = null;

  /** Grafo "aplicado" que ve el usuario: el optimista si hay uno pendiente de confirmar. */
  $: appliedConnections = optimisticConnections ?? connections;

  /** Grafo que se dibuja: el borrador mientras se edita, el aplicado si no. */
  $: activeConnections = editMode && draft ? draft : appliedConnections;
  $: edges = buildEdges(activeConnections, nodesByLabel);

  /** Aristas ya aplicadas, para saber qué agregó o quitó el usuario en el borrador. */
  $: savedEdgeKeys = new Set(buildEdges(appliedConnections, nodesByLabel).map(e => e.key));

  /** Aristas eliminadas en el borrador: se siguen dibujando, en rojo, para poder restaurarlas. */
  $: removedEdges = editMode && draft
    ? buildEdges(appliedConnections, nodesByLabel).filter(e => !edges.some(d => d.key === e.key))
    : [];

  // Un eco NUEVO del planificador es la verdad: confirma la edición optimista o
  // la revierte si fue rechazada. La limpieza va inline (no en una función) para
  // que el compilador de Svelte recompute appliedConnections tras vaciarla.
  $: if (mazeGraph && mazeGraph !== lastEcho) {
    lastEcho = mazeGraph;
    optimisticConnections = null;
    awaitingEcho = false;
    echoTimedOut = false;
    if (echoTimer) { clearTimeout(echoTimer); echoTimer = null; }
  }

  // Si se pierde el canal hacia el planificador, salimos del editor y soltamos
  // cualquier edición optimista pendiente (ya no habrá eco que la confirme).
  $: if (!canEdit) {
    if (editMode) cancelEdit();
    if (optimisticConnections || awaitingEcho || echoTimedOut) {
      optimisticConnections = null;
      awaitingEcho = false;
      echoTimedOut = false;
      if (echoTimer) { clearTimeout(echoTimer); echoTimer = null; }
    }
  }

  $: addedCount = edges.filter(e => !savedEdgeKeys.has(e.key)).length;
  $: removedCount = removedEdges.length;
  $: hasChanges = addedCount > 0 || removedCount > 0;

  /** El robot solo transita entre celdas contiguas — misma regla que valida el backend. */
  function areAdjacent(a, b) {
    const na = nodesByLabel.get(a);
    const nb = nodesByLabel.get(b);
    if (!na || !nb) return false;
    return Math.abs(na.col - nb.col) + Math.abs(na.row - nb.row) === 1;
  }

  function startEdit() {
    if (!canEdit) return;
    // Partimos del grafo aplicado (incluye una edición optimista aún sin confirmar).
    draft = Object.fromEntries(Object.entries(appliedConnections).map(([k, v]) => [k, [...v]]));
    // Los nodos sin vecinos pueden faltar en el grafo: el borrador los necesita.
    for (const n of svgNodes) if (!draft[n.label]) draft[n.label] = [];
    pendingNode = null;
    editError = '';
    editMode = true;
  }

  function cancelEdit() {
    editMode = false;
    draft = null;
    pendingNode = null;
    editError = '';
  }

  function saveEdit() {
    if (!draft) return;

    // Aplicamos el borrador de inmediato y lo mantenemos visible hasta el eco.
    optimisticConnections = draft;
    awaitingEcho = true;
    echoTimedOut = false;
    if (echoTimer) clearTimeout(echoTimer);
    // Si el planificador no confirma en unos segundos, dejamos la edición
    // visible pero avisamos: probablemente Ayolo no está corriendo.
    echoTimer = setTimeout(() => {
      awaitingEcho = false;
      echoTimedOut = true;
      echoTimer = null;
    }, 2500);

    publishGraph(draft);

    editMode = false;
    draft = null;
    pendingNode = null;
    editError = '';
  }

  /** Alterna la arista a-b en el borrador, siempre en ambos sentidos. */
  function toggleEdge(a, b) {
    if (!draft) return;
    const exists = draft[a].includes(b);
    if (exists) {
      draft[a] = draft[a].filter(n => n !== b);
      draft[b] = draft[b].filter(n => n !== a);
    } else {
      draft[a] = [...draft[a], b];
      draft[b] = [...draft[b], a];
    }
    draft = draft; // reactividad de Svelte
  }

  /** @param {string} label */
  function onNodeClick(label) {
    if (!editMode) return;
    editError = '';

    if (pendingNode === null) {
      pendingNode = label;
      return;
    }
    if (pendingNode === label) {
      pendingNode = null;
      return;
    }
    if (!areAdjacent(pendingNode, label)) {
      editError = `${pendingNode} y ${label} no son celdas contiguas`;
      pendingNode = label;   // encadenar: el nodo recién tocado pasa a ser el origen
      return;
    }
    toggleEdge(pendingNode, label);
    pendingNode = null;
  }

  /** Click directo sobre una arista: atajo para borrarla o restaurarla. */
  function onEdgeClick(from, to) {
    if (!editMode) return;
    editError = '';
    pendingNode = null;
    toggleEdge(from, to);
  }


  // ── POSE INICIAL DEL ROBOT ────────────────────────────────────
  // θ en grados, 0 = +X (Este), creciente antihorario. Misma convención que el
  // backend y que `mapStickAngle` de los controles manuales.
  const ORIENTACIONES = [
    { theta: 90,  nombre: 'Norte', flecha: '↑' },
    { theta: 180, nombre: 'Oeste', flecha: '←' },
    { theta: 270, nombre: 'Sur',   flecha: '↓' },
    { theta: 0,   nombre: 'Este',  flecha: '→' },
  ];

  let poseNode = '';
  let poseTheta = 0;
  /** Evita que el eco del backend pise lo que el usuario está eligiendo. */
  let poseTocada = false;

  // Sembrar el formulario con la pose vigente, hasta que el usuario intervenga.
  $: if (initialPose && !poseTocada) {
    poseNode = initialPose.nodo;
    poseTheta = initialPose.theta;
  }

  $: poseSinAplicar =
    poseNode !== '' &&
    (!initialPose || initialPose.nodo !== poseNode || initialPose.theta !== poseTheta);

  function aplicarPoseInicial() {
    if (!canEdit || !poseNode) return;
    publishInitialPose({ nodo: poseNode, theta: poseTheta });
    poseTocada = false;   // volver a seguir el eco del backend
  }

  /** Nodos ordenados por fila descendente y columna, como se ven en el mapa. */
  $: nodosOrdenados = [...svgNodes].sort((a, b) => b.row - a.row || a.col - b.col);

  /** Punta de la flecha de orientación sobre el nodo inicial (el eje Y del SVG crece hacia abajo). */
  function puntaFlecha(node, theta, largo) {
    const rad = (theta * Math.PI) / 180;
    return { x: node.cx + largo * Math.cos(rad), y: node.cy - largo * Math.sin(rad) };
  }

  $: poseNodoSvg = initialPose ? nodesByLabel.get(initialPose.nodo) : null;

  // ── ESTADO DEL PLANIFICADOR ───────────────────────────────────
  /** @type {string[]} */
  $: routePath = plannerRoute?.ruta_completa ?? [];
  $: blockedNode = plannerRoute?.nodo_bloqueado ?? null;
  $: destNode = plannerRoute?.nodo_destino ?? (routePath.length ? routePath[routePath.length - 1] : null);
  $: noPath = plannerRoute !== null && routePath.length === 0;

  /**
   * Polilínea continua de la ruta A*. Un único `polyline` (en vez de un `line`
   * por tramo) mantiene el dash animado fluyendo sin reiniciarse en cada nodo.
   * @param {string[]} path
   * @param {Map<string, any>} byLabel
   */
  function buildRoutePoints(path, byLabel) {
    if (path.length < 2) return '';
    const pts = path.map(l => byLabel.get(l)).filter(Boolean);
    if (pts.length < 2) return '';
    return pts.map(n => `${n.cx},${n.cy}`).join(' ');
  }

  $: routePoints = buildRoutePoints(routePath, nodesByLabel);

  /** Aristas que tocan el nodo bloqueado: se atenúan para explicar el desvío. */
  $: blockedEdgeKeys = new Set(
    blockedNode ? edges.filter(e => e.from === blockedNode || e.to === blockedNode).map(e => e.key) : []
  );

  // ── NODO DEL ROBOT ────────────────────────────────────────────
  // Find closest node to robot x, y coordinates
  /**
   * @param {number} x
   * @param {number} y
   * @param {any[]} candidates
   */
  function getClosestNode(x, y, candidates) {
    if (x === undefined || y === undefined || !candidates.length) return null;

    let minDistance = Infinity;
    let closestNode = null;

    for (const node of candidates) {
      const dist = Math.hypot(node.x - x, node.y - y);
      if (dist < minDistance) {
        minDistance = dist;
        closestNode = node;
      }
    }
    return closestNode;
  }

  // Prioridad: nodo publicado por la cámara → nodo del payload de ruta →
  // cálculo local por cercanía. Así el mapa nunca discrepa del planificador.
  $: robotNode =
    nodesByLabel.get(robotNodeLabel) ??
    nodesByLabel.get(plannerRoute?.nodo_actual ?? '') ??
    ((telemetry && telemetry.posX !== undefined && telemetry.posY !== undefined)
      ? getClosestNode(telemetry.posX, telemetry.posY, svgNodes)
      : nodesByLabel.get('00')) ??
    null;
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
        <div class="map-card-header">
          <div class="card-title">MAPA DE LA BODEGA (PLANIFICADOR A*)</div>
          <div class="edit-actions">
            {#if !editMode}
              <button
                class="edit-btn edit-btn--start"
                disabled={!canEdit}
                title={canEdit ? 'Trazar o eliminar conexiones entre nodos' : 'Requiere MQTT conectado'}
                on:click={startEdit}
              >
                ✎ MODIFICAR LABERINTO
              </button>
            {:else}
              <button class="edit-btn edit-btn--cancel" on:click={cancelEdit}>CANCELAR</button>
              <button
                class="edit-btn edit-btn--save"
                disabled={!hasChanges}
                title={hasChanges ? 'Enviar el laberinto al planificador' : 'Sin cambios que guardar'}
                on:click={saveEdit}
              >
                GUARDAR
              </button>
            {/if}
          </div>
        </div>

        {#if editMode}
          <div class="edit-banner">
            <span class="edit-hint">
              {#if pendingNode}
                Nodo <strong>{pendingNode}</strong> seleccionado — elige una celda contigua para crear o quitar la conexión.
              {:else}
                Haz clic en dos nodos contiguos para alternar su conexión, o en una arista para eliminarla.
              {/if}
            </span>
            <span class="edit-counters">
              <span class="edit-count edit-count--add">+{addedCount}</span>
              <span class="edit-count edit-count--del">−{removedCount}</span>
            </span>
          </div>
          {#if editError}
            <div class="edit-error">{editError}</div>
          {/if}
        {:else if awaitingEcho}
          <div class="edit-ack edit-ack--pending">⟳ Enviando cambios al planificador…</div>
        {:else if echoTimedOut}
          <div class="edit-ack edit-ack--warn">
            ⚠ El planificador no confirmó los cambios. Se muestran localmente; verifica que Ayolo esté corriendo.
          </div>
        {:else if graphEdit}
          <div class="edit-ack {graphEdit.ok ? 'edit-ack--ok' : 'edit-ack--fail'}">
            {graphEdit.ok ? '✓' : '✕'} {graphEdit.mensaje}
          </div>
        {/if}

        <div class="warehouse-map-container" class:map-editing={editMode}>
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

            <!-- Aristas eliminadas en el borrador: se muestran para poder restaurarlas -->
            {#if editMode}
              {#each removedEdges as edge (edge.key)}
                {@const fromNode = nodesByLabel.get(edge.from)}
                {@const toNode = nodesByLabel.get(edge.to)}
                <line
                  x1={fromNode.cx} y1={fromNode.cy} x2={toNode.cx} y2={toNode.cy}
                  class="map-edge map-edge--removed"
                />
              {/each}
            {/if}

            <!-- Dibujar Conexiones (Aristas) del grafo del planificador -->
            {#each edges as edge (edge.key)}
              {@const fromNode = nodesByLabel.get(edge.from)}
              {@const toNode = nodesByLabel.get(edge.to)}
              {#if fromNode && toNode}
                {@const isNew = editMode && !savedEdgeKeys.has(edge.key)}
                <line
                  x1={fromNode.cx}
                  y1={fromNode.cy}
                  x2={toNode.cx}
                  y2={toNode.cy}
                  class="map-edge {isNew ? 'map-edge--added' : blockedEdgeKeys.has(edge.key) ? 'map-edge--blocked' : 'map-edge--base'}"
                />
              {/if}
            {/each}

            <!-- Zonas de click de las aristas (invisibles, encima de las líneas) -->
            {#if editMode}
              {#each [...edges, ...removedEdges] as edge (edge.key)}
                {@const fromNode = nodesByLabel.get(edge.from)}
                {@const toNode = nodesByLabel.get(edge.to)}
                <line
                  x1={fromNode.cx} y1={fromNode.cy} x2={toNode.cx} y2={toNode.cy}
                  class="map-edge-hit"
                  role="button"
                  tabindex="0"
                  aria-label="Alternar conexión {edge.from}–{edge.to}"
                  on:click={() => onEdgeClick(edge.from, edge.to)}
                  on:keydown={(e) => e.key === 'Enter' && onEdgeClick(edge.from, edge.to)}
                />
              {/each}
            {/if}

            <!-- Ruta A* — polilínea continua con flujo animado hacia el destino -->
            {#if routePoints}
              <polyline points={routePoints} class="map-route-halo" />
              <polyline points={routePoints} class="map-route" filter="url(#glow)" />
            {/if}

            <!-- Anillo del nodo destino -->
            {#if destNode && nodesByLabel.has(destNode)}
              {@const dest = nodesByLabel.get(destNode)}
              <circle cx={dest.cx} cy={dest.cy} r="23" class="map-node-dest-ring" />
            {/if}

            <!-- Dibujar Nodos -->
            {#each svgNodes as node (node.label)}
              <!-- Realce de las celdas contiguas al nodo en curso -->
              {#if editMode && pendingNode && areAdjacent(pendingNode, node.label)}
                <circle cx={node.cx} cy={node.cy} r="21" class="map-node-target" />
              {/if}
              <!-- Círculo del nodo -->
              <circle
                cx={node.cx}
                cy={node.cy}
                r="16"
                class="map-node-circle
                  {robotNode?.label === node.label ? 'map-node-circle--robot' : ''}
                  {destNode === node.label ? 'map-node-circle--dest' : ''}
                  {blockedNode === node.label ? 'map-node-circle--blocked' : ''}
                  {pendingNode === node.label ? 'map-node-circle--pending' : ''}
                  {editMode ? 'map-node-circle--editable' : ''}"
                role={editMode ? 'button' : undefined}
                tabindex={editMode ? 0 : undefined}
                aria-label={editMode ? `Nodo ${node.label}` : undefined}
                on:click={() => onNodeClick(node.label)}
                on:keydown={(e) => e.key === 'Enter' && onNodeClick(node.label)}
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

            <!-- Pose inicial declarada: nodo de partida y hacia dónde mira -->
            {#if poseNodoSvg && !editMode}
              {@const punta = puntaFlecha(poseNodoSvg, initialPose.theta, 34)}
              {@const base = puntaFlecha(poseNodoSvg, initialPose.theta, 18)}
              <g class="pose-inicial-marca">
                <circle cx={poseNodoSvg.cx} cy={poseNodoSvg.cy} r="20" class="pose-inicial-anillo" />
                <line x1={base.x} y1={base.y} x2={punta.x} y2={punta.y} class="pose-inicial-flecha" />
                <circle cx={punta.x} cy={punta.y} r="3.5" class="pose-inicial-punta" />
              </g>
            {/if}

            <!-- Aspa sobre el nodo bloqueado por un obstáculo detectado -->
            {#if blockedNode && nodesByLabel.has(blockedNode)}
              {@const blk = nodesByLabel.get(blockedNode)}
              <g class="map-node-blocked-mark" filter="url(#red-glow)">
                <line x1={blk.cx - 9} y1={blk.cy - 9} x2={blk.cx + 9} y2={blk.cy + 9} />
                <line x1={blk.cx + 9} y1={blk.cy - 9} x2={blk.cx - 9} y2={blk.cy + 9} />
              </g>
            {/if}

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
          <span class="legend-item"><span class="edge-base-marker-sm">━</span> Conexión</span>
          <span class="legend-item"><span class="edge-route-marker-sm">━</span> Ruta A*</span>
          {#if blockedNode}
            <span class="legend-item"><span class="blocked-marker-sm">✕</span> Bloqueado</span>
          {/if}
          <span class="legend-item" style="margin-left: auto;">
            Telemetría: <span style="color: var(--secondary); font-family: var(--font-mono); font-weight: bold;">
              ({telemetry?.posX?.toFixed(1) ?? '0.0'}, {telemetry?.posY?.toFixed(1) ?? '0.0'}) cm
            </span>
          </span>
        </div>

        <!-- Estado del planificador -->
        <div class="planner-status">
          <span class="planner-chip {livePlanner ? 'planner-chip--live' : 'planner-chip--static'}">
            {livePlanner ? 'GRAFO EN VIVO' : 'GRAFO ESTÁTICO'}
          </span>
          {#if noPath}
            <span class="planner-detail planner-detail--error">Sin ruta viable hacia {destNode ?? '—'}</span>
          {:else if routePath.length > 1}
            <span class="planner-detail">
              Ruta de <strong>{routePath.length}</strong> nodos ·
              siguiente <strong>{plannerRoute?.nodo_siguiente ?? '—'}</strong> ·
              destino <strong>{destNode ?? '—'}</strong>
            </span>
          {:else if plannerRoute}
            <span class="planner-detail">Robot en destino <strong>{destNode ?? '—'}</strong></span>
          {:else}
            <span class="planner-detail">Esperando ruta del planificador…</span>
          {/if}
          {#if blockedNode}
            <span class="planner-detail planner-detail--error">Obstáculo en {blockedNode}</span>
          {/if}
        </div>
      </div>


    </div><!-- /bodega-col left -->

    <!-- Columna derecha: Log + Nueva misión -->
    <div class="bodega-col">


      <!-- Pose inicial del robot -->
      <div class="pose-card">
        <div class="card-title">POSE INICIAL DEL ROBOT</div>

        <div class="pose-row">
          <label class="pose-label" for="pose-nodo">Nodo de partida</label>
          <select
            id="pose-nodo"
            class="pose-select"
            bind:value={poseNode}
            disabled={!canEdit}
            on:change={() => (poseTocada = true)}
          >
            {#if poseNode === ''}
              <option value="" disabled>— elige un nodo —</option>
            {/if}
            {#each nodosOrdenados as n (n.label)}
              <option value={n.label}>{n.label}</option>
            {/each}
          </select>
        </div>

        <div class="pose-row">
          <span class="pose-label">Orientación</span>
          <div class="pose-orient">
            {#each ORIENTACIONES as o (o.theta)}
              <button
                class="pose-orient-btn {poseTheta === o.theta ? 'pose-orient-btn--active' : ''}"
                disabled={!canEdit}
                title="{o.nombre} ({o.theta}°)"
                on:click={() => { poseTheta = o.theta; poseTocada = true; }}
              >
                <span class="pose-orient-flecha">{o.flecha}</span>
                <span class="pose-orient-nombre">{o.nombre}</span>
              </button>
            {/each}
          </div>
        </div>

        <button
          class="pose-apply-btn"
          disabled={!canEdit || !poseNode || !poseSinAplicar}
          title={canEdit ? 'Pone a cero la odometría de la ESP32 y fija este origen' : 'Requiere MQTT conectado'}
          on:click={aplicarPoseInicial}
        >
          FIJAR POSE INICIAL
        </button>

        {#if !canEdit}
          <div class="pose-status pose-status--muted">Requiere MQTT conectado</div>
        {:else if initialPose && !initialPose.ok}
          <div class="pose-status pose-status--fail">✕ {initialPose.mensaje}</div>
        {:else if initialPose}
          <div class="pose-status pose-status--ok">
            Vigente: nodo <strong>{initialPose.nodo}</strong> ·
            {ORIENTACIONES.find(o => o.theta === initialPose.theta)?.nombre ?? '—'}
            ({initialPose.theta}°) · origen ({initialPose.x0}, {initialPose.y0}) cm
          </div>
        {:else}
          <div class="pose-status pose-status--muted">Esperando pose del planificador…</div>
        {/if}

        {#if poseSinAplicar && canEdit}
          <div class="pose-status pose-status--pending">Cambios sin aplicar</div>
        {/if}
      </div>

      <!-- Tablero de nodos tipo ascensor (5×6) -->
      <div class="new-mission-card">
        <div class="card-title">ASIGNACIÓN DE OBJETIVO</div>
        <div class="elevator-panel">
          {#each [4, 3, 2, 1, 0] as row}
            <div class="elevator-row">
              {#each [0, 1, 2, 3, 4, 5] as col}
                {@const label = `${col}${row}`}
                {#if nodesByLabel.has(label)}
                  <button
                    class="elevator-btn {selectedNode === label ? 'elevator-btn--active' : ''} {robotNode?.label === label ? 'elevator-btn--robot' : ''} {blockedNode === label ? 'elevator-btn--blocked' : ''}"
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
  
  /* ── MODO EDITOR ─────────────────────────────────────────── */
  .map-card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
  }
  .edit-actions {
    display: flex;
    gap: 0.4rem;
    margin-bottom: 1rem;
  }
  .edit-btn {
    font-family: inherit;
    font-size: 0.58rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    padding: 0.4rem 0.7rem;
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: all 0.2s ease;
    outline: none;
    background: transparent;
    white-space: nowrap;
  }
  .edit-btn:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
  .edit-btn--start {
    color: #2e78d6;
    border: 1px solid rgba(46, 120, 214, 0.4);
  }
  .edit-btn--start:hover:not(:disabled) {
    background: rgba(46, 120, 214, 0.12);
    border-color: #2e78d6;
  }
  .edit-btn--save {
    color: var(--secondary);
    border: 1px solid rgba(125, 255, 162, 0.4);
  }
  .edit-btn--save:hover:not(:disabled) {
    background: rgba(125, 255, 162, 0.12);
    border-color: var(--secondary);
  }
  .edit-btn--cancel {
    color: var(--on-surface-variant);
    border: 1px solid rgba(176, 198, 255, 0.2);
  }
  .edit-btn--cancel:hover {
    background: rgba(176, 198, 255, 0.08);
  }

  .edit-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 0.6rem;
    padding: 0.5rem 0.7rem;
    border-radius: var(--radius-sm);
    background: rgba(46, 120, 214, 0.08);
    border: 1px solid rgba(46, 120, 214, 0.2);
    font-size: 0.62rem;
    color: var(--on-surface-variant);
    letter-spacing: 0.03em;
  }
  .edit-hint strong {
    font-family: var(--font-mono, 'Courier New', monospace);
    color: #2e78d6;
  }
  .edit-counters { display: flex; gap: 0.4rem; flex-shrink: 0; }
  .edit-count {
    font-family: var(--font-mono, 'Courier New', monospace);
    font-size: 0.6rem;
    font-weight: 700;
    padding: 0.1rem 0.35rem;
    border-radius: 3px;
  }
  .edit-count--add { color: var(--secondary); background: rgba(125, 255, 162, 0.12); }
  .edit-count--del { color: #ff453a; background: rgba(255, 69, 58, 0.12); }

  .edit-error, .edit-ack {
    margin-bottom: 0.6rem;
    padding: 0.4rem 0.7rem;
    border-radius: var(--radius-sm);
    font-size: 0.62rem;
    letter-spacing: 0.03em;
  }
  .edit-error, .edit-ack--fail {
    color: #ff453a;
    background: rgba(255, 69, 58, 0.1);
    border: 1px solid rgba(255, 69, 58, 0.25);
  }
  .edit-ack--ok {
    color: var(--secondary);
    background: rgba(125, 255, 162, 0.1);
    border: 1px solid rgba(125, 255, 162, 0.25);
  }
  .edit-ack--pending {
    color: #2e78d6;
    background: rgba(46, 120, 214, 0.1);
    border: 1px solid rgba(46, 120, 214, 0.25);
  }
  .edit-ack--warn {
    color: #ffcc00;
    background: rgba(255, 204, 0, 0.1);
    border: 1px solid rgba(255, 204, 0, 0.28);
  }
  .map-editing {
    border-color: rgba(46, 120, 214, 0.35) !important;
  }

  /* Estilos de aristas y nodos */
  .map-edge {
    stroke-linecap: round;
    transition: stroke 0.3s, opacity 0.3s;
  }
  /* Zona de click generosa e invisible: la arista visible es muy fina para apuntarle */
  .map-edge-hit {
    stroke: transparent;
    stroke-width: 16px;
    stroke-linecap: round;
    cursor: pointer;
  }
  .map-edge-hit:focus-visible {
    stroke: rgba(176, 198, 255, 0.25);
    outline: none;
  }
  /* Arista trazada en el borrador, aún sin guardar */
  .map-edge--added {
    stroke: var(--secondary);
    stroke-width: 3px;
    stroke-dasharray: 6 5;
    opacity: 0.9;
  }
  /* Arista quitada en el borrador: sigue visible para poder restaurarla */
  .map-edge--removed {
    stroke: #ff453a;
    stroke-width: 2px;
    stroke-dasharray: 2 6;
    opacity: 0.5;
  }
  /* Conexión transitable del laberinto */
  .map-edge--base {
    stroke: #2e78d6;
    stroke-width: 3px;
    opacity: 0.4;
  }
  /* Arista inutilizable: toca el nodo bloqueado por un obstáculo */
  .map-edge--blocked {
    stroke: #ff453a;
    stroke-width: 1.5px;
    stroke-dasharray: 4 4;
    opacity: 0.35;
  }

  /* Los adornos nunca deben robarle el click a nodos y aristas del editor */
  .map-route,
  .map-route-halo,
  .map-node-dest-ring,
  .map-node-blocked-mark,
  .map-node-target,
  .map-node-text,
  .map-node-id,
  .robot-pulsing-halo,
  .robot-active-marker {
    pointer-events: none;
  }

  /* Nodo clicable en modo editor */
  .map-node-circle--editable {
    cursor: pointer;
  }
  /* Doble clase: debe ganarle a --robot/--dest/--blocked, definidas más abajo */
  .map-node-circle.map-node-circle--editable:hover {
    stroke: var(--primary);
  }
  /* Nodo origen de la arista en curso */
  .map-node-circle.map-node-circle--pending {
    stroke: var(--primary);
    stroke-width: 3.5px;
    fill: #24314f;
  }
  /* Halo sobre las celdas contiguas válidas */
  .map-node-target {
    fill: none;
    stroke: var(--primary);
    stroke-width: 1.5px;
    stroke-dasharray: 2 4;
    opacity: 0.6;
  }

  /* Ruta A* — capa base tenue + trazo animado que fluye hacia el destino */
  .map-route-halo {
    fill: none;
    stroke: var(--secondary);
    stroke-width: 7px;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.15;
  }
  .map-route {
    fill: none;
    stroke: var(--secondary);
    stroke-width: 4px;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-dasharray: 14 10;
    opacity: 0.95;
    animation: route-flow 1.2s linear infinite;
  }
  @keyframes route-flow {
    to { stroke-dashoffset: -24; }
  }

  /* Anillo del nodo destino */
  .map-node-dest-ring {
    fill: none;
    stroke: var(--secondary);
    stroke-width: 2px;
    stroke-dasharray: 3 5;
    opacity: 0.75;
    animation: dest-spin 12s linear infinite;
    transform-box: fill-box;
    transform-origin: center;
  }
  @keyframes dest-spin {
    to { transform: rotate(360deg); }
  }

  /* Aspa del nodo bloqueado */
  .map-node-blocked-mark line {
    stroke: #ff453a;
    stroke-width: 3px;
    stroke-linecap: round;
  }

  .map-node-circle {
    fill: #1a2238;
    stroke: #2e78d6;
    stroke-width: 2.5px;
    transition: fill 0.3s, stroke 0.3s;
  }
  .map-node-circle--dest {
    stroke: var(--secondary);
  }
  .map-node-circle--blocked {
    fill: #3a1a1f;
    stroke: #ff453a;
  }
  /* El robot manda sobre destino/bloqueado si coinciden */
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
  .edge-base-marker-sm {
    color: #2e78d6;
    font-weight: bold;
    font-size: 1rem;
    opacity: 0.7;
  }
  .edge-route-marker-sm {
    color: var(--secondary);
    font-weight: bold;
    font-size: 1rem;
  }
  .blocked-marker-sm {
    color: #ff453a;
    font-weight: bold;
    font-size: 0.8rem;
  }

  /* ── ESTADO DEL PLANIFICADOR ─────────────────────────────── */
  .planner-status {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem;
    margin-top: 0.6rem;
    padding-top: 0.6rem;
    border-top: 1px solid rgba(176, 198, 255, 0.08);
    font-size: 0.62rem;
    color: var(--on-surface-variant);
    letter-spacing: 0.04em;
  }
  .planner-chip {
    font-size: 0.5rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    padding: 0.15rem 0.4rem;
    border-radius: 3px;
    text-transform: uppercase;
    flex-shrink: 0;
  }
  .planner-chip--live {
    color: var(--secondary);
    background: rgba(125, 255, 162, 0.12);
    border: 1px solid rgba(125, 255, 162, 0.25);
  }
  .planner-chip--static {
    color: var(--on-surface-variant);
    background: rgba(176, 198, 255, 0.08);
    border: 1px solid rgba(176, 198, 255, 0.15);
  }
  .planner-detail strong {
    font-family: var(--font-mono, 'Courier New', monospace);
    color: var(--on-surface);
    font-weight: 700;
  }
  .planner-detail--error {
    color: #ff453a;
  }





  /* ── POSE INICIAL ────────────────────────────────────────── */
  .pose-card {
    background: var(--surface-mid);
    border-radius: var(--radius-md);
    padding: 1.25rem;
  }
  .pose-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    margin-bottom: 0.75rem;
  }
  .pose-label {
    font-size: 0.65rem;
    color: var(--on-surface-variant);
    letter-spacing: 0.05em;
    flex-shrink: 0;
  }
  .pose-select {
    font-family: var(--font-mono, 'Courier New', monospace);
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--on-surface);
    background: var(--surface-low);
    border: 1.5px solid rgba(46, 120, 214, 0.35);
    border-radius: var(--radius-sm);
    padding: 0.35rem 0.5rem;
    cursor: pointer;
    outline: none;
    min-width: 6rem;
  }
  .pose-select:disabled { opacity: 0.4; cursor: not-allowed; }
  .pose-select:focus { border-color: #2e78d6; }

  .pose-orient {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 0.4rem;
    flex: 1;
    max-width: 16rem;
  }
  .pose-orient-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.1rem;
    padding: 0.4rem 0.2rem;
    background: linear-gradient(145deg, #1e2336, #161a2b);
    border: 1.5px solid rgba(46, 120, 214, 0.35);
    border-radius: var(--radius-sm);
    color: var(--on-surface);
    cursor: pointer;
    transition: all 0.2s ease;
    outline: none;
  }
  .pose-orient-btn:disabled { opacity: 0.4; cursor: not-allowed; }
  .pose-orient-btn:hover:not(:disabled) {
    border-color: rgba(46, 120, 214, 0.7);
    transform: scale(1.05);
  }
  .pose-orient-btn--active {
    border-color: #2e78d6;
    background: linear-gradient(145deg, #1a3a6e, #162d55);
    box-shadow: 0 0 12px rgba(46, 120, 214, 0.3);
  }
  .pose-orient-flecha { font-size: 1rem; line-height: 1; font-weight: 700; }
  .pose-orient-nombre { font-size: 0.5rem; letter-spacing: 0.05em; color: var(--on-surface-variant); }
  .pose-orient-btn--active .pose-orient-nombre { color: var(--on-surface); }

  .pose-apply-btn {
    width: 100%;
    margin-top: 0.35rem;
    padding: 0.5rem;
    font-family: inherit;
    font-size: 0.6rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    color: var(--secondary);
    background: transparent;
    border: 1px solid rgba(125, 255, 162, 0.4);
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: all 0.2s ease;
    outline: none;
  }
  .pose-apply-btn:hover:not(:disabled) {
    background: rgba(125, 255, 162, 0.12);
    border-color: var(--secondary);
  }
  .pose-apply-btn:disabled { opacity: 0.35; cursor: not-allowed; }

  .pose-status {
    margin-top: 0.6rem;
    font-size: 0.62rem;
    letter-spacing: 0.03em;
    text-align: center;
  }
  .pose-status strong {
    font-family: var(--font-mono, 'Courier New', monospace);
    color: var(--on-surface);
  }
  .pose-status--ok { color: var(--on-surface-variant); }
  .pose-status--fail { color: #ff453a; }
  .pose-status--muted { color: var(--on-surface-variant); opacity: 0.6; }
  .pose-status--pending { color: #ffcc00; }

  /* Marca de la pose inicial sobre el mapa */
  .pose-inicial-marca { pointer-events: none; }
  .pose-inicial-anillo {
    fill: none;
    stroke: var(--primary);
    stroke-width: 1.5px;
    opacity: 0.45;
  }
  .pose-inicial-flecha {
    stroke: var(--primary);
    stroke-width: 2.5px;
    stroke-linecap: round;
  }
  .pose-inicial-punta { fill: var(--primary); }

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
  .elevator-btn--blocked {
    border-color: rgba(255, 69, 58, 0.45);
    color: #ff453a;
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
