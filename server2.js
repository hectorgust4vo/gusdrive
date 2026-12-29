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
app.use(express.json({ limit: '8mb' }));
app.use(express.static('public'));
app.use(express.static(__dirname));
app.use('/leaflet', express.static(path.join(__dirname, 'node_modules/leaflet/dist')));

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  maxHttpBufferSize: 1e7
});

const PIN_DESARROLLADOR = '8901';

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
  nip: String,
  auto: String,
  placas: String,
  fotoChofer: String,
  qrImagen: String,
  aprobado: { type: Boolean, default: false },
  pausado: { type: Boolean, default: false },
  fechaRegistro: { type: Date, default: Date.now },
  ultimaConexion: { type: Date, default: Date.now }
});

const PasajeroSchema = new mongoose.Schema({
  idPasajero: { type: String, unique: true, required: true },
  canal: { type: String, default: 'whatsapp' },
  telefonoOId: String,
  nombre: String,
  totalSolicitudes: { type: Number, default: 0 },
  fechaRegistro: { type: Date, default: Date.now },
  ultimoContacto: { type: Date, default: Date.now }
});

const MensajeChatSchema = new mongoose.Schema({
  remitente: String,
  texto: String,
  hora: String,
  fecha: { type: Date, default: Date.now }
}, { _id: false });

const ViajeSchema = new mongoose.Schema({
  idViaje: { type: String, unique: true, required: true },
  canal: { type: String, default: 'whatsapp' },
  pasajeroTelefono: String,
  pasajeroNombre: String,
  origen: { lat: Number, lng: Number },
  destino: { lat: Number, lng: Number },
  distanciaKm: String,
  oferta: Number,
  modalidad: { type: String, default: 'OFERTA' },
  pin: Number,
  idChofer: String,
  choferNombre: String,
  auto: String,
  placas: String,
  fotoChofer: String,
  estado: { type: String, default: 'SOLICITADO' },
  mensajes: [MensajeChatSchema],
  fechaSolicitud: { type: Date, default: Date.now },
  fechaInicio: Date,
  fechaFin: Date
});

const Chofer = mongoose.model('Chofer', ChoferSchema);
const Pasajero = mongoose.model('Pasajero', PasajeroSchema);
const Viaje = mongoose.model('Viaje', ViajeSchema);

const sesionesUsuarios = {};
const choferesConectados = {};
const viajesActivos = {};
const ofertasPendientes = {};

function buscarArchivoHtml(nombreArchivo) {
  const rutaEnPublic = path.join(__dirname, 'public', nombreArchivo);
  if (fs.existsSync(rutaEnPublic)) return rutaEnPublic;
  const rutaEnRaiz = path.join(__dirname, nombreArchivo);
  if (fs.existsSync(rutaEnRaiz)) return rutaEnRaiz;
  return null;
}

function obtenerHoraCorta() {
  return new Date().toLocaleTimeString('es-MX', {
    timeZone: 'America/Mexico_City',
    hour: '2-digit',
    minute: '2-digit'
  });
}

async function registrarActividadPasajero(idUsuario, canal, nombrePerfil, incrementoViaje) {
  if (mongoose.connection.readyState !== 1) return;
  try {
    const idLimpio = String(idUsuario).replace(/^tg:/, '');
    const updateObj = {
      $set: {
        canal: canal,
        telefonoOId: idLimpio,
        ultimoContacto: new Date()
      },
      $setOnInsert: {
        idPasajero: idUsuario,
        fechaRegistro: new Date()
      }
    };
    if (nombrePerfil && nombrePerfil !== 'Usuario') {
      updateObj.$set.nombre = nombrePerfil;
    } else {
      updateObj.$setOnInsert.nombre = nombrePerfil || 'Usuario';
    }
    if (incrementoViaje) {
      updateObj.$inc = { totalSolicitudes: 1 };
    }
    await Pasajero.findOneAndUpdate(
      { idPasajero: idUsuario },
      updateObj,
      { upsert: true, new: true }
    );
  } catch (e) {
    console.warn('Error guardando pasajero:', e.message);
  }
}

async function obtenerNombrePasajero(idUsuario, sesion) {
  if (sesion && sesion.nombreUsuario && sesion.nombreUsuario !== 'Usuario') {
    return sesion.nombreUsuario;
  }
  if (mongoose.connection.readyState === 1) {
    try {
      const p = await Pasajero.findOne({ idPasajero: idUsuario }).lean();
      if (p && p.nombre && p.nombre !== 'Usuario') {
        if (sesion) sesion.nombreUsuario = p.nombre;
        return p.nombre;
      }
    } catch (_) {}
  }
  return 'Usuario';
}

function formatearContactoChofer(canal, idUsuario, nombrePasajero) {
  if (canal === 'telegram') {
    const limpio = (nombrePasajero && nombrePasajero !== 'Usuario') ? nombrePasajero : 'Cliente Telegram';
    return limpio + ' (Telegram)';
  }
  const telLimpio = String(idUsuario).replace(/^521/, '52');
  if (nombrePasajero && nombrePasajero !== 'Usuario') {
    return nombrePasajero + ' (' + telLimpio + ')';
  }
  return telLimpio;
}

// ==========================================
// EXTRACTOR INTELIGENTE DE COORDENADAS DESDE LINKS DE WHATSAPP
// ==========================================

function parsearCoordsDeTexto(texto) {
  if (!texto) return null;
  const patrones = [
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,
    /[?&](?:q|ll|query|destination|center|daddr|saddr)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/i,
    /\/(?:place|search|dir)\/(-?\d+\.\d+),(-?\d+\.\d+)/i,
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
    /(-?\d{1,2}\.\d{4,})\s*,\s*(-?\d{1,3}\.\d{4,})/
  ];
  for (const regex of patrones) {
    const match = texto.match(regex);
    if (match) {
      const lat = parseFloat(match[1]);
      const lng = parseFloat(match[2]);
      if (!isNaN(lat) && !isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        return { lat, lng };
      }
    }
  }
  return null;
}

