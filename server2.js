require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const axios = require('axios');
const cors = require('cors');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, maxHttpBufferSize: 1e7 });

app.use(cors());
app.use(express.json({ limit: '15mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// ==========================================
// CONEXIÓN MONGODB
// ==========================================
const MONGODB_URI = process.env.MONGODB_URI || '';
mongoose.connect(MONGODB_URI)
  .then(() => console.log('✅ Conectado a MongoDB Atlas'))
  .catch(err => console.error('❌ Error MongoDB:', err.message));

const choferSchema = new mongoose.Schema({
  idChofer: { type: String, unique: true },
  nombre: String,
  telefono: String,
  nip: String,
  telegramChatId: String,
  vehiculo: String,
  placas: String,
  numeroEconomico: String,
  fotoChofer: String,
  fotoQR: String,
  aprobado: { type: Boolean, default: false },
  pausado: { type: Boolean, default: false },
  disponible: { type: Boolean, default: false },
  lat: Number,
  lng: Number,
  stripeCustomerId: String,
  stripeSubscriptionId: String,
  planSuscripcion: String,
  suscripcionActivaHasta: Date,
  fechaRegistro: { type: Date, default: Date.now }
});

const pasajeroSchema = new mongoose.Schema({
  idPasajero: { type: String, unique: true },
  plataforma: String,
  nombre: String,
  telefono: String,
  viajesCompletados: { type: Number, default: 0 },
  ultimoAcceso: { type: Date, default: Date.now }
});

const viajeSchema = new mongoose.Schema({
  idViaje: { type: String, unique: true },
  plataforma: String,
  pasajeroId: String,
  pasajeroNombre: String,
  contactoVisible: String,
  origen: { lat: Number, lng: Number, direccion: String },
  destino: { lat: Number, lng: Number, direccion: String },
  distanciaKm: Number,
  tarifaAcordada: Number,
  tipoTarifa: String,
  pinAbordaje: String,
  estado: { type: String, default: 'buscando' },
  idChofer: String,
  nombreChofer: String,
  telefonoChofer: String,
  vehiculoChofer: String,
  placasChofer: String,
  economicoChofer: String,
  fotoChofer: String,
  mensajesChat: [{ remitente: String, texto: String, fecha: { type: Date, default: Date.now } }],
  fechaCreacion: { type: Date, default: Date.now }
});

const Chofer = mongoose.model('Chofer', choferSchema);
const Pasajero = mongoose.model('Pasajero', pasajeroSchema);
const Viaje = mongoose.model('Viaje', viajeSchema);

// ==========================================
// CONEXIÓN STRIPE (7 PLANES SUSCRIPCIÓN)
// ==========================================
try {
  const moduloStripe = require('./stripe-gusdrive');
  app.use(moduloStripe.router);
  app.post('/webhook-stripe', moduloStripe.crearWebhookStripe(Chofer));
  console.log('✅ Módulo Stripe cargado correctamente');
} catch (e) {
  console.warn('⚠️ stripe-gusdrive.js no cargado aún:', e.message);
}

// ==========================================
// PANEL DE ADMINISTRACIÓN (INCLUYE LOGIN Y PIN 8901)
// ==========================================
const DEV_PIN = '8901';

app.post('/api/admin/login', (req, res) => {
  const { password, clave } = req.body || {};
  const ingresada = String(password || clave || '').trim();
  const validas = [process.env.ADMIN_PASSWORD, process.env.VERIFY_TOKEN, 'GusAdmin2026'].filter(Boolean);
  if (ingresada && validas.includes(ingresada)) {
    return res.json({ ok: true, token: 'GUS_ADMIN_OK' });
  }
  return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });
});

app.post('/api/login-admin', (req, res) => res.redirect(307, '/api/admin/login'));
app.post('/api/admin/verificar', (req, res) => res.redirect(307, '/api/admin/login'));
app.post('/admin/login', (req, res) => res.redirect(307, '/api/admin/login'));

app.get('/api/admin/choferes', async (req, res) => {
  try {
    const lista = await Chofer.find({}).sort({ fechaRegistro: -1 });
    res.json(lista);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/pasajeros', async (req, res) => {
  try {
    const lista = await Pasajero.find({}).sort({ ultimoAcceso: -1 });
    res.json(lista);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/viajes', async (req, res) => {
  try {
    const lista = await Viaje.find({}).sort({ fechaCreacion: -1 }).limit(100);
    res.json(lista);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/choferes/aprobar', async (req, res) => {
  try {
    const { idChofer } = req.body;
    await Chofer.updateOne({ idChofer }, { $set: { aprobado: true, pausado: false } });
    io.emit('estado_chofer_actualizado', { idChofer, aprobado: true });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/choferes/pausar', async (req, res) => {
  try {
    const { idChofer } = req.body;
    await Chofer.updateOne({ idChofer }, { $set: { aprobado: false, pausado: true, disponible: false } });
    io.emit('estado_chofer_actualizado', { idChofer, aprobado: false });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/choferes/eliminar', async (req, res) => {
  const { idChofer, pin } = req.body || {};
  if (String(pin) !== DEV_PIN) return res.status(403).json({ ok: false, error: 'PIN de desarrollador incorrecto' });
  await Chofer.deleteOne({ idChofer });
  res.json({ ok: true });
});

app.post('/api/admin/pasajeros/eliminar', async (req, res) => {
  const { idPasajero, pin } = req.body || {};
  if (String(pin) !== DEV_PIN) return res.status(403).json({ ok: false, error: 'PIN de desarrollador incorrecto' });
  await Pasajero.deleteOne({ idPasajero });
  res.json({ ok: true });
});

app.post('/api/admin/viajes/eliminar', async (req, res) => {
  const { idViaje, pin } = req.body || {};
  if (String(pin) !== DEV_PIN) return res.status(403).json({ ok: false, error: 'PIN de desarrollador incorrecto' });
  await Viaje.deleteOne({ idViaje });
  res.json({ ok: true });
});

// ==========================================
// API CONDUCTORES Y RASTREO
// ==========================================
app.post('/api/choferes/login', async (req, res) => {
  try {
    const telLimpio = String(req.body.telefono || '').replace(/\D/g, '');
    const nip = String(req.body.nip || '').trim();
    const chofer = await Chofer.findOne({ idChofer: 'CH-' + telLimpio });
    if (!chofer) return res.status(404).json({ ok: false, error: 'Teléfono no registrado' });
    if (chofer.nip && chofer.nip !== nip) return res.status(401).json({ ok: false, error: 'NIP incorrecto' });
    res.json({ ok: true, chofer });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.post('/api/choferes/registro', async (req, res) => {
  try {
    const { nombre, telefono, nip, vehiculo, placas, numeroEconomico, fotoChofer, fotoQR } = req.body;
    const telLimpio = String(telefono || '').replace(/\D/g, '');
    if (!telLimpio || !nombre) return res.status(400).json({ ok: false, error: 'Nombre y teléfono obligatorios' });
    const idChofer = 'CH-' + telLimpio;
    let chofer = await Chofer.findOne({ idChofer });
    if (chofer) {
      Object.assign(chofer, { nombre, telefono: telLimpio, vehiculo, placas, numeroEconomico });
      if (nip) chofer.nip = String(nip);
      if (fotoChofer) chofer.fotoChofer = fotoChofer;
      if (fotoQR) chofer.fotoQR = fotoQR;
      await chofer.save();
    } else {
      chofer = await Chofer.create({
        idChofer, nombre, telefono: telLimpio, nip: String(nip || ''), vehiculo, placas, numeroEconomico,
        fotoChofer: fotoChofer || '', fotoQR: fotoQR || '', aprobado: false, pausado: false
      });
    }
    res.json({ ok: true, chofer });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/choferes/:idChofer', async (req, res) => {
  try {
    const ch = await Chofer.findOne({ idChofer: req.params.idChofer });
    if (!ch) return res.status(404).json({ error: 'Conductor no encontrado' });
    res.json(ch);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/viajes/:idViaje', async (req, res) => {
  try {
    const v = await Viaje.findOne({ idViaje: req.params.idViaje });
    if (!v) return res.status(404).json({ error: 'Viaje no encontrado' });
    let foto = v.fotoChofer;
    if (!foto && v.idChofer) {
      const ch = await Chofer.findOne({ idChofer: v.idChofer }).select('fotoChofer');
      if (ch) foto = ch.fotoChofer;
    }
    res.json({ ...v.toObject(), fotoChofer: foto || '' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/rastreo/:idViaje', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'rastreo.html'));
});


// ==========================================
// ENVÍO MENSAJES WHATSAPP Y TELEGRAM
// ==========================================
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || '';
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || '';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const DOMINIO = process.env.DOMINIO_PUBLICO || 'https://gusdriveapp.com';
const MODO_SIMULADOR = String(process.env.MODO_SIMULADOR || 'false').toLowerCase() === 'true';

function formatearMarca(txt) {
  return String(txt || '').replace(/GusDrive(?!\s*🚕)/g, 'GusDrive 🚕');
}

async function enviarMensajeUsuario(plataforma, destinoId, texto, botones = []) {
  const msgFinal = formatearMarca(texto);
  if (MODO_SIMULADOR) {
    console.log(`[SIMULADOR ${plataforma} -> ${destinoId}]: ${msgFinal}`);
    return;
  }
  try {
    if (plataforma === 'telegram' && TELEGRAM_BOT_TOKEN) {
      const payload = { chat_id: destinoId, text: msgFinal };
      if (botones.length > 0) {
        payload.reply_markup = {
          inline_keyboard: botones.map(b => [{ text: b.title, callback_data: b.id }])
        };
      }
      await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, payload);
    } else if (WHATSAPP_TOKEN && PHONE_NUMBER_ID) {
      let telWa = String(destinoId).replace(/\D/g, '');
      if (telWa.startsWith('521') && telWa.length === 13) telWa = '52' + telWa.slice(3);
      if (botones.length > 0) {
        await axios.post(`https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`, {
          messaging_product: 'whatsapp',
          to: telWa,
          type: 'interactive',
          interactive: {
            type: 'button',
            body: { text: msgFinal },
            action: {
              buttons: botones.slice(0, 3).map(b => ({
                type: 'reply',
                reply: { id: b.id, title: String(b.title).slice(0, 20) }
              }))
            }
          }
        }, { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } });
      } else {
        await axios.post(`https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`, {
          messaging_product: 'whatsapp',
          to: telWa,
          type: 'text',
          text: { body: msgFinal }
        }, { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } });
      }
    }
  } catch (err) {
    console.error(`Error enviando mensaje (${plataforma}):`, err.response?.data || err.message);
  }
}

// ==========================================
// LÓGICA DE CONVERSACIÓN Y DESPACHO
// ==========================================
const sesiones = {};
const ofertasPendientes = {};

function calcularDistanciaKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function extraerCoordenadasTexto(texto) {
  if (!texto) return null;
  const matchDirecto = texto.match(/(-?\d{1,2}\.\d+)[,\s]+(-?\d{1,3}\.\d+)/);
  if (matchDirecto) return { lat: parseFloat(matchDirecto[1]), lng: parseFloat(matchDirecto[2]) };
  const urlMatch = texto.match(/https?:\/\/[^\s]+/);
  if (urlMatch) {
    try {
      const resp = await axios.get(urlMatch[0], { maxRedirects: 5, timeout: 5000 });
      const finalUrl = resp.request?.res?.responseUrl || urlMatch[0];
      const m = finalUrl.match(/[@\/?q=](-?\d{1,2}\.\d+)[,%2C]+(-?\d{1,3}\.\d+)/);
      if (m) return { lat: parseFloat(m[1]), lng: parseFloat(m[2]) };
    } catch (_) {}
  }
  return null;
}

async function procesarEntradaBot(plataforma, userId, nombreUsuario, tipo, contenido) {
  const key = `${plataforma}:${userId}`;
  await Pasajero.findOneAndUpdate(
    { idPasajero: key },
    { plataforma, nombre: nombreUsuario || 'Pasajero', telefono: plataforma === 'whatsapp' ? userId : '', ultimoAcceso: new Date() },
    { upsert: true }
  );

  if (!sesiones[key] || (tipo === 'texto' && /^(hola|inicio|pedir|taxi|menu|cancelar)$/i.test(contenido.trim()))) {
    sesiones[key] = { paso: 'esperando_origen', plataforma, userId, nombre: nombreUsuario || 'Pasajero' };
    return enviarMensajeUsuario(plataforma, userId,
      `¡Hola! Bienvenido a GusDrive 🚕. Conectamos pasajeros con taxis en Durango y La Laguna.\n` +
      `Al continuar y compartir tu ubicación, aceptas nuestros Términos y Condiciones y Aviso de Privacidad disponibles en: ${DOMINIO}/privacidad.html\n\n` +
      `📍 Por favor mándame tu *ubicación actual* usando el clip -> Ubicación -> Enviar mi ubicación actual.`
    );
  }

  const sesion = sesiones[key];

  // Si está en viaje activo y escribe texto -> reenviar al chat del chofer
  if (sesion.paso === 'en_viaje' && tipo === 'texto') {
    const viaje = await Viaje.findOne({ idViaje: sesion.idViaje });
    if (viaje && viaje.estado !== 'finalizado' && viaje.estado !== 'cancelado') {
      viaje.mensajesChat.push({ remitente: 'pasajero', texto: contenido });
      await viaje.save();
      io.to(viaje.idViaje).emit('nuevo_mensaje_chat', { idViaje: viaje.idViaje, remitente: 'pasajero', texto: contenido });
      return;
    }
  }

  // Respuesta a botones de contraoferta
  if (tipo === 'boton' && contenido.startsWith('ACEPTAR_CONTRA_')) {
    const [, , idViaje, idChofer, montoStr] = contenido.split('_');
    const monto = Number(montoStr);
    const oferta = ofertasPendientes[idViaje];
    const chofer = await Chofer.findOne({ idChofer });
    if (!oferta || !chofer) return enviarMensajeUsuario(plataforma, userId, '⚠️ Esta contraoferta ya expiró. Escribe *Hola* para pedir un nuevo viaje.');
    delete ofertasPendientes[idViaje];
    const pin = String(Math.floor(1000 + Math.random() * 9000));
    const viaje = await Viaje.create({
      idViaje, plataforma, pasajeroId: userId, pasajeroNombre: sesion.nombre,
      contactoVisible: plataforma === 'telegram' ? `${sesion.nombre} (Telegram)` : userId,
      origen: oferta.origen, destino: oferta.destino, distanciaKm: oferta.distanciaKm,
      tarifaAcordada: monto, tipoTarifa: 'Contraoferta', pinAbordaje: pin, estado: 'aceptado',
      idChofer: chofer.idChofer, nombreChofer: chofer.nombre, telefonoChofer: chofer.telefono,
      vehiculoChofer: chofer.vehiculo, placasChofer: chofer.placas, economicoChofer: chofer.numeroEconomico,
      fotoChofer: chofer.fotoChofer || ''
    });
    sesion.paso = 'en_viaje';
    sesion.idViaje = idViaje;
    io.emit('viaje_tomado', { idViaje, idChofer: chofer.idChofer, viaje });
    return enviarMensajeUsuario(plataforma, userId,
      `✅ *¡Contraoferta aceptada por $${monto} MXN!*\n\n` +
      `🚕 *Unidad:* ${chofer.vehiculo} (Eco: ${chofer.numeroEconomico})\n` +
      `🪪 *Placas:* ${chofer.placas}\n` +
      `👤 *Conductor:* ${chofer.nombre}\n` +
      `🔐 *PIN de abordaje:* *${pin}*\n\n` +
      `📍 Sigue tu taxi en vivo aquí:\n${DOMINIO}/rastreo/${idViaje}`
    );
  }

  if (tipo === 'boton' && contenido.startsWith('RECHAZAR_CONTRA_')) {
    return enviarMensajeUsuario(plataforma, userId, '❌ Contraoferta rechazada. Seguimos buscando un taxi que acepte tu oferta inicial.');
  }

  if (sesion.paso === 'esperando_origen') {
    let coords = tipo === 'ubicacion' ? contenido : await extraerCoordenadasTexto(contenido);
    if (!coords) return enviarMensajeUsuario(plataforma, userId, '📍 Por favor envíame tu ubicación usando la opción *Ubicación* de tu chat.');
    sesion.origen = { lat: coords.lat, lng: coords.lng, direccion: 'Punto de partida' };
    sesion.paso = 'esperando_destino';
    return enviarMensajeUsuario(plataforma, userId, '✅ Origen recibido. Ahora mándame en el mapa el pin de tu *destino* (o selecciona "Con taxímetro" abajo).', [
      { id: 'DESTINO_TAXIMETRO', title: '🚕 Con taxímetro' }
    ]);
  }

  if (sesion.paso === 'esperando_destino') {
    if (tipo === 'boton' && contenido === 'DESTINO_TAXIMETRO') {
      sesion.destino = { lat: sesion.origen.lat, lng: sesion.origen.lng, direccion: 'Destino abierto (Taxímetro)' };
      sesion.distanciaKm = 0;
      return lanzarOfertaViaje(sesion, 0, 'Taxímetro');
    }
    let coords = tipo === 'ubicacion' ? contenido : await extraerCoordenadasTexto(contenido);
    if (!coords) return enviarMensajeUsuario(plataforma, userId, '🏁 Por favor envía el pin de tu *destino* en el mapa.');
    sesion.destino = { lat: coords.lat, lng: coords.lng, direccion: 'Destino marcado' };
    const dist = Math.max(1, Math.round(calcularDistanciaKm(sesion.origen.lat, sesion.origen.lng, coords.lat, coords.lng) * 1.25 * 10) / 10);
    sesion.distanciaKm = dist;
    const sugerida = Math.max(45, Math.round((30 + dist * 11) / 5) * 5);
    sesion.tarifaSugerida = sugerida;
    sesion.paso = 'esperando_tarifa';
    return enviarMensajeUsuario(plataforma, userId,
      `📏 Distancia aprox: *${dist} km*\n💰 Tarifa sugerida: *$${sugerida} MXN*\n\nElige cómo quieres viajar o escribe otro monto:`,
      [
        { id: `OFERTA_${sugerida}`, title: `Aceptar $${sugerida}` },
        { id: `OFERTA_${sugerida + 10}`, title: `Ofrecer $${sugerida + 10}` },
        { id: 'OFERTA_TAXIMETRO', title: 'Con taxímetro' }
      ]
    );
  }

  if (sesion.paso === 'esperando_tarifa') {
    if (tipo === 'boton' && contenido === 'OFERTA_TAXIMETRO') {
      return lanzarOfertaViaje(sesion, 0, 'Taxímetro');
    }
    let monto = 0;
    if (tipo === 'boton' && contenido.startsWith('OFERTA_')) monto = Number(contenido.replace('OFERTA_', ''));
    else if (tipo === 'texto') monto = Number(String(contenido).replace(/\D/g, ''));
    if (!monto || monto < 35) return enviarMensajeUsuario(plataforma, userId, '💵 Indica un monto válido (mínimo $35 MXN) o toca uno de los botones.');
    return lanzarOfertaViaje(sesion, monto, 'Oferta directa');
  }
}

async function lanzarOfertaViaje(sesion, monto, tipoTarifa) {
  const idViaje = 'VJ-' + Date.now();
  const oferta = {
    idViaje,
    plataforma: sesion.plataforma,
    pasajeroId: sesion.userId,
    pasajeroNombre: sesion.nombre,
    contactoVisible: sesion.plataforma === 'telegram' ? `${sesion.nombre} (Telegram)` : sesion.userId,
    origen: sesion.origen,
    destino: sesion.destino,
    distanciaKm: sesion.distanciaKm || 0,
    tarifaAcordada: monto,
    tipoTarifa
  };
  ofertasPendientes[idViaje] = oferta;
  sesion.paso = 'buscando_chofer';
  sesion.idViaje = idViaje;
  io.emit('nueva_solicitud_viaje', oferta);
  return enviarMensajeUsuario(sesion.plataforma, sesion.userId,
    `🔎 Buscando taxis disponibles en GusDrive 🚕...\nTe avisaré en cuanto un conductor acepte tu viaje.`
  );
}

// ==========================================
// WEBHOOKS WHATSAPP Y TELEGRAM
// ==========================================
app.get('/webhook', (req, res) => {
  const verifyToken = process.env.VERIFY_TOKEN || 'gusdrive_verify_2026';
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === verifyToken) {
    return res.status(200).send(req.query['hub.challenge']);
  }
  return res.sendStatus(403);
});

app.post('/webhook', async (req, res) => {
  res.sendStatus(200);
  try {
    const entry = req.body?.entry?.[0]?.changes?.[0]?.value;
    if (entry?.statuses) {
      for (const st of entry.statuses) {
        if (st.status === 'failed') console.error('❌ Error entrega WhatsApp:', JSON.stringify(st.errors));
      }
      return;
    }
    const msg = entry?.messages?.[0];
    if (!msg) return;
    const from = msg.from;
    const nombre = entry?.contacts?.[0]?.profile?.name || 'Pasajero';
    if (msg.type === 'location') {
      await procesarEntradaBot('whatsapp', from, nombre, 'ubicacion', { lat: msg.location.latitude, lng: msg.location.longitude });
    } else if (msg.type === 'interactive' && msg.interactive?.button_reply) {
      await procesarEntradaBot('whatsapp', from, nombre, 'boton', msg.interactive.button_reply.id);
    } else if (msg.type === 'text') {
      await procesarEntradaBot('whatsapp', from, nombre, 'texto', msg.text.body);
    }
  } catch (e) { console.error('Error webhook WA:', e.message); }
});

app.post('/telegram-webhook', async (req, res) => {
  res.sendStatus(200);
  try {
    const upd = req.body;
    if (upd.callback_query) {
      const cq = upd.callback_query;
      const nombre = [cq.from?.first_name, cq.from?.last_name].filter(Boolean).join(' ') || 'Pasajero';
      await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, { callback_query_id: cq.id }).catch(() => {});
      await procesarEntradaBot('telegram', String(cq.from.id), nombre, 'boton', cq.data);
      return;
    }
    const msg = upd.message;
    if (!msg) return;
    const chatId = String(msg.chat.id);
    const nombre = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || 'Pasajero';
    if (msg.location) {
      await procesarEntradaBot('telegram', chatId, nombre, 'ubicacion', { lat: msg.location.latitude, lng: msg.location.longitude });
    } else if (msg.text) {
      await procesarEntradaBot('telegram', chatId, nombre, 'texto', msg.text);
    }
  } catch (e) { console.error('Error webhook TG:', e.message); }
});

// ==========================================
// SOCKET.IO EN TIEMPO REAL
// ==========================================
io.on('connection', (socket) => {
  socket.on('unirse_viaje', (idViaje) => socket.join(idViaje));

  socket.on('chofer_disponible', async (data) => {
    if (!data?.idChofer) return;
    await Chofer.updateOne({ idChofer: data.idChofer }, { $set: { disponible: !!data.disponible, lat: data.lat, lng: data.lng } });
    if (data.disponible) {
      Object.values(ofertasPendientes).forEach(of => socket.emit('nueva_solicitud_viaje', of));
    }
  });

  socket.on('actualizar_ubicacion_chofer', async (data) => {
    if (!data?.idChofer) return;
    await Chofer.updateOne({ idChofer: data.idChofer }, { $set: { lat: data.lat, lng: data.lng } });
    if (data.idViaje) io.to(data.idViaje).emit('ubicacion_chofer', data);
  });

  socket.on('aceptar_viaje', async (data) => {
    try {
      const { idViaje, idChofer } = data;
      const oferta = ofertasPendientes[idViaje];
      if (!oferta) return socket.emit('error_viaje', 'El viaje ya fue tomado por otro conductor.');
      const chofer = await Chofer.findOne({ idChofer });
      if (!chofer || !chofer.aprobado) return socket.emit('error_viaje', 'Cuenta no aprobada o pausada.');
      delete ofertasPendientes[idViaje];
      const pin = String(Math.floor(1000 + Math.random() * 9000));
      const viaje = await Viaje.create({
        idViaje, plataforma: oferta.plataforma, pasajeroId: oferta.pasajeroId,
        pasajeroNombre: oferta.pasajeroNombre, contactoVisible: oferta.contactoVisible,
        origen: oferta.origen, destino: oferta.destino, distanciaKm: oferta.distanciaKm,
        tarifaAcordada: oferta.tarifaAcordada, tipoTarifa: oferta.tipoTarifa,
        pinAbordaje: pin, estado: 'aceptado',
        idChofer: chofer.idChofer, nombreChofer: chofer.nombre, telefonoChofer: chofer.telefono,
        vehiculoChofer: chofer.vehiculo, placasChofer: chofer.placas, economicoChofer: chofer.numeroEconomico,
        fotoChofer: chofer.fotoChofer || ''
      });
      const key = `${oferta.plataforma}:${oferta.pasajeroId}`;
      if (sesiones[key]) { sesiones[key].paso = 'en_viaje'; sesiones[key].idViaje = idViaje; }
      io.emit('viaje_tomado', { idViaje, idChofer: chofer.idChofer, viaje });
      await enviarMensajeUsuario(oferta.plataforma, oferta.pasajeroId,
        `✅ *¡Taxi asignado en GusDrive 🚕!*\n\n` +
        `🚕 *Unidad:* ${chofer.vehiculo} (Eco: ${chofer.numeroEconomico})\n` +
        `🪪 *Placas:* ${chofer.placas}\n` +
        `👤 *Conductor:* ${chofer.nombre}\n` +
        `🔐 *PIN de abordaje:* *${pin}*\n\n` +
        `📍 Sigue tu taxi en vivo aquí:\n${DOMINIO}/rastreo/${idViaje}`
      );
    } catch (e) { console.error('Error aceptar_viaje:', e.message); }
  });

  socket.on('enviar_contraoferta', async (data) => {
    try {
      const idViaje = data.idViaje;
      const idChofer = data.idChofer;
      const monto = Number(data.nuevoMonto || data.monto);
      const oferta = ofertasPendientes[idViaje];
      const chofer = await Chofer.findOne({ idChofer }).select('nombre vehiculo numeroEconomico');
      if (!oferta || !chofer || !monto) return;
      await enviarMensajeUsuario(oferta.plataforma, oferta.pasajeroId,
        `💰 *Contraoferta de conductor GusDrive 🚕*\n` +
        `👤 ${chofer.nombre} (${chofer.vehiculo}) ofrece realizar tu viaje por *$${monto} MXN*.\n\n¿Aceptas esta tarifa?`,
        [
          { id: `ACEPTAR_CONTRA_${idViaje}_${idChofer}_${monto}`, title: `Aceptar $${monto}` },
          { id: `RECHAZAR_CONTRA_${idViaje}`, title: 'Rechazar' }
        ]
      );
    } catch (e) { console.error('Error contraoferta:', e.message); }
  });

  socket.on('mensaje_chat_chofer', async (data) => {
    try {
      const { idViaje, texto } = data;
      const viaje = await Viaje.findOne({ idViaje });
      if (!viaje) return;
      viaje.mensajesChat.push({ remitente: 'chofer', texto });
      await viaje.save();
      io.to(idViaje).emit('nuevo_mensaje_chat', { idViaje, remitente: 'chofer', texto });
      await enviarMensajeUsuario(viaje.plataforma, viaje.pasajeroId, `🚕 *Conductor:* ${texto}`);
    } catch (e) { console.error('Error chat chofer:', e.message); }
  });

  socket.on('iniciar_viaje', async (data) => {
    const viaje = await Viaje.findOneAndUpdate({ idViaje: data.idViaje }, { $set: { estado: 'en_curso' } }, { new: true });
    if (viaje) {
      io.to(data.idViaje).emit('estado_viaje_actualizado', { idViaje: data.idViaje, estado: 'en_curso' });
      await enviarMensajeUsuario(viaje.plataforma, viaje.pasajeroId, '🚕 *Tu viaje ha iniciado.* ¡Buen camino!');
    }
  });

  socket.on('finalizar_viaje', async (data) => {
    const viaje = await Viaje.findOneAndUpdate({ idViaje: data.idViaje }, { $set: { estado: 'finalizado' } }, { new: true });
    if (viaje) {
      const key = `${viaje.plataforma}:${viaje.pasajeroId}`;
      delete sesiones[key];
      io.to(data.idViaje).emit('estado_viaje_actualizado', { idViaje: data.idViaje, estado: 'finalizado' });
      await enviarMensajeUsuario(viaje.plataforma, viaje.pasajeroId, '🏁 *Has llegado a tu destino.* Gracias por viajar con GusDrive 🚕.');
    }
  });
});

// ==========================================
// ARCHIVOS ESTÁTICOS Y PORTADA LIMPIA PASAJEROS
// ==========================================
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (req, res) => {
  const telWa = process.env.NUMERO_WHATSAPP_PUBLICO || '528712437033';
  const botTg = process.env.TELEGRAM_BOT_USERNAME || 'GusDriveBot';
  res.send(`<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>GusDrive — Taxi Público en Durango, Gómez Palacio y Lerdo</title>
  <style>
    body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#f8fafc;display:flex;flex-direction:column;min-height:100vh;align-items:center;justify-content:center;padding:24px;text-align:center}
    .card{max-width:440px;width:100%;background:#1e293b;border-radius:22px;padding:32px 24px;box-shadow:0 20px 45px rgba(0,0,0,.45)}
    img.logo{width:110px;height:110px;object-fit:contain;border-radius:22px;margin-bottom:16px}
    h1{margin:0 0 10px;font-size:28px;color:#38bdf8}
    p.desc{color:#cbd5e1;font-size:15px;line-height:1.55;margin:0 0 26px}
    .btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;padding:15px;border-radius:14px;text-decoration:none;font-weight:700;font-size:16px;margin-bottom:14px;box-sizing:border-box}
    .btn-wa{background:#22c55e;color:#052e16}
    .btn-tg{background:#0ea5e9;color:#082f49}
    footer{margin-top:26px;font-size:12px;color:#94a3b8}
    footer a{color:#7dd3fc;text-decoration:none;margin:0 8px}
  </style>
</head>
<body>
  <div class="card">
    <img src="/logo.png" alt="GusDrive" class="logo" onerror="this.style.display='none'" />
    <h1>GusDrive</h1>
    <p class="desc">Pide un taxi público rápido y seguro en Durango, Gómez Palacio y Lerdo directo desde tu chat favorito y sin tarifas altas por uso de aplicación.</p>
    <a class="btn btn-wa" href="https://wa.me/${telWa}?text=Hola" target="_blank">💬 Pedir taxi por WhatsApp</a>
    <a class="btn btn-tg" href="https://t.me/${botTg}?start=hola" target="_blank">💬 Pedir taxi por Telegram</a>
  </div>
  <footer>
    <div style="margin-bottom:8px;">
      <a href="/terminos.html">Términos y Condiciones</a> •
      <a href="/privacidad.html">Aviso de Privacidad</a>
    </div>
    <div>© 2026 GusDrive • Durango</div>
  </footer>
</body>
</html>`);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, async () => {
  console.log(`🚀 Servidor GusDrive activo en puerto ${PORT}`);
  if (TELEGRAM_BOT_TOKEN) {
    try {
      await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook`, {
        url: `${DOMINIO}/telegram-webhook`
      });
      console.log(`✅ Webhook de Telegram registrado en ${DOMINIO}/telegram-webhook`);
    } catch (e) { console.error('⚠️ Error registrando webhook Telegram:', e.message); }
  }
});
