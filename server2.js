require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
const axios = require('axios');
const cors = require('cors');
const path = require('path');

const { Chofer, Pasajero, Viaje } = require('./models');
const crearAdminRoutes = require('./admin-routes');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, maxHttpBufferSize: 1e7 });

app.use(cors());
app.use(express.json({ limit: '15mb', verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

mongoose.connect(process.env.MONGODB_URI || '')
  .then(() => console.log('✅ Conectado a MongoDB Atlas'))
  .catch(err => console.error('❌ Error MongoDB:', err.message));

app.use(crearAdminRoutes({ Chofer, Pasajero, Viaje, io }));

try {
  const moduloStripe = require('./stripe-gusdrive');
  app.use(moduloStripe.router);
  app.post('/webhook-stripe', moduloStripe.crearWebhookStripe(Chofer));
  console.log('✅ Módulo Stripe cargado correctamente');
} catch (e) {
  console.warn('⚠️ stripe-gusdrive.js no cargado aún:', e.message);
}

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

const nipsVerificacionWa = {};
app.post('/api/choferes/reenviar-nip-wa', async (req, res) => {
  try {
    const telLimpio = String(req.body.telefono || '').replace(/\D/g, '');
    if (telLimpio.length < 10) {
      return res.status(400).json({ ok: false, error: 'Ingresa tu teléfono registrado a 10 dígitos.' });
    }
    const chofer = await Chofer.findOne({ idChofer: 'CH-' + telLimpio });
    if (!chofer) {
      return res.status(404).json({ ok: false, error: 'Este teléfono no está registrado.' });
    }
    const nipActual = chofer.nip || String(Math.floor(1000 + Math.random() * 9000));
    if (!chofer.nip) {
      chofer.nip = nipActual;
      await chofer.save();
    }

    const telDestino = telLimpio.length === 10 ? '52' + telLimpio : telLimpio;
    await enviarMensajeUsuario(
      'whatsapp',
      telDestino,
      `🔑 *Recordatorio de acceso GusDrive 🚕*\n\nHola ${chofer.nombre}, tu NIP de acceso es: *${nipActual}*\n\nÚsalo en la app para entrar a tu panel.`
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'No se pudo enviar el NIP por WhatsApp.' });
  }
});

app.post('/api/choferes/solicitar-pin-wa', async (req, res) => {
  try {
    const telLimpio = String(req.body.telefono || '').replace(/\D/g, '');
    if (telLimpio.length < 10) {
      return res.status(400).json({ ok: false, error: 'Ingresa un número de WhatsApp válido a 10 dígitos' });
    }
    const pinGenerado = String(Math.floor(1000 + Math.random() * 9000));
    nipsVerificacionWa[telLimpio] = {
      pin: pinGenerado,
      validado: false,
      expira: Date.now() + 10 * 60 * 1000
    };

    const telDestino = telLimpio.length === 10 ? '52' + telLimpio : telLimpio;
    await enviarMensajeUsuario(
      'whatsapp',
      telDestino,
      `🔐 *Código de verificación GusDrive 🚕*\n\nTu NIP de registro es: *${pinGenerado}*\n\nEscríbelo en la app y presiona *Validar PIN* para continuar. (Válido por 10 minutos).`
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: 'No se pudo enviar el PIN por WhatsApp' });
  }
});

app.post('/api/choferes/validar-pin-wa', (req, res) => {
  const telLimpio = String(req.body.telefono || '').replace(/\D/g, '');
  const nip = String(req.body.nip || '').trim();
  const reg = nipsVerificacionWa[telLimpio];
  if (!reg || Date.now() > reg.expira) {
    return res.status(400).json({ ok: false, error: 'El PIN expiró o no ha sido solicitado. Pide uno nuevo.' });
  }
  if (reg.pin !== nip) {
    return res.status(400).json({ ok: false, error: 'PIN incorrecto. Revisa tu mensaje de WhatsApp.' });
  }
  reg.validado = true;
  res.json({ ok: true });
});

app.post('/api/choferes/registro', async (req, res) => {
  try {
    const {
      nombre, email, telefono, nip, vehiculo, placas,
      fotoChofer, fotoQR, fotoTarjetaCirculacion, fotoLicencia, fotoSeguro
    } = req.body;
    const telLimpio = String(telefono || '').replace(/\D/g, '');
    if (!telLimpio || !nombre || !email) {
      return res.status(400).json({ ok: false, error: 'Nombre, correo y teléfono son obligatorios' });
    }
    const verif = nipsVerificacionWa[telLimpio];
    if (!verif || !verif.validado || verif.pin !== String(nip).trim()) {
      return res.status(403).json({ ok: false, error: 'Debes solicitar y validar tu PIN de WhatsApp antes de registrarte.' });
    }

    const idChofer = 'CH-' + telLimpio;
    let chofer = await Chofer.findOne({ idChofer });
    if (chofer) {
      Object.assign(chofer, { nombre, email: String(email).trim(), telefono: telLimpio, vehiculo, placas });
      if (nip) chofer.nip = String(nip).trim();
      if (fotoChofer) chofer.fotoChofer = fotoChofer;
      if (fotoQR) chofer.fotoQR = fotoQR;
      if (fotoTarjetaCirculacion) chofer.fotoTarjetaCirculacion = fotoTarjetaCirculacion;
      if (fotoLicencia) chofer.fotoLicencia = fotoLicencia;
      if (fotoSeguro) chofer.fotoSeguro = fotoSeguro;
      await chofer.save();
    } else {
      chofer = await Chofer.create({
        idChofer, nombre, email: String(email).trim(), telefono: telLimpio, nip: String(nip).trim(), vehiculo, placas,
        fotoChofer: fotoChofer || '',
        fotoQR: fotoQR || '',
        fotoTarjetaCirculacion: fotoTarjetaCirculacion || '',
        fotoLicencia: fotoLicencia || '',
        fotoSeguro: fotoSeguro || '',
        aprobado: false, pausado: true
      });
    }
    delete nipsVerificacionWa[telLimpio];
    res.json({ ok: true, chofer });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

app.get('/api/choferes/:idChofer', async (req, res) => {
  try {
    const ch = await Chofer.findOne({ idChofer: req.params.idChofer });
    if (!ch) return res.status(404).json({ error: 'Conductor no encontrado' });
    if (ch.suscripcionActivaHasta && new Date() > new Date(ch.suscripcionActivaHasta) && !ch.pausado) {
      ch.pausado = true;
      ch.disponible = false;
      await ch.save();
    }
    res.json(ch);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/choferes/:idChofer/viaje-activo', async (req, res) => {
  try {
    const v = await Viaje.findOne({
      idChofer: req.params.idChofer,
      estado: { $in: ['aceptado', 'chofer_en_punto', 'en_curso'] }
    }).sort({ fechaCreacion: -1 });
    res.json({ ok: true, viaje: v || null });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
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
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || '';
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || '';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const DOMINIO = process.env.DOMINIO_PUBLICO || 'https://gusdriveapp.com';
const MODO_SIMULADOR = String(process.env.MODO_SIMULADOR || 'false').toLowerCase() === 'true';

function formatearMarca(txt) {
  return String(txt || '').replace(/GusDrive(?!\s*🚕)/g, 'GusDrive 🚕');
}

function getTgUrl(metodo) {
  return ['https://', 'api.', 'telegram.org/bot', TELEGRAM_BOT_TOKEN, '/', metodo].join('');
}

function getWaUrl() {
  return ['https://', 'graph.', 'facebook.com', '/v21.0/', PHONE_NUMBER_ID, '/messages'].join('');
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
        payload.reply_markup = { inline_keyboard: botones.map(b => [{ text: b.title, callback_data: b.id }]) };
      }
      await axios.post(getTgUrl('sendMessage'), payload);
    } else if (WHATSAPP_TOKEN && PHONE_NUMBER_ID) {
      let telWa = String(destinoId).replace(/\D/g, '');
      if (telWa.startsWith('521') && telWa.length === 13) telWa = '52' + telWa.slice(3);
      if (botones.length > 0) {
        await axios.post(getWaUrl(), {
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
        await axios.post(getWaUrl(), {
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

const sesiones = {};
const ofertasPendientes = {};
const controlSpam = {};

function verificarAntiSpam(key, tipo, contenido) {
  const ahora = Date.now();
  if (!controlSpam[key]) {
    controlSpam[key] = { bloqueadoHasta: 0, timestamps: [], ultimoTexto: '', ultimoTextoTime: 0 };
  }
  const reg = controlSpam[key];

  // 1) Si está bloqueado temporalmente, ignorar en silencio (costo $0)
  if (ahora < reg.bloqueadoHasta) return false;

  // 2) Limpiar mensajes viejos (ventana de 10 segundos)
  reg.timestamps = reg.timestamps.filter(t => ahora - t < 10000);
  reg.timestamps.push(ahora);

  // Si manda más de 6 mensajes en 10 segundos -> Bloqueo silencioso de 15 minutos
  if (reg.timestamps.length > 6) {
    reg.bloqueadoHasta = ahora + 15 * 60 * 1000;
    console.warn(`🛡️ Anti-Spam: Usuario ${key} silenciado 15 min por ráfaga de mensajes.`);
    return false;
  }

  // 3) Si repite exactamente el mismo texto en menos de 12 segundos -> Ignorar en silencio
  if (tipo === 'texto') {
    const txtNorm = String(contenido || '').trim().toLowerCase();
    if (txtNorm === reg.ultimoTexto && (ahora - reg.ultimoTextoTime) < 12000) {
      return false;
    }
    reg.ultimoTexto = txtNorm;
    reg.ultimoTextoTime = ahora;
  }

  return true;
}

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
  if (!verificarAntiSpam(key, tipo, contenido)) return;

  await Pasajero.findOneAndUpdate(
    { idPasajero: key },
    { plataforma, nombre: nombreUsuario || 'Pasajero', telefono: plataforma === 'whatsapp' ? userId : '', ultimoAcceso: new Date() },
    { upsert: true }
  );

  const sesion = sesiones[key];

  // Si ya está en viaje activo, cualquier texto (incluso "Hola") va al chat del chofer
  if (sesion && sesion.paso === 'en_viaje' && tipo === 'texto' && !/^(cancelar|reiniciar)$/i.test(contenido.trim())) {
    const viaje = await Viaje.findOne({ idViaje: sesion.idViaje });
    if (viaje && viaje.estado !== 'finalizado' && viaje.estado !== 'cancelado') {
      viaje.mensajesChat.push({ remitente: 'pasajero', texto: contenido });
      await viaje.save();
      io.to(viaje.idViaje).emit('nuevo_mensaje_chat', { idViaje: viaje.idViaje, remitente: 'pasajero', texto: contenido });
      return;
    }
  }

  // Saludo e inicio de flujo
  if (!sesiones[key] || (tipo === 'texto' && /^(hola|inicio|pedir|taxi|menu|cancelar|reiniciar)$/i.test(contenido.trim()))) {
    sesiones[key] = { paso: 'esperando_origen', plataforma, userId, nombre: nombreUsuario || 'Pasajero' };
    const urlTerminos = DOMINIO + '/terminos.html';
    const urlPrivacidad = DOMINIO + '/privacidad.html';
    return enviarMensajeUsuario(plataforma, userId,
      `¡Hola! Bienvenido a GusDrive 🚕. Conectamos pasajeros con taxis en Durango, Gomez Palacio y Lerdo.\n` +
      `Al continuar y compartir tu ubicación, aceptas nuestros Términos y Condiciones disponible en: ${urlTerminos} y nuestro Aviso de Privacidad disponible en: ${urlPrivacidad}\n\n` +
      `📍 Por favor mándame tu ubicación actual usando el clip -> Ubicación -> Enviar mi ubicación actual.`
    );
  }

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
      vehiculoChofer: chofer.vehiculo, placasChofer: chofer.placas,
      fotoChofer: chofer.fotoChofer || ''
    });
    sesion.paso = 'en_viaje';
    sesion.idViaje = idViaje;
    io.emit('viaje_tomado', { idViaje, idChofer: chofer.idChofer, viaje });
    return enviarMensajeUsuario(plataforma, userId,
      `✅ *¡Contraoferta aceptada por $${monto} MXN!*\n\n` +
      `🚕 *Unidad:* ${chofer.vehiculo}\n` +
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
        { id: 'OFERTA_TAXIMETRO', title: 'Con taxímetro' }
      ]
    );
  }

  if (sesion.paso === 'esperando_tarifa') {
    if (tipo === 'boton' && contenido === 'OFERTA_TAXIMETRO') return lanzarOfertaViaje(sesion, 0, 'Taxímetro');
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
    idViaje, plataforma: sesion.plataforma, pasajeroId: sesion.userId, pasajeroNombre: sesion.nombre,
    contactoVisible: sesion.plataforma === 'telegram' ? `${sesion.nombre} (Telegram)` : sesion.userId,
    origen: sesion.origen, destino: sesion.destino, distanciaKm: sesion.distanciaKm || 0,
    tarifaAcordada: monto, tipoTarifa
  };
  ofertasPendientes[idViaje] = oferta;
  sesion.paso = 'buscando_chofer';
  sesion.idViaje = idViaje;
  io.emit('nueva_solicitud_viaje', oferta);
  return enviarMensajeUsuario(sesion.plataforma, sesion.userId,
    `🔎 Buscando taxis disponibles en GusDrive 🚕...\nTe avisaré en cuanto un conductor acepte tu viaje.`
  );
}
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
    if (entry?.statuses) return;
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
      await axios.post(getTgUrl('answerCallbackQuery'), { callback_query_id: cq.id }).catch(() => {});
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

io.on('connection', (socket) => {
  socket.on('unirse_viaje', (idViaje) => socket.join(idViaje));

  socket.on('chofer_disponible', async (data) => {
    if (!data?.idChofer) return;
    await Chofer.updateOne({ idChofer: data.idChofer }, { $set: { disponible: !!data.disponible, lat: data.lat, lng: data.lng } });
    if (data.disponible) Object.values(ofertasPendientes).forEach(of => socket.emit('nueva_solicitud_viaje', of));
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
      if (!chofer || !chofer.aprobado || chofer.pausado) return socket.emit('error_viaje', 'Cuenta no aprobada o pausada.');
      delete ofertasPendientes[idViaje];
      const pin = String(Math.floor(1000 + Math.random() * 9000));
      const viaje = await Viaje.create({
        idViaje, plataforma: oferta.plataforma, pasajeroId: oferta.pasajeroId,
        pasajeroNombre: oferta.pasajeroNombre, contactoVisible: oferta.contactoVisible,
        origen: oferta.origen, destino: oferta.destino, distanciaKm: oferta.distanciaKm,
        tarifaAcordada: oferta.tarifaAcordada, tipoTarifa: oferta.tipoTarifa,
        pinAbordaje: pin, estado: 'aceptado',
        idChofer: chofer.idChofer, nombreChofer: chofer.nombre, telefonoChofer: chofer.telefono,
        vehiculoChofer: chofer.vehiculo, placasChofer: chofer.placas,
        fotoChofer: chofer.fotoChofer || ''
      });
      const key = `${oferta.plataforma}:${oferta.pasajeroId}`;
      if (sesiones[key]) { sesiones[key].paso = 'en_viaje'; sesiones[key].idViaje = idViaje; }
      io.emit('viaje_tomado', { idViaje, idChofer: chofer.idChofer, viaje });
      await enviarMensajeUsuario(oferta.plataforma, oferta.pasajeroId,
        `✅ *¡Taxi asignado en GusDrive 🚕!*\n\n` +
        `🚕 *Unidad:* ${chofer.vehiculo}\n` +
        `🪪 *Placas:* ${chofer.placas}\n` +
        `👤 *Conductor:* ${chofer.nombre}\n` +
        `🔐 *PIN de abordaje:* *${pin}*\n\n` +
        `📍 Sigue tu taxi en vivo aquí:\n${DOMINIO}/rastreo/${idViaje}`
      );
    } catch (e) { console.error('Error aceptar_viaje:', e.message); }
  });

  socket.on('enviar_contraoferta', async (data) => {
    try {
      const { idViaje, idChofer } = data;
      const monto = Number(data.nuevoMonto || data.monto);
      const oferta = ofertasPendientes[idViaje];
      const chofer = await Chofer.findOne({ idChofer }).select('nombre vehiculo');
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

  socket.on('mensaje_chat_pasajero_web', async (data) => {
    try {
      const { idViaje, texto } = data;
      const viaje = await Viaje.findOne({ idViaje });
      if (!viaje) return;
      viaje.mensajesChat.push({ remitente: 'pasajero', texto });
      await viaje.save();
      io.to(idViaje).emit('nuevo_mensaje_chat', { idViaje, remitente: 'pasajero', texto });
    } catch (e) { console.error('Error chat pasajero web:', e.message); }
  });

  socket.on('chofer_llego', async (data) => {
    try {
      const viaje = await Viaje.findOneAndUpdate(
        { idViaje: data.idViaje },
        { $set: { estado: 'chofer_en_punto' } },
        { new: true }
      );
      if (viaje) {
        io.to(data.idViaje).emit('estado_viaje_actualizado', { idViaje: data.idViaje, estado: 'chofer_en_punto' });
        await enviarMensajeUsuario(
          viaje.plataforma,
          viaje.pasajeroId,
          `📍 *¡Tu taxi GusDrive 🚕 ya llegó al punto de recogida!*\n\n` +
          `🚕 *Unidad:* ${viaje.vehiculoChofer} (Placas: ${viaje.placasChofer})\n` +
          `🔐 *Tu PIN de abordaje:* *${viaje.pinAbordaje}*\n\n` +
          `⏳ *Nota:* El conductor esperará únicamente *2 minutos* en el punto. ¡Te esperamos afuera!`
        );
      }
    } catch (e) { console.error('Error chofer_llego:', e.message); }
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
      delete sesiones[`${viaje.plataforma}:${viaje.pasajeroId}`];
      io.to(data.idViaje).emit('estado_viaje_actualizado', { idViaje: data.idViaje, estado: 'finalizado' });
      await enviarMensajeUsuario(viaje.plataforma, viaje.pasajeroId, '🏁 *Has llegado a tu destino.* Gracias por viajar con GusDrive 🚕.');
    }
  });
});

app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
server.listen(PORT, async () => {
  console.log(`🚀 Servidor GusDrive activo en puerto ${PORT}`);
  if (TELEGRAM_BOT_TOKEN) {
    try {
      await axios.post(getTgUrl('setWebhook'), {
        url: `${DOMINIO}/telegram-webhook`
      });
      console.log(`✅ Webhook de Telegram registrado en ${DOMINIO}/telegram-webhook`);
    } catch (e) { console.error('⚠️ Error registrando webhook Telegram:', e.message); }
  }
});