async function extraerUbicacionDeMensajeTexto(texto) {
  if (!texto) return null;

  let coords = parsearCoordsDeTexto(texto);
  if (coords) return coords;

  const urlMatch = texto.match(/https?:\/\/[^\s]+/i);
  if (urlMatch) {
    const url = urlMatch[0];
    try {
      const res = await axios.get(url, {
        maxRedirects: 6,
        timeout: 6000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        },
        validateStatus: () => true
      });

      const urlFinal = (res.request && res.request.res && res.request.res.responseUrl) || '';
      coords = parsearCoordsDeTexto(urlFinal);
      if (coords) return coords;

      if (typeof res.data === 'string') {
        coords = parsearCoordsDeTexto(res.data);
        if (coords) return coords;
      }
    } catch (err) {
      console.warn('No se pudo expandir enlace de mapa:', err.message);
    }
  }

  return null;
}

// ==========================================
// 1. PAGINA DE INICIO Y CALCULO DE TARIFA
// ==========================================

app.get('/', function (req, res) {
  const telefonoBot = process.env.NUMERO_WHATSAPP_PUBLICO || '528712437033';
  const linkWhatsapp = 'https://' + 'wa.me/' + telefonoBot + '?text=Hola';
  const botTgUser = (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '');
  const linkTelegram = botTgUser
    ? 'https://' + 't.me/' + botTgUser + '?start=hola'
    : 'https://' + 't.me/+' + telefonoBot;

  const html = [
    '<!DOCTYPE html>',
    '<html lang="es">',
    '<head>',
    '  <meta charset="UTF-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '  <title>GusDrive - Transporte Digital</title>',
    '  <link rel="icon" type="image/png" href="/logo.png">',
    '  <link rel="apple-touch-icon" href="/logo.png">',
    '  <style>',
    '    * { box-sizing: border-box; }',
    '    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #fff; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 20px; }',
    '    .card { background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 28px 24px; max-width: 400px; width: 100%; text-align: center; box-shadow: 0 10px 25px rgba(0,0,0,0.4); }',
    '    .logo-wrap { width: 92px; height: 92px; border-radius: 22px; margin: 0 auto 16px; overflow: hidden; box-shadow: 0 6px 18px rgba(37, 99, 235, 0.35); background: transparent; }',
    '    .logo-img { width: 100%; height: 100%; object-fit: cover; display: block; transform: scale(1.08); }',
    '    h1 { color: #38bdf8; margin: 0 0 8px; font-size: 28px; }',
    '    p { color: #cbd5e1; font-size: 15px; line-height: 1.5; margin-bottom: 24px; }',
    '    .btn { display: block; width: 100%; padding: 15px; border-radius: 10px; text-decoration: none; font-weight: bold; font-size: 16px; margin-bottom: 12px; transition: opacity 0.2s; }',
    '    .btn:hover { opacity: 0.9; }',
    '    .btn-chofer { background: linear-gradient(135deg, #2563eb, #1d4ed8); color: #ffffff; box-shadow: 0 4px 12px rgba(37, 99, 235, 0.35); }',
    '    .btn-msg { background: #0284c7; color: #ffffff; border: 1px solid #38bdf8; }',
    '  </style>',
    '</head>',
    '<body>',
    '  <div class="card">',
    '    <div class="logo-wrap">',
    '      <img src="/logo.png" alt="Logo GusDrive" class="logo-img">',
    '    </div>',
    '    <h1>GusDrive</h1>',
    '    <p>Pide tu viaje directo por WhatsApp o Telegram.</p>',
    '    <a href="/chofer.html" class="btn btn-chofer">🚕 Menu Conductor</a>',
    '    <a href="' + linkWhatsapp + '" target="_blank" class="btn btn-msg">💬 Pedir viaje por WhatsApp</a>',
    '    <a href="' + linkTelegram + '" target="_blank" class="btn btn-msg">💬 Pedir viaje por Telegram</a>',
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
  if (total < 35) total = 35;
  const tarifaRedondeada = Math.round(total / 5) * 5;
  return {
    km: km.toFixed(1),
    tarifaBase: tarifaRedondeada
  };
}

// ==========================================
// 2. API REST (CHOFERES, LOGIN, VIAJES Y ADMIN)
// ==========================================

app.post('/api/choferes', async function (req, res) {
  try {
    const datos = req.body;
    if (!datos.idChofer) return res.status(400).json({ error: 'Falta idChofer' });

    if (mongoose.connection.readyState === 1) {
      let chofer = await Chofer.findOne({ idChofer: datos.idChofer });
      if (chofer) {
        if (chofer.aprobado) {
          return res.status(403).json({
            error: 'Tu perfil ya fue aprobado y está bloqueado por seguridad. Contacta al administrador para cualquier cambio.'
          });
        }
        chofer.choferNombre = datos.choferNombre;
        chofer.telefono = datos.telefono;
        if (datos.nip) chofer.nip = String(datos.nip).trim();
        chofer.auto = datos.auto;
        chofer.placas = datos.placas;
        if (datos.fotoChofer) chofer.fotoChofer = datos.fotoChofer;
        if (datos.qrImagen) chofer.qrImagen = datos.qrImagen;
        chofer.ultimaConexion = new Date();
        await chofer.save();
      } else {
        chofer = await Chofer.create({
          idChofer: datos.idChofer,
          choferNombre: datos.choferNombre,
          telefono: datos.telefono,
          nip: datos.nip ? String(datos.nip).trim() : '',
          auto: datos.auto,
          placas: datos.placas,
          fotoChofer: datos.fotoChofer || '',
          qrImagen: datos.qrImagen || '',
          aprobado: false,
          pausado: false
        });
      }
      const choferSeguro = chofer.toObject();
      delete choferSeguro.nip;
      return res.json({ ok: true, chofer: choferSeguro });
    }
    res.json({ ok: true, chofer: Object.assign({}, datos, { aprobado: true, pausado: false }) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/choferes/login', async function (req, res) {
  try {
    const telefono = String(req.body.telefono || '').trim();
    const nip = String(req.body.nip || '').trim();

    if (!telefono || !nip) {
      return res.status(400).json({ error: 'Ingresa tu teléfono y tu NIP de 4 dígitos.' });
    }

    if (mongoose.connection.readyState === 1) {
      const chofer = await Chofer.findOne({
        $or: [{ telefono: telefono }, { idChofer: 'CH-' + telefono }]
      });

      if (!chofer) {
        return res.status(404).json({ error: 'No existe ninguna cuenta con ese número de teléfono.' });
      }

      if (!chofer.nip) {
        chofer.nip = nip;
        chofer.ultimaConexion = new Date();
        await chofer.save();
      } else if (String(chofer.nip) !== nip) {
        return res.status(401).json({ error: 'NIP incorrecto. Intenta nuevamente.' });
      } else {
        chofer.ultimaConexion = new Date();
        await chofer.save();
      }

      const choferSeguro = chofer.toObject();
      delete choferSeguro.nip;
      return res.json({ ok: true, chofer: choferSeguro });
    }

    res.status(503).json({ error: 'Base de datos no disponible en este momento.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/choferes/:idChofer', async function (req, res) {
  try {
    if (mongoose.connection.readyState === 1) {
      const chofer = await Chofer.findOne({ idChofer: req.params.idChofer }).select('-nip').lean();
      if (!chofer) return res.status(404).json({ error: 'No encontrado' });
      return res.json(chofer);
    }
    res.json({ aprobado: true, pausado: false });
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
        const nombrePrevio = sesionesUsuarios[viaje.pasajeroTelefono].nombreUsuario;
        sesionesUsuarios[viaje.pasajeroTelefono] = { estado: 'INICIO', nombreUsuario: nombrePrevio };
      }
      const detalleCobro = viaje.modalidad === 'TAXIMETRO'
        ? 'Total a pagar en efectivo según lo marcado por el taxímetro.'
        : 'Total pagado en efectivo: $' + viaje.oferta + ' MXN.';

      await enviarTextoUnificado(
        viaje.pasajeroTelefono,
        '🏁 Has llegado a tu destino.\n' + detalleCobro + '\n\n¡Gracias por viajar con GusDrive 🚕! Escribe "Hola" cuando necesites otro viaje.'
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

function verificarPinDeveloper(req, res) {
  const pin = String((req.body && req.body.pinDeveloper) || '').trim();
  if (pin !== PIN_DESARROLLADOR) {
    res.status(403).json({ error: 'PIN de desarrollador incorrecto.' });
    return false;
  }
  return true;
}

app.get('/api/admin/resumen', async function (req, res) {
  if (!verificarClaveAdmin(req, res)) return;
  try {
    if (mongoose.connection.readyState === 1) {
      const choferes = await Chofer.find().select('-nip').sort({ fechaRegistro: -1 }).lean();
      const pasajeros = await Pasajero.find().sort({ ultimoContacto: -1 }).limit(300).lean();
      const viajes = await Viaje.find().sort({ fechaSolicitud: -1 }).limit(150).lean();
      return res.json({ choferes, pasajeros, viajes });
    }
    res.json({ choferes: [], pasajeros: [], viajes: [] });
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
        { aprobado: true, pausado: false },
        { new: true }
      ).select('-nip');
      if (chofer) {
        io.emit('estado_chofer_actualizado', {
          idChofer: chofer.idChofer,
          aprobado: true,
          pausado: false
        });
      }
      return res.json({ ok: true, chofer });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/choferes/pausar', async function (req, res) {
  if (!verificarClaveAdmin(req, res)) return;
  try {
    const id = req.body.id;
    const pausar = Boolean(req.body.pausado);
    if (mongoose.connection.readyState === 1) {
      const chofer = await Chofer.findOneAndUpdate(
        { $or: [{ idChofer: id }, { _id: mongoose.isValidObjectId(id) ? id : null }] },
        { pausado: pausar },
        { new: true }
      ).select('-nip');
      if (chofer) {
        io.emit('estado_chofer_actualizado', {
          idChofer: chofer.idChofer,
          aprobado: chofer.aprobado,
          pausado: chofer.pausado
        });
      }
      return res.json({ ok: true, chofer });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/choferes/eliminar', async function (req, res) {
  if (!verificarClaveAdmin(req, res)) return;
  if (!verificarPinDeveloper(req, res)) return;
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

app.post('/api/admin/pasajeros/eliminar', async function (req, res) {
  if (!verificarClaveAdmin(req, res)) return;
  if (!verificarPinDeveloper(req, res)) return;
  try {
    const id = req.body.id;
    if (mongoose.connection.readyState === 1) {
      await Pasajero.deleteOne({ $or: [{ idPasajero: id }, { _id: mongoose.isValidObjectId(id) ? id : null }] });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/viajes/eliminar', async function (req, res) {
  if (!verificarClaveAdmin(req, res)) return;
  if (!verificarPinDeveloper(req, res)) return;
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
// 3. FLUJO UNIFICADO DE BOT (WHATSAPP Y TELEGRAM)
// ==========================================

async function asignarYNotificarViaje(datosAsignacion) {
  const {
    idViaje,
    pasajeroTelefono,
    idChofer,
    choferNombre,
    auto,
    placas,
    fotoChofer,
    ofertaFinal,
    modalidadFinal
  } = datosAsignacion;

  let viajeDb = null;
  if (mongoose.connection.readyState === 1) {
    viajeDb = await Viaje.findOne({ idViaje: idViaje }).lean();
  }

  const destinoTel = pasajeroTelefono || (viajeDb && viajeDb.pasajeroTelefono);
  const sesionPasajero = sesionesUsuarios[destinoTel];
  const ofertaPrev = ofertasPendientes[idViaje];

  const origen = (sesionPasajero && sesionPasajero.origen) || (ofertaPrev && ofertaPrev.origen) || (viajeDb && viajeDb.origen) || { lat: 24.0226, lng: -104.6828 };
  const destino = (sesionPasajero && sesionPasajero.destino) || (ofertaPrev && ofertaPrev.destino) || (viajeDb && viajeDb.destino) || null;
  const distanciaKm = (sesionPasajero && sesionPasajero.distanciaKm) || (ofertaPrev && ofertaPrev.distanciaKm) || (viajeDb && viajeDb.distanciaKm) || '0';
  const pin = (sesionPasajero && sesionPasajero.pin) || (ofertaPrev && ofertaPrev.pin) || (viajeDb && viajeDb.pin) || Math.floor(1000 + Math.random() * 9000);
  const modalidad = modalidadFinal || (sesionPasajero && sesionPasajero.modalidad) || (ofertaPrev && ofertaPrev.modalidad) || (viajeDb && viajeDb.modalidad) || 'OFERTA';
  const oferta = modalidad === 'TAXIMETRO'
    ? 0
    : (ofertaFinal !== undefined ? ofertaFinal : ((sesionPasajero && sesionPasajero.oferta) || (ofertaPrev && ofertaPrev.oferta) || (viajeDb && viajeDb.oferta) || 35));

  const canal = String(destinoTel).startsWith('tg:') ? 'telegram' : 'whatsapp';
  const nombrePasajero = await obtenerNombrePasajero(destinoTel, sesionPasajero);
  const contactoVisible = formatearContactoChofer(canal, destinoTel, nombrePasajero);

  viajesActivos[idViaje] = {
    idViaje,
    canal,
    pasajeroTelefono: destinoTel,
    pasajeroNombre: nombrePasajero,
    contactoVisible,
    origen,
    destino,
    distanciaKm,
    pin,
    oferta,
    modalidad,
    idChofer: idChofer || '',
    choferNombre,
    auto,
    placas,
    fotoChofer: fotoChofer || '',
    estado: 'EN_CAMINO'
  };

  if (sesionPasajero) {
    sesionPasajero.estado = 'EN_VIAJE';
    sesionPasajero.idViaje = idViaje;
    sesionPasajero.contraoferta = null;
  }

  delete ofertasPendientes[idViaje];

  if (mongoose.connection.readyState === 1) {
    await Viaje.findOneAndUpdate(
      { idViaje: idViaje },
      {
        idChofer: idChofer || '',
        choferNombre,
        auto,
        placas,
        fotoChofer: fotoChofer || '',
        oferta,
        modalidad,
        estado: 'EN_CAMINO'
      }
    );
  }

  io.emit('viaje_tomado', { idViaje });

  const baseUrl = process.env.DOMINIO_PUBLICO || 'https://gusdriveapp.com';
  const linkRastreo = baseUrl + '/rastreo/' + idViaje;
  const lineaTarifa = modalidad === 'TAXIMETRO'
    ? 'Tarifa: Taxímetro oficial'
    : 'Tarifa acordada: $' + oferta + ' MXN (Efectivo)';

  await enviarTextoUnificado(
    destinoTel,
    '✅ ¡Conductor asignado!\n\nChofer: ' + choferNombre +
    '\nAuto: ' + auto +
    '\nPlacas: ' + placas +
    '\n' + lineaTarifa +
    '\n\n🔐 Tu PIN de seguridad para abordar es: ' + pin +
    '\n\nSigue su llegada en vivo aquí:\n' + linkRastreo +
    '\n\n💬 Puedes escribir mensajes aquí mismo para comunicarte con tu conductor.'
  );

  return viajesActivos[idViaje];
}

async function publicarSolicitudViaje(idUsuario, sesion, canal, montoFinal, modalidad) {
  const pinSeguridad = Math.floor(1000 + Math.random() * 9000);
  const idViajeNuevo = 'VJ-' + Date.now();
  const nombrePasajero = await obtenerNombrePasajero(idUsuario, sesion);
  const contactoVisible = formatearContactoChofer(canal, idUsuario, nombrePasajero);

  sesion.pin = pinSeguridad;
  sesion.oferta = montoFinal;
  sesion.modalidad = modalidad;
  sesion.idViaje = idViajeNuevo;
  sesion.contraoferta = null;

  const solicitudViaje = {
    idViaje: idViajeNuevo,
    canal: canal,
    pasajeroTelefono: idUsuario,
    pasajeroNombre: nombrePasajero,
    contactoVisible: contactoVisible,
    origen: sesion.origen,
    destino: sesion.destino,
    distanciaKm: sesion.distanciaKm,
    oferta: montoFinal,
    modalidad: modalidad,
    pin: pinSeguridad
  };

  ofertasPendientes[idViajeNuevo] = solicitudViaje;

  await registrarActividadPasajero(idUsuario, canal, nombrePasajero, true);

  if (mongoose.connection.readyState === 1) {
    await Viaje.create({
      idViaje: idViajeNuevo,
      canal: canal,
      pasajeroTelefono: idUsuario,
      pasajeroNombre: nombrePasajero,
      origen: sesion.origen,
      destino: sesion.destino,
      distanciaKm: sesion.distanciaKm,
      oferta: montoFinal,
      modalidad: modalidad,
      pin: pinSeguridad,
      estado: 'SOLICITADO',
      mensajes: []
    });
  }

  sesion.estado = 'BUSCANDO_CHOFER';

  const textoEspera = modalidad === 'TAXIMETRO'
    ? 'Publicando tu solicitud con Taxímetro oficial a los conductores cercanos...\n\nEn cuanto un conductor acepte te enviaremos sus datos y tu PIN de seguridad.\n\n(Escribe "cancelar" si deseas cancelar).'
    : 'Publicando tu oferta de $' + montoFinal + ' MXN a los conductores cercanos...\n\nEn cuanto un conductor acepte te enviaremos sus datos y tu PIN de seguridad.\n\n(Escribe "cancelar" si deseas cancelar).';

  await enviarTextoUnificado(idUsuario, textoEspera);
  io.emit('nueva_oferta_viaje', solicitudViaje);
}

async function procesarMensajeEntrante(idUsuario, entrada, canal, nombrePerfil) {
  if (!sesionesUsuarios[idUsuario]) {
    sesionesUsuarios[idUsuario] = { estado: 'INICIO', nombreUsuario: nombrePerfil || 'Usuario' };
  } else if (nombrePerfil && nombrePerfil !== 'Usuario') {
    sesionesUsuarios[idUsuario].nombreUsuario = nombrePerfil;
  }

  const sesion = sesionesUsuarios[idUsuario];
  await registrarActividadPasajero(idUsuario, canal, sesion.nombreUsuario, false);

  try {
    const textoLimpio = entrada.texto ? entrada.texto.trim() : '';
    const textoMinusculas = textoLimpio.toLowerCase();

    if (textoMinusculas === 'cancelar' || textoMinusculas === '/cancelar') {
      const idViajeCancelar = sesion.idViaje;
      if (idViajeCancelar) {
        delete ofertasPendientes[idViajeCancelar];
        delete viajesActivos[idViajeCancelar];
        io.emit('viaje_cancelado_pasajero', { idViaje: idViajeCancelar });

        if (mongoose.connection.readyState === 1) {
          await Viaje.findOneAndUpdate(
            { idViaje: idViajeCancelar },
            { estado: 'CANCELADO', fechaFin: new Date() }
          );
        }
      }
      const nombrePrevio = sesion.nombreUsuario;
      sesionesUsuarios[idUsuario] = { estado: 'INICIO', nombreUsuario: nombrePrevio };
      await enviarTextoUnificado(idUsuario, 'Viaje cancelado. Escribe "Hola" cuando necesites otro servicio.');
      return;
    }

    // Recuperar viaje activo desde MongoDB si Render se reinició durante el viaje
    if (sesion.estado === 'INICIO' && mongoose.connection.readyState === 1) {
      const viajeEnCursoDb = await Viaje.findOne({
        pasajeroTelefono: idUsuario,
        estado: { $in: ['EN_CAMINO', 'EN_CURSO'] }
      }).sort({ fechaSolicitud: -1 }).lean();

      if (viajeEnCursoDb) {
        sesion.estado = 'EN_VIAJE';
        sesion.idViaje = viajeEnCursoDb.idViaje;
        viajesActivos[viajeEnCursoDb.idViaje] = viajeEnCursoDb;
      }
    }

    if (sesion.estado === 'EN_VIAJE' && sesion.idViaje) {
      if (textoLimpio) {
        const horaActual = obtenerHoraCorta();
        if (mongoose.connection.readyState === 1) {
          await Viaje.findOneAndUpdate(
            { idViaje: sesion.idViaje },
            {
              $push: {
                mensajes: {
                  remitente: 'pasajero',
                  texto: textoLimpio,
                  hora: horaActual,
                  fecha: new Date()
                }
              }
            }
          );
        }
        io.emit('mensaje_chat_viaje', {
          idViaje: sesion.idViaje,
          remitente: 'pasajero',
          texto: textoLimpio,
          hora: horaActual
        });
      } else {
        await enviarTextoUnificado(idUsuario, 'Solo puedes enviar mensajes de texto al conductor.');
      }
      return;
    }

    if (sesion.estado === 'INICIO') {
      sesion.estado = 'ESPERANDO_ORIGEN';
      const instruccionOrigen = canal === 'telegram'
        ? 'Hola, bienvenido a GusDrive 🚕.\n\nPor favor mándame tu ubicación actual usando el clip (📎) -> Ubicación -> Enviar mi ubicación actual.'
        : 'Hola, bienvenido a GusDrive 🚕.\n\nPor favor mándame tu ubicación actual usando el clip de WhatsApp -> Ubicación -> Enviar mi ubicación actual.';
      await enviarTextoUnificado(idUsuario, instruccionOrigen);

    } else if (sesion.estado === 'ESPERANDO_ORIGEN') {
      let coordsOrigen = entrada.location || null;
      if (!coordsOrigen && entrada.texto) {
        coordsOrigen = await extraerUbicacionDeMensajeTexto(entrada.texto);
      }

      if (coordsOrigen) {
        sesion.origen = coordsOrigen;
        sesion.estado = 'ESPERANDO_DESTINO';
        await enviarTextoUnificado(
          idUsuario,
          'Ubicación de recogida recibida.\n\nAhora mándame en el mapa a dónde vas usando el clip -> Ubicación (puedes enviar el pin o buscar el lugar).'
        );
      } else {
        await enviarTextoUnificado(idUsuario, 'Por favor usa el clip y selecciona Ubicación para saber dónde recogerte.');
      }

    } else if (sesion.estado === 'ESPERANDO_DESTINO') {
      let coordsDestino = entrada.location || null;
      if (!coordsDestino && entrada.texto) {
        coordsDestino = await extraerUbicacionDeMensajeTexto(entrada.texto);
      }

      if (coordsDestino) {
        sesion.destino = coordsDestino;
        sesion.estado = 'CONFIRMANDO_OFERTA';

        const calculo = calcularTarifaSugerida(sesion.origen, sesion.destino);
        sesion.distanciaKm = calculo.km;
        sesion.tarifaBase = calculo.tarifaBase;

        await enviarBotonesUnificado(
          idUsuario,
          'Distancia estimada: ' + calculo.km + ' km.\nLa tarifa sugerida para tu ruta es de $' + calculo.tarifaBase + ' MXN (Efectivo).\n\n¿Cómo deseas viajar?',
          [
            { id: 'OFERTA_BASE', title: 'Ofertar $' + calculo.tarifaBase },
            { id: 'OTRA_O_TAXIMETRO', title: 'Otra / Taxímetro' },
            { id: 'CANCELAR', title: 'Cancelar' }
          ]
        );
      } else {
        await enviarTextoUnificado(idUsuario, 'No pude leer la ubicación de destino. Por favor manda el pin de tu destino usando el clip -> Ubicación.');
      }

    } else if (sesion.estado === 'CONFIRMANDO_OFERTA') {
      const botonId = entrada.botonId || '';

      if (botonId === 'CANCELAR' || textoMinusculas === 'cancelar') {
        const nombrePrevio = sesion.nombreUsuario;
        sesionesUsuarios[idUsuario] = { estado: 'INICIO', nombreUsuario: nombrePrevio };
        await enviarTextoUnificado(idUsuario, 'Viaje cancelado.');
        return;
      }

      if (botonId === 'OFERTA_BASE') {
        await publicarSolicitudViaje(idUsuario, sesion, canal, sesion.tarifaBase, 'OFERTA');
        return;
      }

      if (botonId === 'OTRA_O_TAXIMETRO') {
        sesion.estado = 'ESPERANDO_MONTO_O_TAXIMETRO';
        await enviarBotonesUnificado(
          idUsuario,
          'Escribe la cantidad en pesos que deseas ofertar (mínimo $25 MXN) o toca el botón para viajar con Taxímetro oficial:',
          [
            { id: 'USAR_TAXIMETRO', title: '📟 Usar Taxímetro' },
            { id: 'CANCELAR', title: 'Cancelar' }
          ]
        );
        return;
      }

      await enviarBotonesUnificado(
        idUsuario,
        'Por favor selecciona una de las opciones:',
        [
          { id: 'OFERTA_BASE', title: 'Ofertar $' + sesion.tarifaBase },
          { id: 'OTRA_O_TAXIMETRO', title: 'Otra / Taxímetro' },
          { id: 'CANCELAR', title: 'Cancelar' }
        ]
      );

    } else if (sesion.estado === 'ESPERANDO_MONTO_O_TAXIMETRO') {
      const botonId = entrada.botonId || '';

      if (botonId === 'CANCELAR' || textoMinusculas === 'cancelar') {
        const nombrePrevio = sesion.nombreUsuario;
        sesionesUsuarios[idUsuario] = { estado: 'INICIO', nombreUsuario: nombrePrevio };
        await enviarTextoUnificado(idUsuario, 'Viaje cancelado.');
        return;
      }

      if (botonId === 'USAR_TAXIMETRO' || textoMinusculas === 'taximetro' || textoMinusculas === 'taxímetro') {
        await publicarSolicitudViaje(idUsuario, sesion, canal, 0, 'TAXIMETRO');
        return;
      }

      const numeroExtraido = textoLimpio.replace(/[^0-9]/g, '');
      const montoEscrito = parseInt(numeroExtraido, 10);

      if (!montoEscrito || isNaN(montoEscrito)) {
        await enviarTextoUnificado(idUsuario, 'Por favor escribe solo el número en pesos (ejemplo: 45) o toca el botón "Usar Taxímetro".');
        return;
      }

      if (montoEscrito < 25) {
        await enviarTextoUnificado(idUsuario, '⚠️ La oferta mínima permitida es de $25 MXN. Escribe una cantidad de $25 o mayor, o elige Taxímetro.');
        return;
      }

      await publicarSolicitudViaje(idUsuario, sesion, canal, montoEscrito, 'OFERTA');

    } else if (sesion.estado === 'BUSCANDO_CHOFER') {
      const botonId = entrada.botonId || '';

      if (botonId === 'ACEPTAR_CONTRAOFERTA' && sesion.contraoferta) {
        const co = sesion.contraoferta;
        const viajeAsignado = await asignarYNotificarViaje({
          idViaje: co.idViaje,
          pasajeroTelefono: idUsuario,
          idChofer: co.idChofer,
          choferNombre: co.choferNombre,
          auto: co.auto,
          placas: co.placas,
          fotoChofer: co.fotoChofer || '',
          ofertaFinal: co.nuevoMonto,
          modalidadFinal: 'OFERTA'
        });

        io.emit('contraoferta_aceptada_chofer', viajeAsignado);
        return;
      }

      if (botonId === 'RECHAZAR_CONTRAOFERTA' && sesion.contraoferta) {
        const co = sesion.contraoferta;
        sesion.contraoferta = null;
        io.emit('contraoferta_rechazada_chofer', {
          idViaje: co.idViaje,
          idChofer: co.idChofer
        });
        await enviarTextoUnificado(
          idUsuario,
          'Contraoferta rechazada. Tu solicitud original sigue activa esperando a otro conductor...'
        );
        return;
      }

      await enviarTextoUnificado(
        idUsuario,
        'Seguimos buscando conductor para tu viaje. Si deseas cancelar escribe "cancelar".'
      );
    }
  } catch (error) {
    console.error('Error procesando mensaje (' + canal + '):', error.response ? error.response.data : error.message);
  }
}

// ==========================================
// 4. WEBHOOKS DE WHATSAPP Y TELEGRAM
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
    for (const st of value.statuses) {
      if (st.status === 'failed') {
        console.error('❌ ERROR ENTREGA META:', JSON.stringify(st, null, 2));
      }
    }
  }

  const message = value && value.messages && value.messages[0];
  if (!message) return;

  const contactoWa = value && value.contacts && value.contacts[0];
  const nombreWa = (contactoWa && contactoWa.profile && contactoWa.profile.name) || 'Usuario';

  const telefono = message.from;
  const tipoMensaje = message.type;
  const entrada = {};

  if (tipoMensaje === 'text') {
    entrada.texto = message.text.body;
  } else if (tipoMensaje === 'location') {
    entrada.location = { lat: message.location.latitude, lng: message.location.longitude };
  } else if (tipoMensaje === 'interactive' && message.interactive.button_reply) {
    entrada.botonId = message.interactive.button_reply.id;
  }

  await procesarMensajeEntrante(telefono, entrada, 'whatsapp', nombreWa);
});

app.post('/webhook-telegram', async function (req, res) {
  res.sendStatus(200);
  const update = req.body;
  if (!update) return;

  if (update.callback_query) {
    const cb = update.callback_query;
    const chatId = 'tg:' + cb.message.chat.id;
    const nombreTg = [cb.from.first_name, cb.from.last_name].filter(Boolean).join(' ') || cb.from.username || 'Usuario';

    if (process.env.TELEGRAM_BOT_TOKEN) {
      axios.post('https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/answerCallbackQuery', {
        callback_query_id: cb.id
      }).catch(() => {});
    }

    await procesarMensajeEntrante(chatId, { botonId: cb.data }, 'telegram', nombreTg);
    return;
  }

  if (update.message) {
    const msg = update.message;
    const chatId = 'tg:' + msg.chat.id;
    const nombreTg = [msg.from && msg.from.first_name, msg.from && msg.from.last_name].filter(Boolean).join(' ') || (msg.from && msg.from.username) || 'Usuario';
    const entrada = {};

    if (msg.location) {
      entrada.location = { lat: msg.location.latitude, lng: msg.location.longitude };
    } else if (msg.text) {
      entrada.texto = msg.text.startsWith('/start') ? 'Hola' : msg.text;
    }

    await procesarMensajeEntrante(chatId, entrada, 'telegram', nombreTg);
  }
});

// ==========================================
// 5. WEBSOCKETS (PWA CONDUCTORES, CHAT Y RASTREO)
// ==========================================

io.on('connection', function (socket) {
  socket.on('actualizar_gps_chofer', function (data) {
    choferesConectados[data.idChofer] = Object.assign({}, data, { socketId: socket.id });
    if (data.idViajeActivo) {
      io.to(data.idViajeActivo).emit('ubicacion_auto_en_vivo', { lat: data.lat, lng: data.lng });
    }
  });

  socket.on('aceptar_viaje', async function (data) {
    if (viajesActivos[data.idViaje]) {
      socket.emit('viaje_ya_tomado_error', { idViaje: data.idViaje });
      return;
    }
    await asignarYNotificarViaje(data);
  });

  socket.on('enviar_contraoferta', async function (data) {
    try {
      const { idViaje, pasajeroTelefono, idChofer, choferNombre, auto, placas } = data;
      const montoValido = Number(data.nuevoMonto !== undefined ? data.nuevoMonto : (data.monto !== undefined ? data.monto : data.oferta));
      if (viajesActivos[idViaje] || !montoValido || isNaN(montoValido)) return;

      let ofertaGuardada = ofertasPendientes[idViaje];
      let destinoMsg = pasajeroTelefono || (ofertaGuardada && ofertaGuardada.pasajeroTelefono);

      // Si el servidor se reinició o no está en RAM, recuperar el teléfono del pasajero desde MongoDB
      if (!destinoMsg && mongoose.connection.readyState === 1) {
        const viajeDb = await Viaje.findOne({ idViaje: idViaje }).lean();
        if (viajeDb) {
          destinoMsg = viajeDb.pasajeroTelefono;
          ofertaGuardada = viajeDb;
        }
      }

      if (!destinoMsg) {
        console.warn('⚠️ Contraoferta sin destinoMsg para viaje:', idViaje);
        return;
      }

      let sesionPasajero = sesionesUsuarios[destinoMsg];
      if (!sesionPasajero) {
        const variantes = [
          String(destinoMsg),
          String(destinoMsg).replace(/^521/, '52'),
          String(destinoMsg).replace(/^52/, '521')
        ];
        for (const k of variantes) {
          if (sesionesUsuarios[k]) {
            sesionPasajero = sesionesUsuarios[k];
            break;
          }
        }
      }

      if (!sesionPasajero) {
        sesionPasajero = {
          estado: 'BUSCANDO_CHOFER',
          idViaje: idViaje,
          origen: ofertaGuardada ? ofertaGuardada.origen : null,
          destino: ofertaGuardada ? ofertaGuardada.destino : null,
          distanciaKm: ofertaGuardada ? ofertaGuardada.distanciaKm : '0',
          pin: ofertaGuardada ? ofertaGuardada.pin : Math.floor(1000 + Math.random() * 9000)
        };
        sesionesUsuarios[destinoMsg] = sesionPasajero;
      }

      sesionPasajero.estado = 'BUSCANDO_CHOFER';
      sesionPasajero.contraoferta = {
        idViaje,
        idChofer,
        choferNombre,
        auto,
        placas,
        nuevoMonto: montoValido
      };

      console.log('📨 Enviando contraoferta de $' + montoValido + ' a ' + destinoMsg);

      await enviarBotonesUnificado(
        destinoMsg,
        '💬 Contraoferta de conductor:\n\n🚕 Chofer: ' + choferNombre + '\n🚘 Auto: ' + auto + ' (' + placas + ')\n💵 Ofrece llevarte por: $' + montoValido + ' MXN (Efectivo)\n\n¿Aceptas esta tarifa?',
        [
          { id: 'ACEPTAR_CONTRAOFERTA', title: '✅ Aceptar $' + montoValido },
          { id: 'RECHAZAR_CONTRAOFERTA', title: '❌ Rechazar' }
        ]
      );
    } catch (err) {
      console.error('❌ Error enviando contraoferta:', err.response ? JSON.stringify(err.response.data) : err.message);
    }
  });

  socket.on('enviar_mensaje_chofer', async function (data) {
    try {
      const { idViaje, texto } = data;
      if (!idViaje || !texto) return;

      let viaje = viajesActivos[idViaje];
      if (!viaje && mongoose.connection.readyState === 1) {
        viaje = await Viaje.findOne({ idViaje: idViaje }).lean();
        if (viaje) viajesActivos[idViaje] = viaje;
      }
      if (!viaje || !viaje.pasajeroTelefono) {
        console.warn('⚠️ No se encontró destino para chat del viaje:', idViaje);
        return;
      }

      const horaActual = obtenerHoraCorta();

      if (mongoose.connection.readyState === 1) {
        await Viaje.findOneAndUpdate(
          { idViaje: idViaje },
          {
            $push: {
              mensajes: {
                remitente: 'chofer',
                texto: texto.trim(),
                hora: horaActual,
                fecha: new Date()
              }
            }
          }
        );
      }

      console.log('💬 Enviando mensaje del chofer a ' + viaje.pasajeroTelefono + ': ' + texto.trim());

      await enviarTextoUnificado(
        viaje.pasajeroTelefono,
        '🚕 Mensaje de tu conductor (' + (viaje.choferNombre || 'GusDrive') + '):\n"' + texto.trim() + '"'
      );
    } catch (err) {
      console.error('❌ Error enviando mensaje del chofer:', err.response ? JSON.stringify(err.response.data) : err.message);
    }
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

      await enviarTextoUnificado(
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
// 6. FUNCIONES DE ENVIO UNIFICADAS (META + TELEGRAM)
// ==========================================

function obtenerUrlMeta() {
  const host = 'graph.' + 'facebook.com';
  return 'https://' + host + '/v21.0/' + process.env.PHONE_NUMBER_ID + '/messages';
}

function agregarIconoGusDrive(texto) {
  if (!texto) return texto;
  return String(texto).replace(/GusDrive(?!\s*🚕)/g, 'GusDrive 🚕');
}

async function enviarTextoUnificado(to, text) {
  const textoFinal = agregarIconoGusDrive(text);

  if (String(to).startsWith('tg:')) {
    const chatId = String(to).replace(/^tg:/, '');
    if (!process.env.TELEGRAM_BOT_TOKEN) {
      console.log('\n🤖 [TG A ' + chatId + ']:\n' + textoFinal + '\n');
      return;
    }
    await axios.post(
      'https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/sendMessage',
      { chat_id: chatId, text: textoFinal }
    );
    return;
  }

  if (process.env.MODO_SIMULADOR === 'true') {
    console.log('\n🤖 [BOT A ' + to + ']:\n' + textoFinal + '\n');
    return;
  }

  const url = obtenerUrlMeta();
  const numeroDestino = String(to).replace(/^521/, '52');
  await axios.post(
    url,
    {
      messaging_product: 'whatsapp',
      to: numeroDestino,
      type: 'text',
      text: { body: textoFinal }
    },
    { headers: { Authorization: 'Bearer ' + process.env.WHATSAPP_TOKEN } }
  );
}

async function enviarBotonesUnificado(to, bodyText, buttons) {
  const textoFinal = agregarIconoGusDrive(bodyText);

  if (String(to).startsWith('tg:')) {
    const chatId = String(to).replace(/^tg:/, '');
    const inlineKeyboard = buttons.map(btn => ([{
      text: btn.title,
      callback_data: btn.id
    }]));

    if (!process.env.TELEGRAM_BOT_TOKEN) {
      const listaBotones = buttons.map(b => '[' + b.id + ': ' + b.title + ']').join('  ');
      console.log('\n🤖 [TG A ' + chatId + ']:\n' + textoFinal + '\n👉 BOTONES: ' + listaBotones + '\n');
      return;
    }

    await axios.post(
      'https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/sendMessage',
      {
        chat_id: chatId,
        text: textoFinal,
        reply_markup: { inline_keyboard: inlineKeyboard }
      }
    );
    return;
  }

  if (process.env.MODO_SIMULADOR === 'true') {
    const listaBotones = buttons.map(b => '[' + b.id + ': ' + b.title + ']').join('  ');
    console.log('\n🤖 [BOT A ' + to + ']:\n' + textoFinal + '\n👉 BOTONES: ' + listaBotones + '\n');
    return;
  }

  const url = obtenerUrlMeta();
  const numeroDestino = String(to).replace(/^521/, '52');
  const formattedButtons = buttons.map(btn => ({
    type: 'reply',
    reply: { id: btn.id, title: String(btn.title || '').slice(0, 20) }
  }));

  await axios.post(
    url,
    {
      messaging_product: 'whatsapp',
      to: numeroDestino,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: textoFinal },
        action: { buttons: formattedButtons }
      }
    },
    { headers: { Authorization: 'Bearer ' + process.env.WHATSAPP_TOKEN } }
  );
}

// ==========================================
// 7. RUTAS PARA EL MAPA DE RASTREO EN VIVO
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

  if (process.env.TELEGRAM_BOT_TOKEN && process.env.DOMINIO_PUBLICO) {
    const webhookTgUrl = process.env.DOMINIO_PUBLICO.replace(/\/$/, '') + '/webhook-telegram';
    axios.post('https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/setWebhook', {
      url: webhookTgUrl
    })
      .then(() => console.log('✅ Webhook de Telegram registrado en:', webhookTgUrl))
      .catch((err) => console.error('❌ Error registrando webhook de Telegram:', err.message));
  }
});
