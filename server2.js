require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const axios = require('axios');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));
app.use('/leaflet', express.static(path.join(__dirname, 'node_modules/leaflet/dist')));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const sesionesUsuarios = {};
const choferesConectados = {};
const viajesActivos = {};

// ==========================================
// CALCULO DE DISTANCIA Y TARIFA (LA LAGUNA)
// ==========================================

function calcularDistanciaKm(origen, destino) {
  const R = 6371; // Radio de la Tierra en km
  const dLat = (destino.lat - origen.lat) * Math.PI / 180;
  const dLng = (destino.lng - origen.lng) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(origen.lat * Math.PI / 180) * Math.cos(destino.lat * Math.PI / 180) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const distanciaLineaRecta = R * c;

  // Factor de correccion 1.35 para aproximar calles reales vs linea recta
  return Number((distanciaLineaRecta * 1.35).toFixed(1));
}

function calcularTarifaMXN(distanciaKm) {
  const tarifaMinima = 40;
  const banderazo = 25;
  const costoPorKm = 9;

  const totalCalculado = banderazo + (distanciaKm * costoPorKm);
  // Redondear al multiplo de 5 mas cercano
  const tarifaRedondeada = Math.round(totalCalculado / 5) * 5;
  return Math.max(tarifaMinima, tarifaRedondeada);
}

// ==========================================
// 1. WEBHOOK DE WHATSAPP (CONEXION CON META)
// ==========================================

