require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const cors = require('cors');
const axios = require('axios');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.json({
  limit: '15mb',
  verify: (req, res, buf) => {
    req.rawBody = buf;
  }
}));
app.use(express.static(path.join(__dirname, 'public')));

// ================= CONEXION MONGODB =================
const MONGODB_URI = process.env.MONGODB_URI;
if (MONGODB_URI) {
  mongoose.connect(MONGODB_URI)
    .then(() => console.log('✅ Conectado a MongoDB Atlas'))
    .catch(err => console.error('❌ Error MongoDB:', err.message));
}

// ================= MODELOS =================
const choferSchema = new mongoose.Schema({
  idChofer: { type: String, unique: true },
  nombre: String,
  telefono: String,
  nip: String,
  vehiculo: String,
  placas: String,
  numeroEconomico: String,
  fotoChofer: String,
  fotoQR: String,
  aprobado: { type: Boolean, default: false },
  estadoSuscripcion: { type: String, default: 'pendiente' }, // pendiente, activa, pausada
  planActual: { type: String, default: '' },
  stripeCustomerId: { type: String, default: '' },
  stripeSubscriptionId: { type: String, default: '' },
  fechaVencimiento: Date,
  fechaRegistro: { type: Date, default: Date.now },
  lat: Number,
  lng: Number,
  disponible: { type: Boolean, default: false }
});

const pasajeroSchema = new mongoose.Schema({
  idUsuario: { type: String, unique: true },
  plataforma: String, // whatsapp, telegram
  nombre: String,
  telefono: String,
  totalViajes: { type: Number, default: 0 },
  fechaRegistro: { type: Date, default: Date.now }
});

const viajeSchema = new mongoose.Schema({
  idViaje: { type: String, unique: true },
  plataforma: String,
  idPasajero: String,
  nombrePasajero: String,
  telefonoPasajero: String,
  origen: { lat: Number, lng: Number, direccion: String },
  destino: { lat: Number, lng: Number, direccion: String },
  tarifaOferta: Number,
  tarifaFinal: Number,
  usarTaximetro: { type: Boolean, default: false },
  pinAbordaje: String,
  estado: { type: String, default: 'pendiente' }, // pendiente, aceptado, en_curso, finalizado, cancelado
  idChofer: String,
  nombreChofer: String,
  vehiculoChofer: String,
  placasChofer: String,
  fotoChofer: String,
  mensajes: [{
    remitente: String, // pasajero, chofer
    texto: String,
    hora: { type: Date, default: Date.now }
  }],
  fechaCreacion: { type: Date, default: Date.now }
});

const Chofer = mongoose.models.Chofer || mongoose.model('Chofer', choferSchema);
const Pasajero = mongoose.models.Pasajero || mongoose.model('Pasajero', pasajeroSchema);
const Viaje = mongoose.models.Viaje || mongoose.model('Viaje', viajeSchema);

// ================= INTEGRACION STRIPE =================
try {
  const moduloStripe = require('./stripe-gusdrive');
  app.use(moduloStripe.router);
  app.post('/webhook-stripe', moduloStripe.crearWebhookStripe(Chofer));
  console.log('✅ Módulo Stripe cargado correctamente');
} catch (err) {
  console.warn('⚠️ stripe-gusdrive.js no cargado:', err.message);
}

// ================= VARIABLES BOT =================
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || 'gusdrive_verify_2026';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const MODO_SIMULADOR = process.env.MODO_SIMULADOR === 'true';
const DOMINIO_PUBLICO = process.env.DOMINIO_PUBLICO || 'https://gusdriveapp.com';
const ADMIN_PASS = process.env.ADMIN_PASS || 'GusAdmin2026';
const DEV_PIN_ELIMINAR = '8901';

const sesionesUsuarios = {};
const ofertasPendientes = {};

// ================= FUNCIONES MENSAJERIA =================
function formatearMarca(texto) {
  return texto.replace(/GusDrive(?!\s*🚕)/g, 'GusDrive 🚕');
}

