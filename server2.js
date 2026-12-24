require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');

const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static('public'));
app.use(express.static(__dirname));
app.use('/leaflet', express.static(path.join(__dirname, 'node_modules/leaflet/dist')));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

// ==========================================
// 0. CONEXION A MONGODB Y MODELOS DE DATOS
// ==========================================

if (process.env.MONGODB_URI) {
  mongoose.connect(process.env.MONGODB_URI)
    .then(() => console.log('✅ Conectado exitosamente a MongoDB Atlas'))
    .catch((err) => console.error('❌ Error conectando a MongoDB:', err.message));
} else {
  console.warn('⚠️ MONGODB_URI no esta configurada.');
}

const ChoferSchema = new mongoose.Schema({
  idChofer: { type: String, unique: true, required: true },
  choferNombre: String,
  telefono: String,
  auto: String,
  placas: String,
  qrImagen: String,
  aprobado: { type: Boolean, default: false },
  fechaRegistro: { type: Date, default: Date.now },
  ultimaConexion: { type: Date, default: Date.now }
});

const ViajeSchema = new mongoose.Schema({
  idViaje: { type: String, unique: true, required: true },
  pasajeroTelefono: String,
  origen: { lat: Number, lng: Number },
  destino: { lat: Number, lng: Number },
  distanciaKm: String,
  oferta: Number,
  pin: Number,
  idChofer: String,
  choferNombre: String,
  auto: String,
  placas: String,
  estado: { type: String, default: 'SOLICITADO' },
  fechaSolicitud: { type: Date, default: Date.now },
  fechaInicio: Date,
  fechaFin: Date
});

const Chofer = mongoose.model('Chofer', ChoferSchema);
const Viaje = mongoose.model('Viaje', ViajeSchema);

const sesionesUsuarios = {};
const choferesConectados = {};
const viajesActivos = {};

function buscarArchivoHtml(nombreArchivo) {
  const rutaEnPublic = path.join(__dirname, 'public', nombreArchivo);
  if (fs.existsSync(rutaEnPublic)) return rutaEnPublic;
  const rutaEnRaiz = path.join(__dirname, nombreArchivo);
  if (fs.existsSync(rutaEnRaiz)) return rutaEnRaiz;
  return null;
}

const SVG_LOGO_CONTENIDO = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">',
  '  <rect width="256" height="256" rx="56" fill="#0b1633"/>',
  '  <path d="M128 36c-43 0-78 35-78 78 0 35 23 65 55 74l23 36 23-36c32-9 55-39 55-74 0-43-35-78-78-78z" fill="#ffffff"/>',
  '  <path d="M158 106h-30v19h15c-3 10-12 17-23 17-15 0-26-11-26-26s11-26 26-26c7 0 14 3 19 8l14-14c-8-8-20-13-33-13-25 0-45 20-45 45s20 45 45 45c23 0 41-17 44-40v-15h-6z" fill="#0b1633"/>',
  '</svg>'
].join('');

app.get('/logo.svg', function (req, res) {
  res.setHeader('Content-Type', 'image/svg+xml');
  res.send(SVG_LOGO_CONTENIDO);
});

// ==========================================
// 1. PAGINA DE INICIO Y CALCULO DE TARIFA
// ==========================================

app.get('/', function (req, res) {
  const telefonoBot = process.env.NUMERO_WHATSAPP_PUBLICO || '528712437033';
  const linkWhatsapp = 'https://' + 'wa.me/' + telefonoBot + '?text=Hola';

  const html = [
    '<!DOCTYPE html>',
    '<html lang="es">',
    '<head>',
    '  <meta charset="UTF-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '  <title>GusDrive - Transporte Digital</title>',
    '  <link rel="icon" type="image/svg+xml" href="/logo.svg">',
    '  <style>',
    '    * { box-sizing: border-box; }',
    '    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #121212; color: #fff; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; }',
    '    .card { background: #1e1e1e; border: 1px solid #333; border-radius: 16px; padding: 28px 24px; max-width: 400px; width: 100%; text-align: center; }',
    '    .logo-box { width: 88px; height: 88px; margin: 0 auto 16px; border-radius: 20px; overflow: hidden; box-shadow: 0 6px 18px rgba(0,0,0,0.5); }',
    '    .logo-box svg { width: 100%; height: 100%; display: block; }',
    '    h1 { color: #00e676; margin: 0 0 8px; font-size: 28px; }',
    '    p { color: #bbb; font-size: 15px; line-height: 1.5; margin-bottom: 24px; }',
    '    .badge { display: inline-block; background: #16261c; color: #00e676; border: 1px solid #00e676; padding: 4px 12px; border-radius: 20px; font-size: 12px; font-weight: bold; margin-bottom: 14px; }',
    '    .btn { display: block; width: 100%; padding: 15px; border-radius: 10px; text-decoration: none; font-weight: bold; font-size: 16px; margin-bottom: 12px; }',
    '    .btn-chofer { background: #00e676; color: #000; }',
    '    .btn-wa { background: #25d366; color: #000; }',
    '    .btn-admin { background: #2c2c2c; color: #aaa; font-size: 14px; padding: 12px; }',
    '    .footer { font-size: 12px; color: #666; margin-top: 16px; }',
    '  </style>',
    '</head>',
    '<body>',
    '  <div class="card">',
    '    <div class="logo-box">' + SVG_LOGO_CONTENIDO + '</div>',
    '    <div class="badge">🟢 Servidor en línea • La Laguna</div>',
    '    <h1>GusDrive</h1>',
    '    <p>Plataforma de transporte digital. Pide tu viaje directo por WhatsApp o conéctate como conductor certificado.</p>',
    '    <a href="/chofer.html" class="btn btn-chofer">🚕 Entrar al Panel de Conductor</a>',
    '    <a href="' + linkWhatsapp + '" target="_blank" class="btn btn-wa">💬 Pedir viaje por WhatsApp</a>',
    '    <a href="/admin.html" class="btn btn-admin">📊 Panel de Administración</a>',
    '    <div class="footer">Servicio Público Digital • Base de datos activa</div>',
    '  </div>',
    '</body>',
    '</html>'
  ].join('\n');

  res.send(html);
});

