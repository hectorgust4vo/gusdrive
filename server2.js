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
  telefonoOId: String,
  nombre: { type: String, default: 'Usuario' },
  canal: { type: String, default: 'whatsapp' },
  totalSolicitudes: { type: Number, default: 0 },
  primerContacto: { type: Date, default: Date.now },
  ultimoContacto: { type: Date, default: Date.now }
});

const MensajeViajeSchema = new mongoose.Schema({
  remitente: String,
  texto: String,
  hora: String,
  fecha: { type: Date, default: Date.now }
}, { _id: false });

const ViajeSchema = new mongoose.Schema({
  idViaje: { type: String, unique: true, required: true },
  pasajeroTelefono: String,
  pasajeroNombre: String,
  canal: { type: String, default: 'whatsapp' },
  modalidad: { type: String, default: 'OFERTA' },
  origen: { lat: Number, lng: Number },
  destino: { lat: Number, lng: Number },
  distanciaKm: String,
  oferta: Number,
  pin: Number,
  idChofer: String,
  choferNombre: String,
  fotoChofer: String,
  auto: String,
  placas: String,
  estado: { type: String, default: 'SOLICITADO' },
  mensajes: [MensajeViajeSchema],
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
const contraofertasPendientes = {};

function buscarArchivoHtml(nombreArchivo) {
  const rutaEnPublic = path.join(__dirname, 'public', nombreArchivo);
  if (fs.existsSync(rutaEnPublic)) return rutaEnPublic;
  const rutaEnRaiz = path.join(__dirname, nombreArchivo);
  if (fs.existsSync(rutaEnRaiz)) return rutaEnRaiz;
  return null;
}

async function registrarActividadPasajero({ claveSesion, idUsuario, canal, nombre, incrementoSolicitud }) {
  if (mongoose.connection.readyState !== 1) return;
  try {
    const update = {
      $set: {
        telefonoOId: String(idUsuario),
        canal: canal,
        ultimoContacto: new Date()
      },
      $setOnInsert: {
        primerContacto: new Date()
      }
    };
    if (nombre) {
      update.$set.nombre = nombre;
    }
    if (incrementoSolicitud) {
      update.$inc = { totalSolicitudes: 1 };
    }
    await Pasajero.findOneAndUpdate(
      { idPasajero: claveSesion },
      update,
      { upsert: true, new: true }
    );
  } catch (err) {
    console.warn('Error registrando pasajero:', err.message);
  }
}

// ==========================================
// 1. PAGINA DE INICIO Y CALCULO DE TARIFA
// ==========================================

app.get('/', function (req, res) {
  const telefonoBot = process.env.NUMERO_WHATSAPP_PUBLICO || '528712437033';
  const linkWhatsapp = 'https://' + 'wa.me/' + telefonoBot + '?text=Hola';
  const botTelegramUser = (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '').trim();
  const linkTelegram = botTelegramUser
    ? 'https://' + 't.me/' + botTelegramUser + '?start=hola'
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
    '    .btn-wa { background: #0284c7; color: #ffffff; border: 1px solid #38bdf8; }',
    '    .btn-tg { background: #0369a1; color: #ffffff; border: 1px solid #38bdf8; margin-bottom: 0; }',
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
    '    <a href="' + linkWhatsapp + '" target="_blank" class="btn btn-wa">💬 Pedir viaje por WhatsApp</a>',
    '    <a href="' + linkTelegram + '" target="_blank" class="btn btn-tg">💬 Pedir viaje por Telegram</a>',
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
          return res.status(403).json({ error: 'Tu perfil ya fue aprobado y no puede modificarse.' });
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
          pausado: false,
          fechaRegistro: new Date()
        });
      }
      const choferSeguro = chofer.toObject();
      delete choferSeguro.nip;
      return res.json({ ok: true, chofer: choferSeguro });
    }
    res.json({ ok: true, chofer: Object.assign({}, datos, { aprobado: true, pausado: false, fechaRegistro: new Date() }) });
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
      const claveSesion = viaje.claveSesion || viaje.pasajeroTelefono;
      if (sesionesUsuarios[claveSesion]) {
        sesionesUsuarios[claveSesion] = { estado: 'INICIO' };
      }

      const textoCobro = viaje.modalidad === 'TAXIMETRO'
        ? 'Total a pagar en efectivo: Lo que marque el taxímetro oficial.'
        : 'Total pagado en efectivo: $' + viaje.oferta + ' MXN.';

      await notificarPasajero(
        viaje.pasajeroTelefono,
        '🏁 Has llegado a tu destino.\n' + textoCobro + '\n\n¡Gracias por viajar con GusDrive! Escribe "Hola" cuando necesites otro viaje.'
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
  const pinEsperado = process.env.DEVELOPER_DELETE_PIN || '8901';
  if (pin !== pinEsperado) {
    res.status(403).json({ error: 'PIN de seguridad incorrecto. Solo el desarrollador puede eliminar registros.' });
    return false;
  }
  return true;
}