app.get('/webhook', function (req, res) {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.VERIFY_TOKEN) {
    console.log('Webhook verificado correctamente por Meta');
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

app.post('/webhook', async function (req, res) {
  res.sendStatus(200);

  const body = req.body;
  if (body.object !== 'whatsapp_business_account') return;

  const entry = body.entry && body.entry[0];
  const changes = entry && entry.changes && entry.changes[0];
  const value = changes && changes.value;

  if (value && value.statuses) {
    console.log('⚠️ ESTATUS DE ENTREGA DE META:', JSON.stringify(value.statuses, null, 2));
  }

  const message = value && value.messages && value.messages[0];

  if (!message) return;

  const telefono = message.from;
  const tipoMensaje = message.type;

  console.log('Mensaje recibido de: ' + telefono + ' | Tipo: ' + tipoMensaje);

  if (!sesionesUsuarios[telefono]) {
    sesionesUsuarios[telefono] = { estado: 'INICIO' };
  }

  const sesion = sesionesUsuarios[telefono];

  try {
    if (tipoMensaje === 'text' && message.text.body.toLowerCase().trim() === 'cancelar') {
      sesionesUsuarios[telefono] = { estado: 'INICIO' };
      await enviarTextoWhatsApp(telefono, 'Proceso cancelado. Escribe "Hola" cuando necesites un viaje.');
      return;
    }

    if (sesion.estado === 'INICIO') {
      sesion.estado = 'ESPERANDO_ORIGEN';
      await enviarTextoWhatsApp(
        telefono,
        'Hola, bienvenido.\n\nPor favor mandame tu ubicacion actual usando el clip de WhatsApp -> Ubicacion -> Enviar mi ubicacion actual.'
      );
    } else if (sesion.estado === 'ESPERANDO_ORIGEN') {
      if (tipoMensaje === 'location') {
        sesion.origen = {
          lat: message.location.latitude,
          lng: message.location.longitude
        };
        sesion.estado = 'ESPERANDO_DESTINO';
        await enviarTextoWhatsApp(
          telefono,
          'Ubicacion recibida.\n\nAhora mandame en el mapa a donde vas usando el clip -> Ubicacion.'
        );
      } else {
        await enviarTextoWhatsApp(telefono, 'Por favor usa el clip y selecciona Ubicacion para saber donde recogerte.');
      }
    } else if (sesion.estado === 'ESPERANDO_DESTINO') {
      if (tipoMensaje === 'location') {
        sesion.destino = {
          lat: message.location.latitude,
          lng: message.location.longitude
        };
        sesion.estado = 'CONFIRMANDO_OFERTA';

        const distanciaKm = calcularDistanciaKm(sesion.origen, sesion.destino);
        const tarifaBase = calcularTarifaMXN(distanciaKm);
        const tarifaRapida = tarifaBase + 10;

        sesion.distanciaKm = distanciaKm;
        sesion.tarifaBase = tarifaBase;
        sesion.tarifaRapida = tarifaRapida;

        await enviarBotonesWhatsApp(
          telefono,
          'Distancia estimada: ~' + distanciaKm + ' km.\nLa tarifa sugerida para tu ruta es de $' + tarifaBase + ' MXN (Efectivo).\n\nCuanto deseas ofrecer al conductor?',
          [
            { id: 'OFERTA_BASE', title: 'Ofertar $' + tarifaBase },
            { id: 'OFERTA_RAPIDA', title: 'Ofertar $' + tarifaRapida },
            { id: 'CANCELAR', title: 'Cancelar' }
          ]
        );
      } else {
        await enviarTextoWhatsApp(telefono, 'Por ahora mandame el pin de tu destino en el mapa.');
      }
    } else if (sesion.estado === 'CONFIRMANDO_OFERTA' && tipoMensaje === 'interactive') {
      const botonId = message.interactive.button_reply.id;

      if (botonId === 'CANCELAR') {
        sesionesUsuarios[telefono] = { estado: 'INICIO' };
        await enviarTextoWhatsApp(telefono, 'Viaje cancelado.');
        return;
      }

      const montoFinal = botonId === 'OFERTA_RAPIDA' ? sesion.tarifaRapida : sesion.tarifaBase;
      const pinSeguridad = Math.floor(1000 + Math.random() * 9000);
      const idViajeNuevo = 'VJ-' + Date.now();

      sesion.pin = pinSeguridad;
      sesion.oferta = montoFinal;
      sesion.idViaje = idViajeNuevo;

      const solicitudViaje = {
        idViaje: idViajeNuevo,
        pasajeroTelefono: telefono,
        origen: sesion.origen,
        destino: sesion.destino,
        distanciaKm: sesion.distanciaKm,
        oferta: montoFinal
      };

      sesion.estado = 'BUSCANDO_CHOFER';
      await enviarTextoWhatsApp(
        telefono,
        'Publicando tu oferta de $' + montoFinal + ' MXN (~' + sesion.distanciaKm + ' km) a los conductores cercanos...\n\nTu PIN de seguridad para abordar sera: ' + pinSeguridad
      );

      io.emit('nueva_oferta_viaje', solicitudViaje);
    }
  } catch (error) {
    console.error('Error procesando mensaje:', error.response ? error.response.data : error.message);
  }
});

// ==========================================
// 2. WEBSOCKETS (PWA CONDUCTORES Y RASTREO)
// ==========================================

io.on('connection', function (socket) {
  console.log('Nueva conexion WebSocket: ' + socket.id);

  socket.on('actualizar_gps_chofer', function (data) {
    choferesConectados[data.idChofer] = Object.assign({}, data, { socketId: socket.id });

    if (data.idViajeActivo) {
      io.to(data.idViajeActivo).emit('ubicacion_auto_en_vivo', {
        lat: data.lat,
        lng: data.lng
      });
    }
  });

  socket.on('aceptar_viaje', async function (data) {
    console.log('Viaje ' + data.idViaje + ' aceptado por ' + data.choferNombre);

    const sesionPasajero = sesionesUsuarios[data.pasajeroTelefono];
    viajesActivos[data.idViaje] = {
      pasajeroTelefono: data.pasajeroTelefono,
      origen: sesionPasajero ? sesionPasajero.origen : { lat: 25.5364, lng: -103.5245 },
      destino: sesionPasajero ? sesionPasajero.destino : null,
      pin: sesionPasajero ? sesionPasajero.pin : 1234,
      oferta: sesionPasajero ? sesionPasajero.oferta : 55,
      choferNombre: data.choferNombre,
      auto: data.auto,
      placas: data.placas,
      estado: 'EN_CAMINO'
    };

    socket.broadcast.emit('viaje_tomado', { idViaje: data.idViaje });

    const baseUrl = process.env.MODO_SIMULADOR === 'true'
      ? 'http://localhost:' + process.env.PORT
      : 'https://tudominio.com';
    const linkRastreo = baseUrl + '/rastreo/' + data.idViaje;

    await enviarTextoWhatsApp(
      data.pasajeroTelefono,
      'Conductor asignado:\n\nChofer: ' + data.choferNombre + '\nAuto: ' + data.auto + '\nPlacas: ' + data.placas + '\n\nSigue su llegada en vivo aqui:\n' + linkRastreo
    );
  });

  socket.on('validar_pin', async function (data) {
    const viaje = viajesActivos[data.idViaje];
    if (!viaje) return;

    if (String(viaje.pin) === String(data.pinIngresado).trim()) {
      viaje.estado = 'EN_CURSO';
      socket.emit('resultado_pin', { exito: true });
      io.to(data.idViaje).emit('estado_viaje_actualizado', { estado: 'EN_CURSO' });

      await enviarTextoWhatsApp(
        viaje.pasajeroTelefono,
        '✅ PIN verificado. Tu viaje ha comenzado. ¡Buen camino!'
      );
    } else {
      socket.emit('resultado_pin', { exito: false, mensaje: 'PIN incorrecto. Pídelo nuevamente al pasajero.' });
    }
  });

  socket.on('finalizar_viaje', async function (data) {
    const viaje = viajesActivos[data.idViaje];
    if (!viaje) return;

    io.to(data.idViaje).emit('estado_viaje_actualizado', { estado: 'FINALIZADO' });

    if (sesionesUsuarios[viaje.pasajeroTelefono]) {
      sesionesUsuarios[viaje.pasajeroTelefono] = { estado: 'INICIO' };
    }

    await enviarTextoWhatsApp(
      viaje.pasajeroTelefono,
      '🏁 Has llegado a tu destino.\nTotal pagado en efectivo: $' + viaje.oferta + ' MXN.\n\n¡Gracias por viajar con nosotros! Escribe "Hola" cuando necesites otro viaje.'
    );

    delete viajesActivos[data.idViaje];
  });

  socket.on('unirse_rastreo', function (idViaje) {
    socket.join(idViaje);
  });

  socket.on('disconnect', function () {
    console.log('Desconectado: ' + socket.id);
  });
});

// ==========================================
// 3. FUNCIONES AUXILIARES PARA API DE META
// ==========================================

function obtenerUrlMeta() {
  const host = 'graph.' + 'facebook.com';
  return 'https://' + host + '/v21.0/' + process.env.PHONE_NUMBER_ID + '/messages';
}

async function enviarTextoWhatsApp(to, text) {
  if (process.env.MODO_SIMULADOR === 'true') {
    console.log('\n🤖 [BOT A ' + to + ']:\n' + text + '\n');
    return;
  }

  const url = obtenerUrlMeta();
  const numeroDestino = to.replace(/^521/, '52');
  const resMeta = await axios.post(
    url,
    {
      messaging_product: 'whatsapp',
      to: numeroDestino,
      type: 'text',
      text: { body: text }
    },
    {
      headers: {
        Authorization: 'Bearer ' + process.env.WHATSAPP_TOKEN
      }
    }
  );
  console.log('Enviado a WhatsApp:', JSON.stringify(resMeta.data));
}

async function enviarBotonesWhatsApp(to, bodyText, buttons) {
  if (process.env.MODO_SIMULADOR === 'true') {
    const listaBotones = buttons.map(function (b) {
      return '[' + b.id + ': ' + b.title + ']';
    }).join('  ');
    console.log('\n🤖 [BOT A ' + to + ']:\n' + bodyText + '\n👉 BOTONES: ' + listaBotones + '\n');
    return;
  }

  const url = obtenerUrlMeta();
  const numeroDestino = to.replace(/^521/, '52');
  const formattedButtons = buttons.map(function (btn) {
    return {
      type: 'reply',
      reply: { id: btn.id, title: btn.title }
    };
  });

  const resMeta = await axios.post(
    url,
    {
      messaging_product: 'whatsapp',
      to: numeroDestino,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: bodyText },
        action: { buttons: formattedButtons }
      }
    },
    {
      headers: {
        Authorization: 'Bearer ' + process.env.WHATSAPP_TOKEN
      }
    }
  );
  console.log('Botones enviados a WhatsApp:', JSON.stringify(resMeta.data));
}

// ==========================================
// 4. RUTAS PARA EL MAPA DE RASTREO EN VIVO
// ==========================================

app.get('/rastreo/:idViaje', function (req, res) {
  res.sendFile(path.join(__dirname, 'public', 'rastreo.html'));
});

app.get('/api/viaje/:idViaje', function (req, res) {
  const viaje = viajesActivos[req.params.idViaje];
  if (!viaje) return res.status(404).json({ error: 'Viaje no encontrado' });
  res.json(viaje);
});

server.listen(process.env.PORT, function () {
  console.log('Servidor corriendo en puerto ' + process.env.PORT);
});
