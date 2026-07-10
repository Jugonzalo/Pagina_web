// ============================================================
// MQTT — Cliente y tópicos del robot
// ============================================================
// Usa mqtt.js (WebSocket) para conectarse a un broker MQTT.
// Importá `mqttClient`, `mqttTopics`, `connectMQTT` y
// `disconnectMQTT` donde los necesites.
// ============================================================

import mqtt from 'mqtt';

// ── MAPA DE TÓPICOS ──────────────────────────────────────────
export const mqttTopics = {
  telemetria: {
    v_der:              'robot/telemetria/v_der',
    v_izq:              'robot/telemetria/v_izq',
    v_total:            'robot/telemetria/v_total',
    teta:               'robot/telemetria/teta',
    omega:              'robot/telemetria/omega',
    x:                  'robot/telemetria/x',
    y:                  'robot/telemetria/y',
    d_pared_der:        'robot/telemetria/d_pared_der',
    d_pared_izq:        'robot/telemetria/d_pared_izq',
    d_pared_trasera:    'robot/telemetria/d_pared_trasera',
    distancia_recorrida:'robot/telemetria/distancia_recorrida',
    pilas:              'robot/telemetria/pilas',
  },
  camara: {
    x_cam:          'robot/camara/x_cam',
    y_cam:          'robot/camara/y_cam',
    theta_cam:      'robot/camara/theta_cam',
    d_pared_cam:    'robot/camara/d_pared_cam',
    nodo_actual:    'robot/camara/nodo_actual',
    siguiente_nodo: 'robot/camara/siguiente_nodo',
    nodo_obs:       'robot/camara/nodo_obs',
    dist_obs:       'robot/camara/dist_obs',
  },
  planificador: {
    grafo:   'robot/planificador/grafo',
    ruta:    'robot/planificador/ruta',
    edicion: 'robot/planificador/edicion',
    pose_inicial: 'robot/planificador/pose_inicial',
  },
  estados: {
    conexion_esp:      'robot/estados/conectado_esp',
    conexion_firebase: 'robot/estados/conectado_firebase',
    modo_control:      'robot/estados/modo_control',
    flag_pos:          'robot/estados/flag_pos',
    flag_obstaculo:    'robot/estados/flag_pos',
    ejecutando:        'robot/estados/ejecutando',
    grabar:            'robot/estados/grabar',
    reinicio:          'robot/estados/reinicio',
  },
  comandos: {
    duty_der:    'robot/comandos/duty_der',
    duty_izq:    'robot/comandos/duty_izq',
    teta_ref:    'robot/comandos/teta_ref',
    v_der_ref:   'robot/comandos/v_der_ref',
    v_izq_ref:   'robot/comandos/v_izq_ref',
    v_total_ref: 'robot/comandos/v_total_ref',
    x_ref:       'robot/comandos/x_ref',
    y_ref:       'robot/comandos/y_ref',
    w_ref:       'robot/comandos/w_ref',
    nodo_des:    'robot/comandos/nodo_des',
    reset_0:      'robot/comandos/reset_0',
    grafo:        'robot/comandos/grafo',
    pose_inicial: 'robot/comandos/pose_inicial',
  },
};

// ── ESTADO DEL CLIENTE ────────────────────────────────────────
/** @type {import('mqtt').MqttClient | null} */
let client = null;

/** @type {Map<string, (value: string) => void>} */
const topicHandlers = new Map();

/**
 * Conecta al broker MQTT via WebSocket.
 * @param {string} brokerUrl  URL del broker, ej: 'ws://192.168.1.100:9001'
 * @param {{ username?: string, password?: string }} [opts]
 * @returns {import('mqtt').MqttClient}
 */
export function connectMQTT(brokerUrl, opts = {}) {
  if (client) return client;

  client = mqtt.connect(brokerUrl, {
    username: opts.username,
    password: opts.password,
    reconnectPeriod: 3000,
    connectTimeout: 10000,
  });

  client.on('message', (topic, payload) => {
    const handler = topicHandlers.get(topic);
    if (handler) handler(payload.toString());
  });

  return client;
}

/**
 * Desconecta el cliente MQTT y limpia los handlers.
 */
export function disconnectMQTT() {
  if (client) {
    client.end(true);
    client = null;
    topicHandlers.clear();
  }
}

/**
 * Suscribe a un tópico y registra su callback.
 *
 * `qos` por defecto es 0 (a lo sumo una vez), ideal para telemetría de alta
 * frecuencia donde solo importa el último valor. Para el plano de control del
 * planificador (grafo, ruta, ecos de edición/pose) conviene qos 1: son mensajes
 * poco frecuentes pero importantes, y con qos 0 un eco perdido dejaría la web
 * desincronizada del backend.
 * @param {string} topic
 * @param {(value: string) => void} handler
 * @param {{ qos?: 0 | 1 | 2 }} [opts]
 */
export function subscribeTopic(topic, handler, opts = {}) {
  if (!client) return;
  topicHandlers.set(topic, handler);
  client.subscribe(topic, { qos: opts.qos ?? 0 });
}

/**
 * Cancela la suscripción a un tópico.
 * @param {string} topic
 */
export function unsubscribeTopic(topic) {
  if (!client) return;
  client.unsubscribe(topic);
  topicHandlers.delete(topic);
}

/**
 * Publica un valor en un tópico MQTT.
 * @param {string} topic
 * @param {string | number} value
 * @param {{ qos?: 0 | 1 | 2 }} [opts]  qos 1 para comandos que no se pueden perder.
 */
export function publishMQTT(topic, value, opts = {}) {
  if (!client) return;
  client.publish(topic, String(value), { qos: opts.qos ?? 0 });
}

/**
 * Devuelve el cliente MQTT activo (o null si no conectado).
 * @returns {import('mqtt').MqttClient | null}
 */
export function getMqttClient() {
  return client;
}