async function enviarWhatsApp(para, texto, botones = null) {
  const mensajeFinal = formatearMarca(texto);
  let numeroLimpio = String(para).replace(/\D/g, '');
  if (numeroLimpio.startsWith('521') && numeroLimpio.length === 13) {
    numeroLimpio = '52' + numeroLimpio.slice(3);
  }
  if (MODO_SIMULADOR || !WHATSAPP_TOKEN || !PHONE_NUMBER_ID) {
    console.log(`[SIMULADOR WA -> ${numeroLimpio}]: ${mensajeFinal}`);
    return;
  }
  try {
    const url = `https://graph.facebook.com/v20.0/${PHONE_NUMBER_ID}/messages`;
    let payload = {
      messaging_product: 'whatsapp',
      to: numeroLimpio
    };
    if (botones && botones.length > 0) {
      payload.type = 'interactive';
      payload.interactive = {
        type: 'button',
        body: { text: mensajeFinal },
        action: {
          buttons: botones.slice(0, 3).map(b => ({
            type: 'reply',
            reply: {
              id: String(b.id).slice(0, 256),
              title: String(b.title).slice(0, 20)
            }
          }))
        }
      };
    } else {
      payload.type = 'text';
      payload.text = { body: mensajeFinal };
    }
    await axios.post(url, payload, {
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' }
    });
  } catch (err) {
    console.error('Error procesando WhatsApp:', err.response ? err.response.data : err.message);
  }
}