app.get('/chofer.html', function (req, res) {
  const archivo = buscarArchivoHtml('chofer.html');
  if (archivo) res.sendFile(archivo);
  else res.status(404).send('No se encontro chofer.html');
});

app.get('/admin.html', function (req, res) {
  const archivo = buscarArchivoHtml('admin.html');
  if (archivo) res.sendFile(archivo);
  else res.status(404).send('No se encontro admin.html');
});

function calcularDistanciaKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c * 1.35;
}

function calcularTarifaSugerida(origen, destino) {
  const km = calcularDistanciaKm(origen.lat, origen.lng, destino.lat, destino.lng);
  let total = 25 + (km * 9);
  if (total < 40) total = 40;
  const tarifaRedondeada = Math.round(total / 5) * 5;
  return {
    km: km.toFixed(1),
    tarifaBase: tarifaRedondeada,
    tarifaRapida: tarifaRedondeada + 10
  };
}

// ==========================================
// 2. API REST (CHOFERES, VIAJES Y ADMIN)
// ==========================================

app.post('/api/choferes', async function (req, res) {
  try {
    const datos = req.body;
    if (!datos.idChofer) return res.status(400).json({ error: 'Falta idChofer' });

    if (mongoose.connection.readyState === 1) {
      let chofer = await Chofer.findOne({ idChofer: datos.idChofer });
      if (chofer) {
        chofer.choferNombre = datos.choferNombre;
        chofer.telefono = datos.telefono;
        chofer.auto = datos.auto;
        chofer.placas = datos.placas;
        if (datos.qrImagen) chofer.qrImagen = datos.qrImagen;
        chofer.ultimaConexion = new Date();
        await chofer.save();
      } else {
        chofer = await Chofer.create({
          idChofer: datos.idChofer,
          choferNombre: datos.choferNombre,
          telefono: datos.telefono,
          auto: datos.auto,
          placas: datos.placas,
          qrImagen: datos.qrImagen || '',
          aprobado: false
        });
      }
      return res.json({ ok: true, chofer });
    }
    res.json({ ok: true, chofer: Object.assign({}, datos, { aprobado: true }) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/choferes/:idChofer', async function (req, res) {
  try {
    if (mongoose.connection.readyState === 1) {
      const chofer = await Chofer.findOne({ idChofer: req.params.idChofer }).lean();
      if (!chofer) return res.status(404).json({ error: 'No encontrado' });
      return res.json(chofer);
    }
    res.json({ aprobado: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/viajes/:idViaje/finalizar', async function (req, res) {
  try {
    const idViaje = req.params.idViaje;
    let viaje = viajesActivos[idViaje];
    if (!viaje && mongoose.connection.readyState === 1) {
      viaje = await Viaje.findOne({ idViaje: idViaje }).lean();
    }

    if (mongoose.connection.readyState === 1) {
      await Viaje.findOneAndUpdate(
        { idViaje: idViaje },
        { estado: 'FINALIZADO', fechaFin: new Date() }
      );
    }

    io.to(idViaje).emit('estado_viaje_actualizado', { estado: 'FINALIZADO' });

    if (viaje) {
      if (sesionesUsuarios[viaje.pasajeroTelefono]) {
        sesionesUsuarios[viaje.pasajeroTelefono] = { estado: 'INICIO' };
      }
      await enviarTextoWhatsApp(
        viaje.pasajeroTelefono,
        '🏁 Has llegado a tu destino.\nTotal pagado en efectivo: $' + viaje.oferta + ' MXN.\n\n¡Gracias por viajar con GusDrive! Escribe "Hola" cuando necesites otro viaje.'
      );
    }

    delete viajesActivos[idViaje];
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function verificarClaveAdmin(req, res) {
  const clave = req.query.clave || (req.body && req.body.clave) || '';
  const claveEsperada = process.env.ADMIN_PASSWORD || process.env.VERIFY_TOKEN;
  if (clave !== claveEsperada) {
    res.status(401).json({ error: 'Contraseña de administrador incorrecta' });
    return false;
  }
  return true;
}

app.get('/api/admin/resumen', async function (req, res) {
  if (!verificarClaveAdmin(req, res)) return;
  try {
    if (mongoose.connection.readyState === 1) {
      const choferes = await Chofer.find().sort({ fechaRegistro: -1 }).lean();
      const viajes = await Viaje.find().sort({ fechaSolicitud: -1 }).limit(100).lean();
      return res.json({ choferes, viajes });
    }
    res.json({ choferes: [], viajes: [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/choferes/aprobar', async function (req, res) {
  if (!verificarClaveAdmin(req, res)) return;
  try {
    const id = req.body.id;
    if (mongoose.connection.readyState === 1) {
      const chofer = await Chofer.findOneAndUpdate(
        { $or: [{ idChofer: id }, { _id: mongoose.isValidObjectId(id) ? id : null }] },
        { aprobado: true },
        { new: true }
      );
      if (chofer) io.emit('chofer_aprobado', { idChofer: chofer.idChofer });
      return res.json({ ok: true, chofer });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/choferes/eliminar', async function (req, res) {
  if (!verificarClaveAdmin(req, res)) return;
  try {
    const id = req.body.id;
    if (mongoose.connection.readyState === 1) {
      await Chofer.deleteOne({ $or: [{ idChofer: id }, { _id: mongoose.isValidObjectId(id) ? id : null }] });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/viajes/eliminar', async function (req, res) {
  if (!verificarClaveAdmin(req, res)) return;
  try {
    const id = req.body.id;
    if (mongoose.connection.readyState === 1) {
      await Viaje.deleteOne({ $or: [{ idViaje: id }, { _id: mongoose.isValidObjectId(id) ? id : null }] });
    }
    delete viajesActivos[id];
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 3. WEBHOOK DE WHATSAPP (CONEXION CON META)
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
        'Hola, bienvenido a GusDrive.\n\nPor favor mandame tu ubicacion actual usando el clip de WhatsApp -> Ubicacion -> Enviar mi ubicacion actual.'
      );
    } else if (sesion.estado === 'ESPERANDO_ORIGEN') {
      if (tipoMensaje === 'location') {
        sesion.origen = { lat: message.location.latitude, lng: message.location.longitude };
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
        sesion.destino = { lat: message.location.latitude, lng: message.location.longitude };
        sesion.estado = 'CONFIRMANDO_OFERTA';

        const calculo = calcularTarifaSugerida(sesion.origen, sesion.destino);
        sesion.distanciaKm = calculo.km;
        sesion.tarifaBase = calculo.tarifaBase;
        sesion.tarifaRapida = calculo.tarifaRapida;

        await enviarBotonesWhatsApp(
          telefono,
          'Distancia estimada: ' + calculo.km + ' km.\nLa tarifa sugerida para tu ruta es de $' + calculo.tarifaBase + ' MXN (Efectivo).\n\nCuanto deseas ofrecer al conductor?',
          [
            { id: 'OFERTA_BASE', title: 'Ofertar $' + calculo.tarifaBase },
            { id: 'OFERTA_RAPIDA', title: 'Ofertar $' + calculo.tarifaRapida },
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

      if (mongoose.connection.readyState === 1) {
        await Viaje.create({
          idViaje: idViajeNuevo,
          pasajeroTelefono: telefono,
          origen: sesion.origen,
          destino: sesion.destino,
          distanciaKm: sesion.distanciaKm,
          oferta: montoFinal,
          pin: pinSeguridad,
          estado: 'SOLICITADO'
        });
      }

      sesion.estado = 'BUSCANDO_CHOFER';
      await enviarTextoWhatsApp(
        telefono,
        'Publicando tu oferta de $' + montoFinal + ' MXN a los conductores cercanos...\n\nTu PIN de seguridad para abordar sera: ' + pinSeguridad
      );

      io.emit('nueva_oferta_viaje', solicitudViaje);
    }
  } catch (error) {
    console.error('Error procesando mensaje:', error.response ? error.response.data : error.message);
  }
});

// ==========================================
// 4. WEBSOCKETS (PWA CONDUCTORES Y RASTREO)
// ==========================================

io.on('connection', function (socket) {
  socket.on('actualizar_gps_chofer', function (data) {
    choferesConectados[data.idChofer] = Object.assign({}, data, { socketId: socket.id });
    if (data.idViajeActivo) {
      io.to(data.idViajeActivo).emit('ubicacion_auto_en_vivo', { lat: data.lat, lng: data.lng });
    }
  });

  socket.on('aceptar_viaje', async function (data) {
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

    if (mongoose.connection.readyState === 1) {
      await Viaje.findOneAndUpdate(
        { idViaje: data.idViaje },
        {
          idChofer: data.idChofer || '',
          choferNombre: data.choferNombre,
          auto: data.auto,
          placas: data.placas,
          estado: 'EN_CAMINO'
        }
      );
    }

    socket.broadcast.emit('viaje_tomado', { idViaje: data.idViaje });

    const baseUrl = process.env.DOMINIO_PUBLICO || 'https://gusdriveapp.com';
    const linkRastreo = baseUrl + '/rastreo/' + data.idViaje;

    await enviarTextoWhatsApp(
      data.pasajeroTelefono,
      'Conductor asignado:\n\nChofer: ' + data.choferNombre + '\nAuto: ' + data.auto + '\nPlacas: ' + data.placas + '\n\nSigue su llegada en vivo aqui:\n' + linkRastreo
    );
  });

  socket.on('validar_pin', async function (data) {
    let viaje = viajesActivos[data.idViaje];
    if (!viaje && mongoose.connection.readyState === 1) {
      viaje = await Viaje.findOne({ idViaje: data.idViaje }).lean();
      if (viaje) viajesActivos[data.idViaje] = viaje;
    }
    if (!viaje) return;

    if (String(viaje.pin) === String(data.pinIngresado).trim()) {
      viaje.estado = 'EN_CURSO';
      socket.emit('resultado_pin', { exito: true });
      io.to(data.idViaje).emit('estado_viaje_actualizado', { estado: 'EN_CURSO' });

      if (mongoose.connection.readyState === 1) {
        await Viaje.findOneAndUpdate(
          { idViaje: data.idViaje },
          { estado: 'EN_CURSO', fechaInicio: new Date() }
        );
      }

      await enviarTextoWhatsApp(
        viaje.pasajeroTelefono,
        '✅ PIN verificado. Tu viaje ha comenzado. ¡Buen camino!'
      );
    } else {
      socket.emit('resultado_pin', { exito: false, mensaje: 'PIN incorrecto. Pídelo nuevamente al pasajero.' });
    }
  });

  socket.on('unirse_rastreo', function (idViaje) {
    socket.join(idViaje);
  });
});

// ==========================================
// 5. FUNCIONES AUXILIARES PARA API DE META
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
  await axios.post(
    url,
    {
      messaging_product: 'whatsapp',
      to: numeroDestino,
      type: 'text',
      text: { body: text }
    },
    { headers: { Authorization: 'Bearer ' + process.env.WHATSAPP_TOKEN } }
  );
}

async function enviarBotonesWhatsApp(to, bodyText, buttons) {
  if (process.env.MODO_SIMULADOR === 'true') {
    const listaBotones = buttons.map(b => '[' + b.id + ': ' + b.title + ']').join('  ');
    console.log('\n🤖 [BOT A ' + to + ']:\n' + bodyText + '\n👉 BOTONES: ' + listaBotones + '\n');
    return;
  }

  const url = obtenerUrlMeta();
  const numeroDestino = to.replace(/^521/, '52');
  const formattedButtons = buttons.map(btn => ({
    type: 'reply',
    reply: { id: btn.id, title: btn.title }
  }));

  await axios.post(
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
    { headers: { Authorization: 'Bearer ' + process.env.WHATSAPP_TOKEN } }
  );
}

// ==========================================
// 6. RUTAS PARA EL MAPA DE RASTREO EN VIVO
// ==========================================

app.get('/rastreo/:idViaje', function (req, res) {
  const archivo = buscarArchivoHtml('rastreo.html');
  if (archivo) res.sendFile(archivo);
  else res.status(404).send('No se encontro rastreo.html');
});

app.get('/api/viaje/:idViaje', async function (req, res) {
  let viaje = viajesActivos[req.params.idViaje];
  if (!viaje && mongoose.connection.readyState === 1) {
    viaje = await Viaje.findOne({ idViaje: req.params.idViaje }).lean();
  }
  if (!viaje) return res.status(404).json({ error: 'Viaje no encontrado' });
  res.json(viaje);
});

const PUERTO = process.env.PORT || 3000;
server.listen(PUERTO, function () {
  console.log('Servidor corriendo en puerto ' + PUERTO);
});