app.get('/api/admin/resumen', async function (req, res) {
  if (!verificarClaveAdmin(req, res)) return;
  try {
    if (mongoose.connection.readyState === 1) {
      const choferes = await Chofer.find().select('-nip').sort({ fechaRegistro: -1 }).lean();
      const viajes = await Viaje.find().sort({ fechaSolicitud: -1 }).limit(100).lean();
      const pasajeros = await Pasajero.find().sort({ ultimoContacto: -1 }).limit(300).lean();
      return res.json({ choferes, viajes, pasajeros });
    }
    res.json({ choferes: [], viajes: [], pasajeros: [] });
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
      if (chofer) io.emit('chofer_estado_actualizado', { idChofer: chofer.idChofer, aprobado: true, pausado: false });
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
    const pausado = Boolean(req.body.pausado);
    if (mongoose.connection.readyState === 1) {
      const chofer = await Chofer.findOneAndUpdate(
        { $or: [{ idChofer: id }, { _id: mongoose.isValidObjectId(id) ? id : null }] },
        { pausado: pausado },
        { new: true }
      ).select('-nip');
      if (chofer) {
        io.emit('chofer_estado_actualizado', {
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
// 3. FLUJO COMPARTIDO DE BOT (WHATSAPP Y TELEGRAM)
// ==========================================

async function publicarSolicitudViaje({ canal, idUsuario, claveSesion, etiquetaContacto, nombrePasajero, sesion, modalidad, montoFinal, enviarTexto }) {
  const pinSeguridad = Math.floor(1000 + Math.random() * 9000);
  const idViajeNuevo = 'VJ-' + Date.now();

  sesion.pin = pinSeguridad;
  sesion.oferta = montoFinal;
  sesion.modalidad = modalidad;
  sesion.idViaje = idViajeNuevo;
  sesion.estado = 'BUSCANDO_CHOFER';

  await registrarActividadPasajero({
    claveSesion: claveSesion,
    idUsuario: idUsuario,
    canal: canal,
    nombre: nombrePasajero,
    incrementoSolicitud: true
  });

  const solicitudViaje = {
    idViaje: idViajeNuevo,
    pasajeroTelefono: claveSesion,
    contactoVisible: etiquetaContacto,
    pasajeroNombre: nombrePasajero || 'Usuario',
    canal: canal,
    modalidad: modalidad,
    origen: sesion.origen,
    destino: sesion.destino,
    distanciaKm: sesion.distanciaKm,
    oferta: montoFinal
  };

  if (mongoose.connection.readyState === 1) {
    await Viaje.create({
      idViaje: idViajeNuevo,
      pasajeroTelefono: claveSesion,
      pasajeroNombre: nombrePasajero || 'Usuario',
      canal: canal,
      modalidad: modalidad,
      origen: sesion.origen,
      destino: sesion.destino,
      distanciaKm: sesion.distanciaKm,
      oferta: montoFinal,
      pin: pinSeguridad,
      estado: 'SOLICITADO',
      mensajes: []
    });
  }

  const textoPublicacion = modalidad === 'TAXIMETRO'
    ? '🚕 Publicando tu solicitud de viaje con TAXÍMETRO a los conductores cercanos...\n\nTe avisaremos en cuanto un conductor acepte.'
    : '🚕 Publicando tu oferta de $' + montoFinal + ' MXN a los conductores cercanos...\n\nTe avisaremos en cuanto un conductor acepte o te envíe una contraoferta.';

  await enviarTexto(textoPublicacion);

  io.emit('nueva_oferta_viaje', solicitudViaje);
}

async function asignarViajeAChofer({ idViaje, pasajeroTelefono, idChofer, choferNombre, auto, placas, montoFinal, modalidad }) {
  const sesionPasajero = sesionesUsuarios[pasajeroTelefono];

  let viajeDB = null;
  if (!sesionPasajero && mongoose.connection.readyState === 1) {
    viajeDB = await Viaje.findOne({ idViaje: idViaje }).lean();
  }

  let fotoChofer = '';
  if (idChofer && mongoose.connection.readyState === 1) {
    const choferDoc = await Chofer.findOne({ idChofer: idChofer }).select('fotoChofer').lean();
    if (choferDoc && choferDoc.fotoChofer) {
      fotoChofer = choferDoc.fotoChofer;
    }
  }

  const pinAsignado = sesionPasajero
    ? sesionPasajero.pin
    : (viajeDB && viajeDB.pin ? viajeDB.pin : Math.floor(1000 + Math.random() * 9000));

  const nombrePasajero = (sesionPasajero && sesionPasajero.nombrePerfil)
    || (viajeDB && viajeDB.pasajeroNombre)
    || '';

  const esTelegram = String(pasajeroTelefono || '').startsWith('TG-');
  const contactoVisible = esTelegram
    ? (nombrePasajero ? nombrePasajero + ' (Telegram)' : 'Usuario Telegram')
    : (nombrePasajero ? nombrePasajero + ' (' + pasajeroTelefono + ')' : String(pasajeroTelefono));

  viajesActivos[idViaje] = {
    pasajeroTelefono: pasajeroTelefono,
    pasajeroNombre: nombrePasajero,
    contactoVisible: contactoVisible,
    claveSesion: pasajeroTelefono,
    modalidad: modalidad || (sesionPasajero ? sesionPasajero.modalidad : (viajeDB ? viajeDB.modalidad : 'OFERTA')),
    origen: sesionPasajero ? sesionPasajero.origen : (viajeDB ? viajeDB.origen : { lat: 24.0226, lng: -104.6828 }),
    destino: sesionPasajero ? sesionPasajero.destino : (viajeDB ? viajeDB.destino : null),
    pin: pinAsignado,
    oferta: montoFinal !== undefined ? montoFinal : (sesionPasajero ? sesionPasajero.oferta : (viajeDB ? viajeDB.oferta : 55)),
    idChofer: idChofer || '',
    choferNombre: choferNombre,
    fotoChofer: fotoChofer,
    auto: auto,
    placas: placas,
    estado: 'EN_CAMINO'
  };

  if (sesionPasajero) {
    sesionPasajero.estado = 'EN_VIAJE';
    sesionPasajero.idViaje = idViaje;
    if (montoFinal !== undefined) sesionPasajero.oferta = montoFinal;
  }

  if (mongoose.connection.readyState === 1) {
    const updateData = {
      idChofer: idChofer || '',
      choferNombre: choferNombre,
      fotoChofer: fotoChofer,
      auto: auto,
      placas: placas,
      estado: 'EN_CAMINO'
    };
    if (montoFinal !== undefined) updateData.oferta = montoFinal;
    await Viaje.findOneAndUpdate({ idViaje: idViaje }, updateData);
  }

  io.emit('viaje_tomado', { idViaje: idViaje, idChoferGanador: idChofer });

  const baseUrl = process.env.DOMINIO_PUBLICO || 'https://gusdriveapp.com';
  const linkRastreo = baseUrl + '/rastreo/' + idViaje;

  const lineaTarifa = viajesActivos[idViaje].modalidad === 'TAXIMETRO'
    ? 'Tarifa: Taxímetro oficial'
    : 'Tarifa acordada: $' + viajesActivos[idViaje].oferta + ' MXN (Efectivo)';

  await notificarPasajero(
    pasajeroTelefono,
    '🚕 ¡Conductor asignado!\n\n' +
    'Chofer: ' + choferNombre + '\n' +
    'Auto: ' + auto + '\n' +
    'Placas: ' + placas + '\n' +
    lineaTarifa + '\n\n' +
    '🔐 Tu PIN de seguridad para abordar es: ' + pinAsignado + '\n\n' +
    '📍 Sigue su llegada en vivo aquí:\n' + linkRastreo + '\n\n' +
    '💬 Puedes escribir mensajes aquí mismo para comunicarte con tu conductor (o escribe "cancelar" para cancelar).'
  );

  return viajesActivos[idViaje];
}

async function guardarMensajeEnBD(idViaje, mensajeObj) {
  if (mongoose.connection.readyState !== 1) return;
  try {
    await Viaje.findOneAndUpdate(
      { idViaje: idViaje },
      { $push: { mensajes: mensajeObj } }
    );
  } catch (err) {
    console.warn('Error guardando mensaje de chat en BD:', err.message);
  }
}

async function procesarFlujoPasajero({ canal, idUsuario, nombrePerfil, texto, ubicacion, botonId }) {
  const claveSesion = canal === 'telegram' ? ('TG-' + idUsuario) : String(idUsuario);
  const etiquetaContacto = canal === 'telegram'
    ? (nombrePerfil ? nombrePerfil + ' (Telegram)' : 'Usuario Telegram')
    : (nombrePerfil ? nombrePerfil + ' (' + idUsuario + ')' : String(idUsuario));

  await registrarActividadPasajero({
    claveSesion: claveSesion,
    idUsuario: idUsuario,
    canal: canal,
    nombre: nombrePerfil,
    incrementoSolicitud: false
  });

  const enviarTexto = async (msg) => {
    if (canal === 'telegram') {
      await enviarTextoTelegram(idUsuario, msg);
    } else {
      await enviarTextoWhatsApp(idUsuario, msg);
    }
  };

  const enviarBotones = async (msg, botones) => {
    if (canal === 'telegram') {
      await enviarBotonesTelegram(idUsuario, msg, botones);
    } else {
      await enviarBotonesWhatsApp(idUsuario, msg, botones);
    }
  };

  if (!sesionesUsuarios[claveSesion]) {
    sesionesUsuarios[claveSesion] = { estado: 'INICIO' };
  }

  const sesion = sesionesUsuarios[claveSesion];
  if (nombrePerfil) {
    sesion.nombrePerfil = nombrePerfil;
  }
  const textoOriginal = (texto || '').trim();
  const textoLimpio = textoOriginal.toLowerCase();

  if (textoLimpio === 'cancelar' || textoLimpio === '/cancelar') {
    if (sesion.idViaje) {
      io.to(sesion.idViaje).emit('viaje_cancelado_pasajero', { idViaje: sesion.idViaje });
      io.emit('viaje_tomado', { idViaje: sesion.idViaje });
      if (mongoose.connection.readyState === 1) {
        await Viaje.findOneAndUpdate({ idViaje: sesion.idViaje }, { estado: 'CANCELADO' });
      }
      delete viajesActivos[sesion.idViaje];
    }
    sesionesUsuarios[claveSesion] = { estado: 'INICIO' };
    await enviarTexto('Proceso cancelado. Escribe "Hola" cuando necesites un viaje.');
    return;
  }

  if (sesion.estado === 'EN_VIAJE' && sesion.idViaje && !botonId) {
    const viajeEnCurso = viajesActivos[sesion.idViaje];
    if (viajeEnCurso) {
      const textoChat = ubicacion
        ? '📍 El pasajero compartió una ubicación: https://maps.google.com/?q=' + ubicacion.lat + ',' + ubicacion.lng
        : textoOriginal;

      if (textoChat) {
        const hora = new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
        const msgObj = {
          idViaje: sesion.idViaje,
          remitente: 'pasajero',
          texto: textoChat,
          hora: hora
        };
        io.to(sesion.idViaje).emit('mensaje_chat_viaje', msgObj);
        await guardarMensajeEnBD(sesion.idViaje, msgObj);
      }
      return;
    }
  }

  if (botonId && botonId.startsWith('ACEPTAR_CO_')) {
    const idContra = botonId.replace('ACEPTAR_CO_', '');
    const co = contraofertasPendientes[idContra];
    if (!co) {
      await enviarTexto('Esta contraoferta ya expiró o el viaje ya fue asignado.');
      return;
    }
    if (viajesActivos[co.idViaje]) {
      await enviarTexto('Este viaje ya tiene un conductor asignado.');
      delete contraofertasPendientes[idContra];
      return;
    }

    delete contraofertasPendientes[idContra];
    const viajeAsignado = await asignarViajeAChofer({
      idViaje: co.idViaje,
      pasajeroTelefono: co.pasajeroTelefono,
      idChofer: co.idChofer,
      choferNombre: co.choferNombre,
      auto: co.auto,
      placas: co.placas,
      montoFinal: co.montoPropuesto,
      modalidad: 'OFERTA'
    });

    io.to(co.socketIdChofer).emit('contraoferta_aceptada', {
      idViaje: co.idViaje,
      pasajeroTelefono: co.pasajeroTelefono,
      contactoVisible: viajeAsignado.contactoVisible || etiquetaContacto,
      origen: viajeAsignado.origen,
      destino: viajeAsignado.destino,
      oferta: co.montoPropuesto,
      modalidad: 'OFERTA'
    });
    return;
  }

  if (botonId && botonId.startsWith('RECHAZAR_CO_')) {
    const idContra = botonId.replace('RECHAZAR_CO_', '');
    const co = contraofertasPendientes[idContra];
    if (co) {
      io.to(co.socketIdChofer).emit('contraoferta_rechazada', {
        idViaje: co.idViaje,
        montoPropuesto: co.montoPropuesto
      });
      delete contraofertasPendientes[idContra];
    }
    await enviarTexto('Contraoferta rechazada. Tu solicitud sigue activa buscando otros conductores.');
    return;
  }

  if (sesion.estado === 'INICIO' || textoLimpio === '/start') {
    sesion.estado = 'ESPERANDO_ORIGEN';
    const instruccionClip = canal === 'telegram'
      ? 'Por favor mándame tu ubicación actual usando el clip (📎) -> Ubicación -> Enviar mi ubicación actual.'
      : 'Por favor mandame tu ubicacion actual usando el clip de WhatsApp -> Ubicacion -> Enviar mi ubicacion actual.';
    await enviarTexto('Hola, bienvenido a GusDrive.\n\n' + instruccionClip);
    return;
  }

  if (sesion.estado === 'ESPERANDO_ORIGEN') {
    if (ubicacion) {
      sesion.origen = { lat: ubicacion.lat, lng: ubicacion.lng };
      sesion.estado = 'ESPERANDO_DESTINO';
      await enviarTexto('Ubicación recibida.\n\nAhora mándame en el mapa a dónde vas usando el clip (📎) -> Ubicación.');
    } else {
      await enviarTexto('Por favor usa el clip (📎) y selecciona Ubicación para saber dónde recogerte.');
    }
    return;
  }

  if (sesion.estado === 'ESPERANDO_DESTINO') {
    if (ubicacion) {
      sesion.destino = { lat: ubicacion.lat, lng: ubicacion.lng };
      sesion.estado = 'CONFIRMANDO_OFERTA';

      const calculo = calcularTarifaSugerida(sesion.origen, sesion.destino);
      sesion.distanciaKm = calculo.km;
      sesion.tarifaBase = calculo.tarifaBase;
      sesion.tarifaRapida = calculo.tarifaRapida;

      await enviarBotones(
        'Distancia estimada: ' + calculo.km + ' km.\nLa tarifa sugerida para tu ruta es de $' + calculo.tarifaBase + ' MXN (Efectivo).\n\n¿Cómo deseas viajar?',
        [
          { id: 'OFERTA_BASE', title: 'Ofertar $' + calculo.tarifaBase },
          { id: 'OTRA_O_TAXIMETRO', title: 'Otra oferta / Taxímetro' },
          { id: 'CANCELAR', title: 'Cancelar' }
        ]
      );
    } else {
      await enviarTexto('Por ahora mándame el pin de tu destino en el mapa.');
    }
    return;
  }

  if (sesion.estado === 'CONFIRMANDO_OFERTA' && botonId) {
    if (botonId === 'CANCELAR') {
      sesionesUsuarios[claveSesion] = { estado: 'INICIO' };
      await enviarTexto('Viaje cancelado.');
      return;
    }

    if (botonId === 'OFERTA_BASE') {
      await publicarSolicitudViaje({
        canal,
        idUsuario,
        claveSesion,
        etiquetaContacto,
        nombrePasajero: nombrePerfil,
        sesion,
        modalidad: 'OFERTA',
        montoFinal: sesion.tarifaBase,
        enviarTexto
      });
      return;
    }

    if (botonId === 'OTRA_O_TAXIMETRO') {
      sesion.estado = 'ESPERANDO_MONTO_O_TAXIMETRO';
      await enviarBotones(
        'Escribe el monto en pesos que deseas ofrecer (mínimo $25 MXN) o selecciona viajar con Taxímetro:',
        [
          { id: 'USAR_TAXIMETRO', title: '📟 Usar Taxímetro' },
          { id: 'CANCELAR', title: 'Cancelar' }
        ]
      );
      return;
    }
  }

  if (sesion.estado === 'ESPERANDO_MONTO_O_TAXIMETRO') {
    if (botonId === 'CANCELAR') {
      sesionesUsuarios[claveSesion] = { estado: 'INICIO' };
      await enviarTexto('Viaje cancelado.');
      return;
    }

    if (botonId === 'USAR_TAXIMETRO' || textoLimpio === 'taximetro' || textoLimpio === 'taxímetro') {
      await publicarSolicitudViaje({
        canal,
        idUsuario,
        claveSesion,
        etiquetaContacto,
        nombrePasajero: nombrePerfil,
        sesion,
        modalidad: 'TAXIMETRO',
        montoFinal: 0,
        enviarTexto
      });
      return;
    }

    const numeroExtraido = parseFloat(textoLimpio.replace(/[^0-9.]/g, ''));
    if (isNaN(numeroExtraido) || numeroExtraido < 25) {
      await enviarTexto('⚠️ La oferta mínima es de $25 MXN. Escribe una cantidad válida (ej. 35) o toca "Usar Taxímetro".');
      return;
    }

    const montoRedondeado = Math.round(numeroExtraido);
    await publicarSolicitudViaje({
      canal,
      idUsuario,
      claveSesion,
      etiquetaContacto,
      nombrePasajero: nombrePerfil,
      sesion,
      modalidad: 'OFERTA',
      montoFinal: montoRedondeado,
      enviarTexto
    });
    return;
  }

  if (sesion.estado === 'BUSCANDO_CHOFER') {
    await enviarTexto('Seguimos buscando un conductor cercano para tu solicitud. Si deseas cancelarla escribe "cancelar".');
  }
}

// ==========================================
// 4. WEBHOOK DE WHATSAPP (META)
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

  const message = value && value.messages && value.messages[0];
  if (!message) return;

  const telefono = message.from;
  const tipoMensaje = message.type;
  const contactoMeta = value.contacts && value.contacts[0];
  const nombrePerfil = contactoMeta && contactoMeta.profile ? contactoMeta.profile.name : '';

  try {
    await procesarFlujoPasajero({
      canal: 'whatsapp',
      idUsuario: telefono,
      nombrePerfil: nombrePerfil,
      texto: tipoMensaje === 'text' ? message.text.body : '',
      ubicacion: tipoMensaje === 'location'
        ? { lat: message.location.latitude, lng: message.location.longitude }
        : null,
      botonId: tipoMensaje === 'interactive'
        ? message.interactive.button_reply.id
        : null
    });
  } catch (error) {
    console.error('Error procesando WhatsApp:', error.response ? error.response.data : error.message);
  }
});

// ==========================================
// 5. WEBHOOK DE TELEGRAM BOT
// ==========================================

app.post('/webhook-telegram', async function (req, res) {
  res.sendStatus(200);

  const update = req.body;
  if (!update) return;

  try {
    if (update.callback_query) {
      const cq = update.callback_query;
      const chatId = cq.message && cq.message.chat && cq.message.chat.id;
      const fromUser = cq.from || {};
      const nombreTg = [fromUser.first_name, fromUser.last_name].filter(Boolean).join(' ') || fromUser.username || '';
      const botonId = cq.data;

      if (process.env.TELEGRAM_BOT_TOKEN) {
        const tgApi = 'https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/answerCallbackQuery';
        await axios.post(tgApi, { callback_query_id: cq.id }).catch(() => {});
      }

      if (chatId) {
        await procesarFlujoPasajero({
          canal: 'telegram',
          idUsuario: chatId,
          nombrePerfil: nombreTg,
          texto: '',
          ubicacion: null,
          botonId: botonId
        });
      }
      return;
    }

    const msg = update.message;
    if (!msg || !msg.chat) return;

    const chatId = msg.chat.id;
    const fromUser = msg.from || msg.chat || {};
    const nombreTg = [fromUser.first_name, fromUser.last_name].filter(Boolean).join(' ') || fromUser.username || '';
    const texto = msg.text || '';
    const ubicacion = msg.location
      ? { lat: msg.location.latitude, lng: msg.location.longitude }
      : null;

    await procesarFlujoPasajero({
      canal: 'telegram',
      idUsuario: chatId,
      nombrePerfil: nombreTg,
      texto: texto,
      ubicacion: ubicacion,
      botonId: null
    });
  } catch (error) {
    console.error('Error procesando Telegram:', error.response ? error.response.data : error.message);
  }
});

// ==========================================
// 6. WEBSOCKETS (APP CONDUCTORES, CHAT Y RASTREO)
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
      socket.emit('viaje_tomado', { idViaje: data.idViaje });
      return;
    }

    socket.join(data.idViaje);

    await asignarViajeAChofer({
      idViaje: data.idViaje,
      pasajeroTelefono: data.pasajeroTelefono,
      idChofer: data.idChofer,
      choferNombre: data.choferNombre,
      auto: data.auto,
      placas: data.placas
    });
  });

  socket.on('enviar_contraoferta', async function (data) {
    if (viajesActivos[data.idViaje]) {
      socket.emit('viaje_tomado', { idViaje: data.idViaje });
      return;
    }

    const monto = Math.round(Number(data.montoPropuesto));
    if (isNaN(monto) || monto < 25) return;

    const idContra = 'CO-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    contraofertasPendientes[idContra] = {
      idContra: idContra,
      idViaje: data.idViaje,
      pasajeroTelefono: data.pasajeroTelefono,
      idChofer: data.idChofer,
      choferNombre: data.choferNombre,
      auto: data.auto,
      placas: data.placas,
      montoPropuesto: monto,
      socketIdChofer: socket.id
    };

    const mensaje = '💬 Contraoferta recibida:\n\n' +
      '🚕 Chofer: ' + data.choferNombre + '\n' +
      '🚘 Auto: ' + data.auto + ' (' + data.placas + ')\n' +
      '💵 Propone llevarte por: $' + monto + ' MXN (Efectivo)\n\n' +
      '¿Deseas aceptar esta tarifa?';

    const botones = [
      { id: 'ACEPTAR_CO_' + idContra, title: '✅ Aceptar $' + monto },
      { id: 'RECHAZAR_CO_' + idContra, title: '❌ Rechazar' }
    ];

    const idStr = String(data.pasajeroTelefono || '');
    if (idStr.startsWith('TG-')) {
      const chatId = idStr.replace(/^TG-/, '');
      await enviarBotonesTelegram(chatId, mensaje, botones);
    } else {
      await enviarBotonesWhatsApp(idStr, mensaje, botones);
    }
  });

  socket.on('enviar_mensaje_chofer', async function (data) {
    const viaje = viajesActivos[data.idViaje];
    if (!viaje) return;

    const textoLimpio = String(data.texto || '').trim();
    if (!textoLimpio) return;

    const hora = new Date().toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });
    const msgObj = {
      idViaje: data.idViaje,
      remitente: 'chofer',
      texto: textoLimpio,
      hora: hora
    };

    io.to(data.idViaje).emit('mensaje_chat_viaje', msgObj);
    await guardarMensajeEnBD(data.idViaje, msgObj);

    await notificarPasajero(
      viaje.pasajeroTelefono,
      '🚕 Mensaje de tu conductor (' + viaje.choferNombre + '):\n"' + textoLimpio + '"'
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

      await notificarPasajero(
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
// 7. FUNCIONES DE ENVIO (WHATSAPP + TELEGRAM)
// ==========================================

async function notificarPasajero(destinoId, texto) {
  const idStr = String(destinoId || '');
  if (idStr.startsWith('TG-')) {
    const chatId = idStr.replace(/^TG-/, '');
    await enviarTextoTelegram(chatId, texto);
  } else {
    await enviarTextoWhatsApp(idStr, texto);
  }
}

function obtenerUrlMeta() {
  const host = 'graph.' + 'facebook.com';
  return 'https://' + host + '/v21.0/' + process.env.PHONE_NUMBER_ID + '/messages';
}

async function enviarTextoWhatsApp(to, text) {
  if (process.env.MODO_SIMULADOR === 'true') {
    console.log('\n🤖 [WHATSAPP A ' + to + ']:\n' + text + '\n');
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
    console.log('\n🤖 [WHATSAPP A ' + to + ']:\n' + bodyText + '\n👉 BOTONES: ' + listaBotones + '\n');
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

async function enviarTextoTelegram(chatId, text) {
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    console.log('\n✈️ [TELEGRAM SIMULADO A ' + chatId + ']:\n' + text + '\n');
    return;
  }

  const url = 'https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/sendMessage';
  await axios.post(url, {
    chat_id: chatId,
    text: text
  });
}

async function enviarBotonesTelegram(chatId, bodyText, buttons) {
  if (!process.env.TELEGRAM_BOT_TOKEN) {
    const listaBotones = buttons.map(b => '[' + b.id + ': ' + b.title + ']').join('  ');
    console.log('\n✈️ [TELEGRAM SIMULADO A ' + chatId + ']:\n' + bodyText + '\n👉 BOTONES: ' + listaBotones + '\n');
    return;
  }

  const url = 'https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/sendMessage';
  const inlineKeyboard = buttons.map(btn => ([
    { text: btn.title, callback_data: btn.id }
  ]));

  await axios.post(url, {
    chat_id: chatId,
    text: bodyText,
    reply_markup: {
      inline_keyboard: inlineKeyboard
    }
  });
}

async function registrarWebhookTelegramAutomatico() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const dominio = (process.env.DOMINIO_PUBLICO || '').replace(/\/$/, '');
  if (!token || !dominio) return;

  try {
    const webhookUrl = dominio + '/webhook-telegram';
    const url = 'https://api.telegram.org/bot' + token + '/setWebhook';
    await axios.post(url, { url: webhookUrl });
    console.log('✅ Webhook de Telegram registrado automáticamente en:', webhookUrl);
  } catch (err) {
    console.error('❌ Error registrando webhook de Telegram:', err.message);
  }
}

// ==========================================
// 8. RUTAS PARA EL MAPA DE RASTREO EN VIVO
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
  registrarWebhookTelegramAutomatico();
});