async function enviarTelegram(chatId, texto, botones = null) {
  const mensajeFinal = formatearMarca(texto);
  if (!TELEGRAM_BOT_TOKEN) return;
  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`;
    const payload = {
      chat_id: chatId,
      text: mensajeFinal
    };
    if (botones && botones.length > 0) {
      payload.reply_markup = {
        inline_keyboard: botones.map(b => [{ text: b.title, callback_data: b.id }])
      };
    }
    await axios.post(url, payload);
  } catch (err) {
    console.error('Error Telegram:', err.response ? err.response.data : err.message);
  }
}

async function notificarUsuario(plataforma, idUsuario, texto, botones = null) {
  if (plataforma === 'telegram') {
    await enviarTelegram(idUsuario, texto, botones);
  } else {
    await enviarWhatsApp(idUsuario, texto, botones);
  }
}

// ================= EXTRACCION COORDENADAS =================
async function extraerCoordenadasDeTexto(texto) {
  if (!texto) return null;
  const regexDirecto = /(-?\d{1,2}\.\d+)[,\s]+(-?\d{1,3}\.\d+)/;
  const matchDirecto = texto.match(regexDirecto);
  if (matchDirecto) {
    return { lat: parseFloat(matchDirecto[1]), lng: parseFloat(matchDirecto[2]) };
  }
  const urlMatch = texto.match(/(https?:\/\/[^\s]+)/);
  if (urlMatch) {
    try {
      const resp = await axios.get(urlMatch[1], { maxRedirects: 5, timeout: 5000 });
      const finalUrl = resp.request?.res?.responseUrl || '';
      const matchUrl = finalUrl.match(/@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/) ||
                       finalUrl.match(/[?&]q=(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/) ||
                       finalUrl.match(regexDirecto);
      if (matchUrl) {
        return { lat: parseFloat(matchUrl[1]), lng: parseFloat(matchUrl[2]) };
      }
    } catch (e) {}
  }
  return null;
}

function calcularDistanciaKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ================= LOGICA CONVERSACION BOT =================
async function procesarMensajeEntrante(plataforma, idUsuario, nombrePerfil, tipo, contenido) {
  const key = `${plataforma}_${idUsuario}`;
  if (!sesionesUsuarios[key]) {
    sesionesUsuarios[key] = { paso: 'inicio', plataforma, idUsuario, nombre: nombrePerfil || 'Pasajero' };
  }
  const sesion = sesionesUsuarios[key];
  if (nombrePerfil) sesion.nombre = nombrePerfil;

  try {
    await Pasajero.findOneAndUpdate(
      { idUsuario: String(idUsuario) },
      { plataforma, nombre: sesion.nombre, telefono: plataforma === 'whatsapp' ? String(idUsuario) : '' },
      { upsert: true, new: true }
    );
  } catch (e) {}

  // Verificar si tiene viaje activo para chat directo
  const viajeActivo = await Viaje.findOne({
    idPasajero: String(idUsuario),
    estado: { $in: ['aceptado', 'en_curso'] }
  });

  if (viajeActivo && tipo === 'texto') {
    const msgObj = { remitente: 'pasajero', texto: contenido, hora: new Date() };
    viajeActivo.mensajes.push(msgObj);
    await viajeActivo.save();
    io.to(viajeActivo.idViaje).emit('nuevo_mensaje_chat', {
      idViaje: viajeActivo.idViaje,
      remitente: 'pasajero',
      texto: contenido
    });
    return;
  }

  // Botones / Callbacks
  if (tipo === 'boton') {
    if (contenido.startsWith('OFERTA_')) {
      const partes = contenido.split('_');
      const valor = partes[1];
      const usarTaximetro = valor === 'TAXIMETRO';
      const monto = usarTaximetro ? 0 : parseInt(valor, 10);

      const idViaje = 'VJ-' + Date.now();
      const pin = String(Math.floor(1000 + Math.random() * 9000));
      const contactoVisible = plataforma === 'telegram' ? `${sesion.nombre} (Telegram)` : String(idUsuario);

      const nuevoViaje = await Viaje.create({
        idViaje,
        plataforma,
        idPasajero: String(idUsuario),
        nombrePasajero: sesion.nombre,
        telefonoPasajero: String(idUsuario),
        origen: sesion.origen,
        destino: sesion.destino,
        tarifaOferta: monto,
        tarifaFinal: monto,
        usarTaximetro,
        pinAbordaje: pin,
        estado: 'pendiente'
      });

      const payloadOferta = {
        idViaje,
        plataforma,
        idPasajero: String(idUsuario),
        nombrePasajero: sesion.nombre,
        contactoVisible,
        origen: sesion.origen,
        destino: sesion.destino,
        tarifa: monto,
        usarTaximetro
      };
      ofertasPendientes[idViaje] = payloadOferta;
      io.emit('nueva_solicitud_viaje', payloadOferta);

      sesion.paso = 'esperando_chofer';
      sesion.idViajeActual = idViaje;
      await notificarUsuario(
        plataforma,
        idUsuario,
        `🔍 Buscando taxis disponibles en GusDrive 🚕...\nTu PIN de abordaje será: *${pin}*\nEn un momento un conductor aceptará tu solicitud.`
      );
      return;
    }

    if (contenido.startsWith('ACEPTAR_CONTRA_')) {
      const partes = contenido.split('_');
      const idViaje = partes[2];
      const montoAcordado = parseInt(partes[3], 10);
      const idChofer = partes[4];

      const viaje = await Viaje.findOne({ idViaje });
      const chofer = await Chofer.findOne({ idChofer });
      if (!viaje || viaje.estado !== 'pendiente' || !chofer) {
        await notificarUsuario(plataforma, idUsuario, '⚠️ Esta oferta ya no está disponible.');
        return;
      }

      viaje.estado = 'aceptado';
      viaje.tarifaFinal = montoAcordado;
      viaje.usarTaximetro = false;
      viaje.idChofer = chofer.idChofer;
      viaje.nombreChofer = chofer.nombre;
      viaje.vehiculoChofer = chofer.vehiculo;
      viaje.placasChofer = chofer.placas;
      viaje.fotoChofer = chofer.fotoChofer || '';
      await viaje.save();

      delete ofertasPendientes[idViaje];
      io.emit('viaje_tomado', { idViaje, idChofer: chofer.idChofer });
      io.to(chofer.idChofer).emit('contraoferta_aceptada_pasajero', {
        idViaje,
        tarifaFinal: montoAcordado,
        contactoVisible: plataforma === 'telegram' ? `${viaje.nombrePasajero} (Telegram)` : viaje.telefonoPasajero
      });

      const linkRastreo = `${DOMINIO_PUBLICO}/rastreo.html?id=${idViaje}`;
      await notificarUsuario(
        plataforma,
        idUsuario,
        `✅ *¡Contraoferta aceptada en GusDrive 🚕!*\n\n🚕 *Unidad:* ${chofer.vehiculo} (${chofer.placas})\n👤 *Chofer:* ${chofer.nombre}\n💵 *Tarifa acordada:* $${montoAcordado} MXN\n🔐 *PIN de abordaje:* ${viaje.pinAbordaje}\n\n📍 Sigue tu taxi en vivo aquí:\n${linkRastreo}`
      );
      return;
    }

    if (contenido.startsWith('RECHAZAR_CONTRA_')) {
      const partes = contenido.split('_');
      const idViaje = partes[2];
      const idChofer = partes[3];
      io.to(idChofer).emit('contraoferta_rechazada_pasajero', { idViaje });
      await notificarUsuario(plataforma, idUsuario, '❌ Contraoferta rechazada. Seguimos buscando otro taxi para tu oferta inicial.');
      return;
    }
  }

  // Flujo paso a paso
  const txtLower = String(contenido || '').trim().toLowerCase();
  if (txtLower === 'hola' || txtLower === '/start' || txtLower === 'cancelar' || sesion.paso === 'inicio') {
    sesion.paso = 'esperando_origen';
    await notificarUsuario(
      plataforma,
      idUsuario,
      `¡Hola! Bienvenido a GusDrive 🚕. Conectamos pasajeros con taxis en Durango y La Laguna.\nAl continuar y compartir tu ubicación, aceptas nuestros Términos y Condiciones y Aviso de Privacidad disponibles en: ${DOMINIO_PUBLICO}/privacidad.html\n\n📍 Por favor mándame tu *ubicación actual* (usa el ícono de clip 📎 -> Ubicación -> Enviar mi ubicación actual).`
    );
    return;
  }

  if (sesion.paso === 'esperando_origen') {
    let coords = tipo === 'ubicacion' ? contenido : await extraerCoordenadasDeTexto(contenido);
    if (!coords) {
      await notificarUsuario(plataforma, idUsuario, '📍 No pude leer tu ubicación. Por favor usa el botón de *Ubicación* de tu chat para enviarme el pin de origen.');
      return;
    }
    sesion.origen = { lat: coords.lat, lng: coords.lng, direccion: 'Ubicación de origen' };
    sesion.paso = 'esperando_destino';
    await notificarUsuario(plataforma, idUsuario, '✅ Origen recibido. Ahora mándame en el mapa la *ubicación de tu destino* (puedes buscar el lugar en el mapa de ubicación y enviarlo).');
    return;
  }

  if (sesion.paso === 'esperando_destino') {
    let coords = tipo === 'ubicacion' ? contenido : await extraerCoordenadasDeTexto(contenido);
    if (!coords) {
      await notificarUsuario(plataforma, idUsuario, '🏁 Por favor mándame el pin en el mapa de *hacia dónde vas* para calcular la tarifa sugerida.');
      return;
    }
    sesion.destino = { lat: coords.lat, lng: coords.lng, direccion: 'Ubicación de destino' };
    const km = calcularDistanciaKm(sesion.origen.lat, sesion.origen.lng, coords.lat, coords.lng);
    const base = Math.max(40, Math.round((35 + km * 11) / 5) * 5);
    const alta = base + 15;

    sesion.paso = 'esperando_oferta';
    await notificarUsuario(
      plataforma,
      idUsuario,
      `📏 Distancia aprox: *${km.toFixed(1)} km*\nElige cómo deseas viajar con GusDrive 🚕:`,
      [
        { id: `OFERTA_${base}`, title: `Ofertar $${base}` },
        { id: `OFERTA_${alta}`, title: `Ofertar $${alta}` },
        { id: 'OFERTA_TAXIMETRO', title: 'Usar Taxímetro' }
      ]
    );
    return;
  }
}

// ================= WEBHOOKS WHATSAPP & TELEGRAM =================
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('✅ Webhook verificado correctamente por Meta');
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post('/webhook', async (req, res) => {
  res.sendStatus(200);
  try {
    const entry = req.body.entry?.[0];
    const changes = entry?.changes?.[0]?.value;
    if (changes?.statuses) {
      for (const st of changes.statuses) {
        if (st.status === 'failed') {
          console.error('❌ Error entrega WhatsApp:', JSON.stringify(st.errors));
        }
      }
      return;
    }
    const msg = changes?.messages?.[0];
    if (!msg) return;

    const from = msg.from;
    const nombre = changes?.contacts?.[0]?.profile?.name || 'Pasajero';

    if (msg.type === 'location') {
      await procesarMensajeEntrante('whatsapp', from, nombre, 'ubicacion', {
        lat: msg.location.latitude,
        lng: msg.location.longitude
      });
    } else if (msg.type === 'interactive' && msg.interactive?.button_reply) {
      await procesarMensajeEntrante('whatsapp', from, nombre, 'boton', msg.interactive.button_reply.id);
    } else if (msg.type === 'text') {
      await procesarMensajeEntrante('whatsapp', from, nombre, 'texto', msg.text.body);
    }
  } catch (err) {
    console.error('Error webhook WhatsApp:', err.message);
  }
});

app.post('/webhook-telegram', async (req, res) => {
  res.sendStatus(200);
  try {
    const update = req.body;
    if (update.callback_query) {
      const cq = update.callback_query;
      const chatId = cq.message.chat.id;
      const nombre = cq.from?.first_name || 'Usuario Telegram';
      await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
        callback_query_id: cq.id
      }).catch(() => {});
      await procesarMensajeEntrante('telegram', chatId, nombre, 'boton', cq.data);
      return;
    }
    const msg = update.message;
    if (!msg) return;
    const chatId = msg.chat.id;
    const nombre = msg.from?.first_name || 'Usuario Telegram';

    if (msg.location) {
      await procesarMensajeEntrante('telegram', chatId, nombre, 'ubicacion', {
        lat: msg.location.latitude,
        lng: msg.location.longitude
      });
    } else if (msg.text) {
      await procesarMensajeEntrante('telegram', chatId, nombre, 'texto', msg.text);
    }
  } catch (err) {
    console.error('Error webhook Telegram:', err.message);
  }
});

// ================= RUTAS API CHOFERES, VIAJES Y ADMIN =================
app.post('/api/choferes/registro', async (req, res) => {
  try {
    const { nombre, telefono, nip, vehiculo, placas, numeroEconomico, fotoChofer, fotoQR } = req.body;
    if (!nombre || !telefono || !nip) return res.status(400).json({ error: 'Faltan datos obligatorios' });
    const telLimpio = String(telefono).replace(/\D/g, '');
    const idChofer = 'CH-' + telLimpio;
    const existe = await Chofer.findOne({ idChofer });
    if (existe) return res.status(400).json({ error: 'Este teléfono ya está registrado' });

    const nuevo = await Chofer.create({
      idChofer,
      nombre,
      telefono: telLimpio,
      nip,
      vehiculo,
      placas,
      numeroEconomico,
      fotoChofer: fotoChofer || '',
      fotoQR: fotoQR || '',
      aprobado: false,
      estadoSuscripcion: 'pendiente'
    });
    res.json({ ok: true, chofer: nuevo });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/choferes/login', async (req, res) => {
  try {
    const { telefono, nip } = req.body;
    const telLimpio = String(telefono || '').replace(/\D/g, '');
    const chofer = await Chofer.findOne({ idChofer: 'CH-' + telLimpio });
    if (!chofer) return res.status(404).json({ error: 'Conductor no encontrado' });
    if (chofer.nip !== String(nip)) return res.status(401).json({ error: 'NIP incorrecto' });
    res.json({ ok: true, chofer });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/choferes/:idChofer', async (req, res) => {
  try {
    const chofer = await Chofer.findOne({ idChofer: req.params.idChofer });
    if (!chofer) return res.status(404).json({ error: 'No encontrado' });
    res.json(chofer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/viajes/:idViaje', async (req, res) => {
  try {
    const viaje = await Viaje.findOne({ idViaje: req.params.idViaje });
    if (!viaje) return res.status(404).json({ error: 'Viaje no encontrado' });
    if (!viaje.fotoChofer && viaje.idChofer) {
      const ch = await Chofer.findOne({ idChofer: viaje.idChofer });
      if (ch && ch.fotoChofer) viaje.fotoChofer = ch.fotoChofer;
    }
    res.json(viaje);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= RUTAS PANEL ADMIN (CON PIN 8901 PARA ELIMINAR) =================
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body;
  if (password === ADMIN_PASS) return res.json({ ok: true });
  return res.status(401).json({ error: 'Contraseña de administrador incorrecta' });
});

app.get('/api/admin/datos', async (req, res) => {
  try {
    const choferes = await Chofer.find().sort({ fechaRegistro: -1 });
    const pasajeros = await Pasajero.find().sort({ fechaRegistro: -1 });
    const viajes = await Viaje.find().sort({ fechaCreacion: -1 }).limit(100);
    res.json({ choferes, pasajeros, viajes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/choferes/aprobar', async (req, res) => {
  try {
    const { idChofer, aprobado } = req.body;
    await Chofer.findOneAndUpdate({ idChofer }, { aprobado });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/choferes/suscripcion', async (req, res) => {
  try {
    const { idChofer, estadoSuscripcion } = req.body;
    await Chofer.findOneAndUpdate({ idChofer }, { estadoSuscripcion });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/choferes/eliminar', async (req, res) => {
  try {
    const { idChofer, pin } = req.body;
    if (String(pin).trim() !== DEV_PIN_ELIMINAR) {
      return res.status(403).json({ error: 'PIN de desarrollador incorrecto' });
    }
    await Chofer.deleteOne({ idChofer });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/pasajeros/eliminar', async (req, res) => {
  try {
    const { idUsuario, pin } = req.body;
    if (String(pin).trim() !== DEV_PIN_ELIMINAR) {
      return res.status(403).json({ error: 'PIN de desarrollador incorrecto' });
    }
    await Pasajero.deleteOne({ idUsuario });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/viajes/eliminar', async (req, res) => {
  try {
    const { idViaje, pin } = req.body;
    if (String(pin).trim() !== DEV_PIN_ELIMINAR) {
      return res.status(403).json({ error: 'PIN de desarrollador incorrecto' });
    }
    await Viaje.deleteOne({ idViaje });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ================= SOCKET.IO EN TIEMPO REAL =================
io.on('connection', (socket) => {
  socket.on('unirse_chofer', (idChofer) => {
    socket.join(idChofer);
    socket.emit('ofertas_activas', Object.values(ofertasPendientes));
  });

  socket.on('unirse_viaje', (idViaje) => {
    socket.join(idViaje);
  });

  socket.on('actualizar_ubicacion_chofer', async (data) => {
    const { idChofer, lat, lng, idViaje } = data;
    if (idViaje) {
      io.to(idViaje).emit('ubicacion_taxi', { lat, lng });
    }
    await Chofer.updateOne({ idChofer }, { lat, lng }).catch(() => {});
  });

  socket.on('aceptar_viaje', async (data) => {
    try {
      const { idViaje, idChofer } = data;
      const viaje = await Viaje.findOne({ idViaje });
      const chofer = await Chofer.findOne({ idChofer });
      if (!viaje || viaje.estado !== 'pendiente' || !chofer) {
        socket.emit('error_viaje', { mensaje: 'El viaje ya fue tomado por otro conductor' });
        return;
      }

      viaje.estado = 'aceptado';
      viaje.idChofer = chofer.idChofer;
      viaje.nombreChofer = chofer.nombre;
      viaje.vehiculoChofer = chofer.vehiculo;
      viaje.placasChofer = chofer.placas;
      viaje.fotoChofer = chofer.fotoChofer || '';
      await viaje.save();

      delete ofertasPendientes[idViaje];
      io.emit('viaje_tomado', { idViaje, idChofer: chofer.idChofer });

      const contactoVisible = viaje.plataforma === 'telegram'
        ? `${viaje.nombrePasajero} (Telegram)`
        : viaje.telefonoPasajero;

      socket.emit('viaje_asignado_ok', {
        ...viaje.toObject(),
        contactoVisible
      });

      const linkRastreo = `${DOMINIO_PUBLICO}/rastreo.html?id=${idViaje}`;
      const textoTarifa = viaje.usarTaximetro ? 'Taxímetro oficial' : `$${viaje.tarifaFinal} MXN`;
      await notificarUsuario(
        viaje.plataforma,
        viaje.idPasajero,
        `✅ *¡Taxi asignado en GusDrive 🚕!*\n\n🚕 *Unidad:* ${chofer.vehiculo} (${chofer.placas})\n👤 *Chofer:* ${chofer.nombre}\n💵 *Tarifa:* ${textoTarifa}\n🔐 *PIN de abordaje:* ${viaje.pinAbordaje}\n\n📍 Sigue tu taxi en vivo aquí:\n${linkRastreo}`
      );
    } catch (err) {
      console.error('Error aceptar_viaje:', err.message);
    }
  });

  socket.on('enviar_contraoferta', async (data) => {
    try {
      const idViaje = data.idViaje;
      const idChofer = data.idChofer;
      const monto = Number(data.nuevoMonto || data.monto);
      if (!idViaje || !idChofer || !monto) return;

      const viaje = await Viaje.findOne({ idViaje });
      const chofer = await Chofer.findOne({ idChofer });
      if (!viaje || viaje.estado !== 'pendiente' || !chofer) return;

      await notificarUsuario(
        viaje.plataforma,
        viaje.idPasajero,
        `💬 *Contraoferta de conductor en GusDrive 🚕*\n\n👤 *Chofer:* ${chofer.nombre}\n🚕 *Unidad:* ${chofer.vehiculo}\n💵 *Propone:* $${monto} MXN\n\n¿Aceptas esta tarifa?`,
        [
          { id: `ACEPTAR_CONTRA_${idViaje}_${monto}_${idChofer}`, title: `Aceptar $${monto}` },
          { id: `RECHAZAR_CONTRA_${idViaje}_${idChofer}`, title: 'Rechazar' }
        ]
      );
    } catch (err) {
      console.error('Error enviar_contraoferta:', err.message);
    }
  });

  socket.on('mensaje_chat_chofer', async (data) => {
    try {
      const { idViaje, texto } = data;
      if (!idViaje || !texto) return;
      const viaje = await Viaje.findOne({ idViaje });
      if (!viaje) return;

      viaje.mensajes.push({ remitente: 'chofer', texto, hora: new Date() });
      await viaje.save();

      io.to(idViaje).emit('nuevo_mensaje_chat', {
        idViaje,
        remitente: 'chofer',
        texto
      });

      await notificarUsuario(
        viaje.plataforma,
        viaje.idPasajero,
        `💬 *Mensaje de tu chofer (${viaje.nombreChofer}):*\n${texto}`
      );
    } catch (err) {
      console.error('Error mensaje_chat_chofer:', err.message);
    }
  });

  socket.on('iniciar_viaje_pin', async (data) => {
    try {
      const { idViaje, pin } = data;
      const viaje = await Viaje.findOne({ idViaje });
      if (!viaje) return;
      if (String(viaje.pinAbordaje) !== String(pin).trim()) {
        socket.emit('error_pin', { mensaje: 'PIN incorrecto' });
        return;
      }
      viaje.estado = 'en_curso';
      await viaje.save();
      io.to(idViaje).emit('estado_viaje_actualizado', { estado: 'en_curso' });
      await notificarUsuario(viaje.plataforma, viaje.idPasajero, '🚕 *¡Viaje iniciado!* Que tengas un excelente trayecto con GusDrive 🚕.');
    } catch (err) {}
  });

  socket.on('finalizar_viaje', async (data) => {
    try {
      const { idViaje } = data;
      const viaje = await Viaje.findOne({ idViaje });
      if (!viaje) return;
      viaje.estado = 'finalizado';
      await viaje.save();
      await Pasajero.updateOne({ idUsuario: viaje.idPasajero }, { $inc: { totalViajes: 1 } }).catch(() => {});
      io.to(idViaje).emit('estado_viaje_actualizado', { estado: 'finalizado' });
      await notificarUsuario(viaje.plataforma, viaje.idPasajero, '🏁 *Has llegado a tu destino.* ¡Gracias por viajar con GusDrive 🚕!');
    } catch (err) {}
  });
});

// ================= INICIO SERVIDOR =================
const PORT = process.env.PORT || 3000;
server.listen(PORT, async () => {
  console.log(`🚀 Servidor GusDrive corriendo en puerto ${PORT}`);
  if (TELEGRAM_BOT_TOKEN) {
    try {
      await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook`, {
        url: `${DOMINIO_PUBLICO}/webhook-telegram`
      });
      console.log(`✅ Webhook de Telegram registrado en ${DOMINIO_PUBLICO}/webhook-telegram`);
    } catch (e) {
      console.error('❌ Error registrando webhook Telegram:', e.message);
    }
  }
});
