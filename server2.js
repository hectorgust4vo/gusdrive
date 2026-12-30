require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const axios = require('axios');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json({
    limit: '15mb',
    verify: (req, res, buf) => {
        req.rawBody = buf;
    }
}));
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] },
    maxHttpBufferSize: 1e7
});

const MONGODB_URI = process.env.MONGODB_URI;
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || 'gusdrive_secret_token';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_BOT_USERNAME = process.env.TELEGRAM_BOT_USERNAME || 'GusDriveTaxiBot';
const ADMIN_PASS = process.env.ADMIN_PASS || 'GusDrive2026!';
const DEV_DELETE_PIN = '8901';
const MODO_SIMULADOR = process.env.MODO_SIMULADOR === 'true';
const DOMINIO_PUBLICO = (process.env.DOMINIO_PUBLICO || 'https://gusdriveapp.com').replace(/\/$/, '');

mongoose.connect(MONGODB_URI)
    .then(() => console.log('✅ Conectado a MongoDB Atlas'))
    .catch(err => console.error('❌ Error MongoDB:', err));

const ChoferSchema = new mongoose.Schema({
    idChofer: { type: String, unique: true },
    nombre: String,
    telefono: String,
    nip: String,
    vehiculo: String,
    placas: String,
    economico: String,
    fotoChofer: String,
    qrDocumento: String,
    estado: { type: String, default: 'pendiente' }, // pendiente, aprobado, pausado
    fechaRegistro: { type: Date, default: Date.now },
    stripeCustomerId: String,
    stripeSubscriptionId: String,
    planActivo: String,
    fechaVencimientoSuscripcion: Date
});
const Chofer = mongoose.model('Chofer', ChoferSchema);

const PasajeroSchema = new mongoose.Schema({
    contactoId: { type: String, unique: true },
    nombre: String,
    canal: String, // whatsapp, telegram
    totalViajes: { type: Number, default: 1 },
    ultimoViaje: { type: Date, default: Date.now }
});
const Pasajero = mongoose.model('Pasajero', PasajeroSchema);

const ViajeSchema = new mongoose.Schema({
    idViaje: { type: String, unique: true },
    pasajeroContacto: String,
    pasajeroNombre: String,
    canal: String,
    origen: { lat: Number, lng: Number, direccion: String },
    destino: { lat: Number, lng: Number, direccion: String },
    tarifa: Number,
    esTaximetro: { type: Boolean, default: false },
    pin: String,
    estado: { type: String, default: 'buscando' }, // buscando, asignado, en_curso, finalizado, cancelado
    choferId: String,
    choferNombre: String,
    choferVehiculo: String,
    choferPlacas: String,
    choferFoto: String,
    mensajes: [{
        emisor: String, // pasajero, chofer
        texto: String,
        fecha: { type: Date, default: Date.now }
    }],
    fechaCreacion: { type: Date, default: Date.now }
});
const Viaje = mongoose.model('Viaje', ViajeSchema);

// --- INTEGRACIÓN STRIPE ---
try {
    const moduloStripe = require('./stripe-gusdrive');
    app.use(moduloStripe.router);
    app.post('/webhook-stripe', moduloStripe.crearWebhookStripe(Chofer));
    console.log('✅ Módulo de pagos Stripe enlazado correctamente');
} catch (errStripe) {
    console.warn('⚠️ Aviso: stripe-gusdrive.js aún no está presente o falta configurar:', errStripe.message);
}

// --- PORTADA PRINCIPAL (SOLO PASAJEROS) ---
app.get('/', (req, res) => {
    const telefonoBot = process.env.NUMERO_WHATSAPP_PUBLICO || '528712437033';
    const waLink = `https://wa.me/${telefonoBot}?text=${encodeURIComponent('Hola, quiero pedir un taxi')}`;
    const tgLink = `https://t.me/${TELEGRAM_BOT_USERNAME}?start=viaje`;

    res.send(`<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>GusDrive 🚕 - Pide tu Taxi en Durango y La Laguna</title>
    <style>
        body { margin: 0; font-family: 'Segoe UI', system-ui, sans-serif; background: #0f172a; color: #f8fafc; display: flex; flex-direction: column; min-height: 100vh; align-items: center; justify-content: center; text-align: center; padding: 20px; box-sizing: border-box; }
        .card { background: #1e293b; border: 1px solid #334155; border-radius: 20px; padding: 36px 24px; max-width: 420px; width: 100%; box-shadow: 0 20px 40px rgba(0,0,0,0.4); }
        .logo { width: 92px; height: 92px; border-radius: 22px; object-fit: cover; margin-bottom: 12px; border: 2px solid #38bdf8; }
        h1 { margin: 0 0 8px; font-size: 28px; color: #38bdf8; }
        p { color: #94a3b8; font-size: 15px; line-height: 1.5; margin: 0 0 28px; }
        .btn { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; padding: 15px; border-radius: 12px; font-size: 16px; font-weight: 700; text-decoration: none; margin-bottom: 14px; transition: transform 0.15s; box-sizing: border-box; }
        .btn:active { transform: scale(0.98); }
        .btn-wa { background: #22c55e; color: #052e16; }
        .btn-tg { background: #0284c7; color: #ffffff; }
        footer { margin-top: 28px; font-size: 12px; color: #64748b; display: flex; gap: 16px; justify-content: center; flex-wrap: wrap; }
        footer a { color: #38bdf8; text-decoration: none; }
        footer a:hover { text-decoration: underline; }
    </style>
</head>
<body>
    <div class="card">
        <img src="/logo.png" alt="GusDrive" class="logo" onerror="this.style.display='none'">
        <h1>GusDrive 🚕</h1>
        <p>Pide un taxi concesionado rápido y seguro en Durango y La Laguna directo desde tu chat favorito, sin descargar apps extra.</p>
        <a href="${waLink}" class="btn btn-wa" target="_blank">💬 Pedir Taxi por WhatsApp</a>
        <a href="${tgLink}" class="btn btn-tg" target="_blank">✈️ Pedir Taxi por Telegram</a>
    </div>
    <footer>
        <a href="/terminos.html">Términos y Condiciones</a>
        <span>•</span>
        <a href="/privacidad.html">Aviso de Privacidad</a>
    </footer>
</body>
</html>`);
});

// --- ESTADO EN MEMORIA ---
const sesionesUsuarios = {};
const ofertasMap = {};
const choferesConectados = {};

function formatearMarca(texto) {
    if (!texto) return texto;
    return texto.replace(/GusDrive(?!\s*🚕)/g, 'GusDrive 🚕');
}

function normalizarTelefonoWA(num) {
    let limpio = String(num || '').replace(/\D/g, '');
    if (limpio.startsWith('521') && limpio.length === 13) {
        limpio = '52' + limpio.slice(3);
    }
    return limpio;
}

async function enviarMensajeWhatsApp(para, texto, botones = null) {
    const destino = normalizarTelefonoWA(para);
    const cuerpoTexto = formatearMarca(texto);
    if (MODO_SIMULADOR) {
        console.log(`[SIMULADOR WA -> ${destino}]: ${cuerpoTexto}`, botones || '');
        return;
    }
    try {
        let payload = { messaging_product: 'whatsapp', to: destino };
        if (botones && botones.length > 0) {
            payload.type = 'interactive';
            payload.interactive = {
                type: 'button',
                body: { text: cuerpoTexto },
                action: {
                    buttons: botones.slice(0, 3).map(b => ({
                        type: 'reply',
                        reply: {
                            id: String(b.id),
                            title: String(b.title).substring(0, 20)
                        }
                    }))
                }
            };
        } else {
            payload.type = 'text';
            payload.text = { body: cuerpoTexto };
        }
        await axios.post(`https://graph.facebook.com/v20.0/${PHONE_NUMBER_ID}/messages`, payload, {
            headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' }
        });
    } catch (e) {
        console.error('❌ Error enviando WhatsApp:', e.response?.data || e.message);
    }
}

async function enviarMensajeTelegram(chatId, texto, botones = null) {
    if (!TELEGRAM_BOT_TOKEN) return;
    const cuerpoTexto = formatearMarca(texto);
    try {
        const payload = { chat_id: chatId, text: cuerpoTexto };
        if (botones && botones.length > 0) {
            payload.reply_markup = {
                inline_keyboard: botones.map(b => ([{ text: b.title, callback_data: b.id }]))
            };
        }
        await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, payload);
    } catch (e) {
        console.error('❌ Error enviando Telegram:', e.response?.data || e.message);
    }
}

async function notificarPasajero(canal, contacto, texto, botones = null) {
    if (canal === 'telegram') {
        await enviarMensajeTelegram(contacto, texto, botones);
    } else {
        await enviarMensajeWhatsApp(contacto, texto, botones);
    }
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

async function extraerCoordenadasDeTexto(texto) {
    if (!texto) return null;
    const regexCoords = /(-?\d{1,2}\.\d{4,})[,\s]+(-?\d{1,3}\.\d{4,})/;
    const matchDirecto = texto.match(regexCoords);
    if (matchDirecto) {
        return { lat: parseFloat(matchDirecto[1]), lng: parseFloat(matchDirecto[2]) };
    }
    const urlMatch = texto.match(/https?:\/\/[^\s]+/);
    if (urlMatch) {
        try {
            const resp = await axios.get(urlMatch[0], { maxRedirects: 5, timeout: 5000 });
            const finalUrl = resp.request?.res?.responseUrl || urlMatch[0];
            const matchUrl = finalUrl.match(regexCoords) || String(resp.data || '').match(regexCoords);
            if (matchUrl) {
                return { lat: parseFloat(matchUrl[1]), lng: parseFloat(matchUrl[2]) };
            }
        } catch (e) {}
    }
    return null;
}

async function registrarPasajeroBD(contactoId, nombre, canal) {
    try {
        await Pasajero.findOneAndUpdate(
            { contactoId: String(contactoId) },
            {
                $set: { nombre: nombre || 'Usuario', canal, ultimoViaje: new Date() },
                $inc: { totalViajes: 1 }
            },
            { upsert: true, new: true }
        );
    } catch (e) {}
}

async function procesarInteraccionBot({ canal, contacto, nombreUsuario, tipo, texto, ubicacion, botonId }) {
    const key = `${canal}:${contacto}`;
    let sesion = sesionesUsuarios[key];

    const viajeActivo = await Viaje.findOne({
        pasajeroContacto: String(contacto),
        canal,
        estado: { $in: ['asignado', 'en_curso'] }
    });

    if (viajeActivo && tipo === 'text' && texto) {
        const msgUpper = texto.trim().toUpperCase();
        if (msgUpper === 'CANCELAR' && viajeActivo.estado === 'asignado') {
            viajeActivo.estado = 'cancelado';
            await viajeActivo.save();
            io.to(viajeActivo.idViaje).emit('viaje_cancelado_pasajero', { idViaje: viajeActivo.idViaje });
            await notificarPasajero(canal, contacto, '❌ Has cancelado tu viaje en GusDrive. Escribe "Hola" cuando necesites otro taxi.');
            return;
        }
        viajeActivo.mensajes.push({ emisor: 'pasajero', texto });
        await viajeActivo.save();
        io.to(viajeActivo.idViaje).emit('nuevo_mensaje_chat', {
            idViaje: viajeActivo.idViaje,
            emisor: 'pasajero',
            texto
        });
        return;
    }

    if (botonId && botonId.startsWith('aceptar_contra_')) {
        const partes = botonId.split('_');
        const idViaje = partes[2];
        const idChofer = partes[3];
        const montoAcordado = Number(partes[4]);

        const viaje = await Viaje.findOne({ idViaje });
        const chofer = await Chofer.findOne({ idChofer });
        if (!viaje || viaje.estado !== 'buscando' || !chofer) {
            await notificarPasajero(canal, contacto, '⚠️ Esta oferta ya expiró o el viaje fue tomado.');
            return;
        }

        const pin = Math.floor(1000 + Math.random() * 9000).toString();
        viaje.estado = 'asignado';
        viaje.tarifa = montoAcordado;
        viaje.esTaximetro = false;
        viaje.pin = pin;
        viaje.choferId = chofer.idChofer;
        viaje.choferNombre = chofer.nombre;
        viaje.choferVehiculo = chofer.vehiculo;
        viaje.choferPlacas = chofer.placas;
        viaje.choferFoto = chofer.fotoChofer || '';
        await viaje.save();

        delete ofertasMap[idViaje];
        io.emit('viaje_tomado', { idViaje });

        const socketChofer = choferesConectados[chofer.idChofer];
        const etiquetaCliente = canal === 'telegram' ? `${viaje.pasajeroNombre} (Telegram)` : viaje.pasajeroContacto;
        if (socketChofer) {
            io.to(socketChofer).emit('contraoferta_aceptada_chofer', {
                idViaje,
                pasajero: etiquetaCliente,
                contactoVisible: etiquetaCliente,
                origen: viaje.origen,
                destino: viaje.destino,
                tarifa: montoAcordado,
                esTaximetro: false,
                pin
            });
        }

        const linkRastreo = `${DOMINIO_PUBLICO}/rastreo.html?id=${idViaje}`;
        await notificarPasajero(
            canal,
            contacto,
            `✅ ¡Contraoferta aceptada por $${montoAcordado} MXN!\n\n🚕 Conductor: ${chofer.nombre}\n🚘 Vehículo: ${chofer.vehiculo} (${chofer.placas})\n🔐 Tu PIN de abordaje: *${pin}*\n\n📍 Sigue tu taxi en vivo aquí:\n${linkRastreo}\n\n💬 Puedes escribir mensajes aquí mismo para hablar con tu chofer.`
        );
        return;
    }

    if (botonId && botonId.startsWith('rechazar_contra_')) {
        await notificarPasajero(canal, contacto, '❌ Rechazaste esa contraoferta. Tu solicitud sigue activa buscando otro conductor en GusDrive.');
        return;
    }

    if (!sesion || (texto && ['HOLA', 'INICIO', 'MENU', 'TAXI', '/START'].includes(texto.trim().toUpperCase()))) {
        await registrarPasajeroBD(contacto, nombreUsuario, canal);
        sesionesUsuarios[key] = { paso: 'esperando_origen', nombre: nombreUsuario || 'Pasajero' };
        await notificarPasajero(
            canal,
            contacto,
            `¡Hola ${nombreUsuario || ''}! Bienvenido a GusDrive 🚕. Conectamos pasajeros con taxis concesionados en Durango y La Laguna.\n\nAl continuar y compartir tu ubicación, aceptas nuestros Términos y Condiciones y Aviso de Privacidad disponibles en:\n${DOMINIO_PUBLICO}/privacidad.html\n\n📍 Por favor mándame tu *ubicación actual* (usa el clip 📎 -> Ubicación -> Enviar mi ubicación actual).`
        );
        return;
    }

    if (sesion.paso === 'esperando_origen') {
        let coords = ubicacion || await extraerCoordenadasDeTexto(texto);
        if (!coords) {
            await notificarPasajero(canal, contacto, '📍 No pude detectar tu ubicación. Por favor compártela usando el botón de *Ubicación* de tu chat.');
            return;
        }
        sesion.origen = { lat: coords.lat, lng: coords.lng, direccion: texto && !ubicacion ? texto : 'Ubicación GPS compartida' };
        sesion.paso = 'esperando_destino';
        await notificarPasajero(canal, contacto, '✅ Origen recibido. Ahora mándame la *ubicación de tu destino* en el mapa (puedes buscar el lugar o mover el pin).');
        return;
    }

    if (sesion.paso === 'esperando_destino') {
        let coords = ubicacion || await extraerCoordenadasDeTexto(texto);
        if (!coords) {
            await notificarPasajero(canal, contacto, '🏁 Por favor envíame la ubicación exacta de tu *destino* usando el mapa de tu chat.');
            return;
        }
        sesion.destino = { lat: coords.lat, lng: coords.lng, direccion: texto && !ubicacion ? texto : 'Destino marcado en mapa' };
        const km = calcularDistanciaKm(sesion.origen.lat, sesion.origen.lng, sesion.destino.lat, sesion.destino.lng);
        const tarifaSugerida = Math.max(35, Math.round(25 + km * 9));
        sesion.tarifaSugerida = tarifaSugerida;
        sesion.paso = 'eligiendo_tarifa';

        await notificarPasajero(
            canal,
            contacto,
            `📏 Distancia estimada: ${km.toFixed(1)} km\n💵 Tarifa sugerida: *$${tarifaSugerida} MXN*\n\n¿Cómo deseas viajar hoy?`,
            [
                { id: `ofertar_${tarifaSugerida}`, title: `Ofertar $${tarifaSugerida}` },
                { id: 'otra_tarifa', title: 'Otra cantidad / Taxímetro' },
                { id: 'cancelar_solicitud', title: 'Cancelar' }
            ]
        );
        return;
    }

    if (sesion.paso === 'eligiendo_tarifa' || sesion.paso === 'escribiendo_monto') {
        if (botonId === 'cancelar_solicitud') {
            delete sesionesUsuarios[key];
            await notificarPasajero(canal, contacto, '❌ Solicitud cancelada. Escribe "Hola" cuando gustes pedir un taxi en GusDrive.');
            return;
        }

        if (botonId === 'otra_tarifa') {
            sesion.paso = 'escribiendo_monto';
            await notificarPasajero(
                canal,
                contacto,
                '✍️ Escribe la cantidad en pesos que deseas ofertar (mínimo *$25 MXN*), o toca el botón para viajar con *Taxímetro oficial*:',
                [{ id: 'usar_taximetro', title: '📟 Usar Taxímetro' }]
            );
            return;
        }

        let montoFinal = null;
        let esTaximetro = false;

        if (botonId === 'usar_taximetro') {
            esTaximetro = true;
            montoFinal = 0;
        } else if (botonId && botonId.startsWith('ofertar_')) {
            montoFinal = Number(botonId.split('_')[1]);
        } else if (texto) {
            const num = parseInt(texto.replace(/\D/g, ''), 10);
            if (!num || num < 25) {
                await notificarPasajero(canal, contacto, '⚠️ El monto mínimo permitido es de *$25 MXN*. Escribe una cantidad válida o elige Taxímetro.');
                return;
            }
            montoFinal = num;
        }

        if (montoFinal !== null) {
            const idViaje = 'VJ-' + Date.now();
            const nuevoViaje = await Viaje.create({
                idViaje,
                pasajeroContacto: String(contacto),
                pasajeroNombre: sesion.nombre,
                canal,
                origen: sesion.origen,
                destino: sesion.destino,
                tarifa: montoFinal,
                esTaximetro,
                estado: 'buscando'
            });

            const etiquetaCliente = canal === 'telegram' ? `${sesion.nombre} (Telegram)` : String(contacto);
            const payloadOferta = {
                idViaje,
                pasajero: etiquetaCliente,
                contactoVisible: etiquetaCliente,
                origen: sesion.origen,
                destino: sesion.destino,
                tarifa: montoFinal,
                esTaximetro
            };
            ofertasMap[idViaje] = payloadOferta;
            io.emit('nueva_oferta', payloadOferta);

            delete sesionesUsuarios[key];
            await notificarPasajero(
                canal,
                contacto,
                `🔎 Buscando taxis cercanos en GusDrive...\n${esTaximetro ? '📟 Modalidad: Taxímetro oficial' : `💵 Tu oferta: $${montoFinal} MXN`}\n\nTe avisaremos en cuanto un conductor acepte o te envíe una contraoferta.`
            );
        }
    }
}

// --- WEBHOOK WHATSAPP ---
app.get('/webhook', (req, res) => {
    if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === VERIFY_TOKEN) {
        return res.status(200).send(req.query['hub.challenge']);
    }
    res.sendStatus(403);
});

app.post('/webhook', async (req, res) => {
    res.sendStatus(200);
    try {
        const entry = req.body.entry?.[0];
        const changes = entry?.changes?.[0]?.value;
        if (changes?.statuses) {
            for (const st of changes.statuses) {
                if (st.status === 'failed') console.error('❌ Fallo entrega WhatsApp:', st.errors);
            }
            return;
        }
        const msg = changes?.messages?.[0];
        if (!msg) return;

        const contacto = msg.from;
        const nombreUsuario = changes.contacts?.[0]?.profile?.name || 'Pasajero';
        let tipo = msg.type;
        let texto = msg.text?.body || '';
        let ubicacion = msg.location ? { lat: msg.location.latitude, lng: msg.location.longitude } : null;
        let botonId = msg.interactive?.button_reply?.id || null;

        await procesarInteraccionBot({ canal: 'whatsapp', contacto, nombreUsuario, tipo, texto, ubicacion, botonId });
    } catch (e) {
        console.error('❌ Error webhook WhatsApp:', e.message);
    }
});

// --- WEBHOOK TELEGRAM ---
app.post('/webhook-telegram', async (req, res) => {
    res.sendStatus(200);
    try {
        const update = req.body;
        if (update.callback_query) {
            const cb = update.callback_query;
            const contacto = String(cb.from.id);
            const nombreUsuario = cb.from.first_name || 'Pasajero';
            await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, { callback_query_id: cb.id }).catch(() => {});
            await procesarInteraccionBot({ canal: 'telegram', contacto, nombreUsuario, tipo: 'button', botonId: cb.data });
            return;
        }
        const msg = update.message;
        if (!msg) return;
        const contacto = String(msg.chat.id);
        const nombreUsuario = msg.from?.first_name || 'Pasajero';
        const ubicacion = msg.location ? { lat: msg.location.latitude, lng: msg.location.longitude } : null;
        await procesarInteraccionBot({
            canal: 'telegram',
            contacto,
            nombreUsuario,
            tipo: ubicacion ? 'location' : 'text',
            texto: msg.text || '',
            ubicacion
        });
    } catch (e) {
        console.error('❌ Error webhook Telegram:', e.message);
    }
});

// --- API CHOFERES ---
app.post('/api/choferes/registro', async (req, res) => {
    try {
        const { nombre, telefono, nip, vehiculo, placas, economico, fotoChofer, qrDocumento } = req.body;
        const telLimpio = String(telefono).replace(/\D/g, '');
        const idChofer = 'CH-' + telLimpio;
        const existe = await Chofer.findOne({ idChofer });
        if (existe) return res.status(400).json({ error: 'Este teléfono ya está registrado' });

        const nuevo = await Chofer.create({
            idChofer, nombre, telefono: telLimpio, nip, vehiculo, placas, economico, fotoChofer, qrDocumento, estado: 'pendiente'
        });
        res.json({ ok: true, chofer: nuevo });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/choferes/login', async (req, res) => {
    try {
        const telLimpio = String(req.body.telefono || '').replace(/\D/g, '');
        const chofer = await Chofer.findOne({ idChofer: 'CH-' + telLimpio, nip: req.body.nip });
        if (!chofer) return res.status(401).json({ error: 'Teléfono o NIP incorrectos' });
        res.json({ ok: true, chofer });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/choferes/:id', async (req, res) => {
    try {
        const chofer = await Chofer.findOne({ idChofer: req.params.id });
        if (!chofer) return res.status(404).json({ error: 'No encontrado' });
        res.json(chofer);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/viajes/:id', async (req, res) => {
    try {
        const viaje = await Viaje.findOne({ idViaje: req.params.id });
        if (!viaje) return res.status(404).json({ error: 'Viaje no encontrado' });
        res.json(viaje);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- API ADMIN ---
app.post('/api/admin/login', (req, res) => {
    if (req.body.password === ADMIN_PASS) return res.json({ ok: true });
    res.status(401).json({ error: 'Contraseña incorrecta' });
});

app.get('/api/admin/resumen', async (req, res) => {
    try {
        const choferes = await Chofer.find().sort({ fechaRegistro: -1 });
        const viajes = await Viaje.find().sort({ fechaCreacion: -1 }).limit(100);
        const pasajeros = await Pasajero.find().sort({ ultimoViaje: -1 });
        res.json({ choferes, viajes, pasajeros });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/choferes/estado', async (req, res) => {
    try {
        const { idChofer, estado } = req.body;
        await Chofer.findOneAndUpdate({ idChofer }, { estado });
        const sock = choferesConectados[idChofer];
        if (sock) io.to(sock).emit('estado_cuenta_actualizado', { estado });
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/choferes/eliminar', async (req, res) => {
    if (req.body.pin !== DEV_DELETE_PIN) return res.status(403).json({ error: 'PIN de desarrollador incorrecto' });
    await Chofer.deleteOne({ idChofer: req.body.idChofer });
    res.json({ ok: true });
});

app.post('/api/admin/pasajeros/eliminar', async (req, res) => {
    if (req.body.pin !== DEV_DELETE_PIN) return res.status(403).json({ error: 'PIN de desarrollador incorrecto' });
    await Pasajero.deleteOne({ contactoId: req.body.contactoId });
    res.json({ ok: true });
});

app.post('/api/admin/viajes/eliminar', async (req, res) => {
    if (req.body.pin !== DEV_DELETE_PIN) return res.status(403).json({ error: 'PIN de desarrollador incorrecto' });
    await Viaje.deleteOne({ idViaje: req.body.idViaje });
    res.json({ ok: true });
});

// --- SOCKET.IO TIEMPO REAL ---
io.on('connection', (socket) => {
    socket.on('registrar_chofer', (data) => {
        if (data?.idChofer) {
            choferesConectados[data.idChofer] = socket.id;
            socket.emit('ofertas_activas', Object.values(ofertasMap));
        }
    });

    socket.on('unirse_viaje', (idViaje) => {
        if (idViaje) socket.join(idViaje);
    });

    socket.on('enviar_contraoferta', async (data) => {
        try {
            const idViaje = data.idViaje;
            const idChofer = data.idChofer;
            const monto = Number(data.monto || data.nuevoMonto);
            if (!idViaje || !idChofer || !monto || monto < 25) return;

            const viaje = await Viaje.findOne({ idViaje });
            const chofer = await Chofer.findOne({ idChofer });
            if (!viaje || viaje.estado !== 'buscando' || !chofer) return;

            await notificarPasajero(
                viaje.canal,
                viaje.pasajeroContacto,
                `💬 *Contraoferta en GusDrive*\n\n🚕 Conductor: ${chofer.nombre}\n🚘 Vehículo: ${chofer.vehiculo} (${chofer.placas})\n💵 Oferta del conductor: *$${monto} MXN*\n\n¿Aceptas viajar por este monto?`,
                [
                    { id: `aceptar_contra_${idViaje}_${idChofer}_${monto}`, title: `✅ Aceptar $${monto}` },
                    { id: `rechazar_contra_${idViaje}_${idChofer}`, title: '❌ Rechazar' }
                ]
            );
        } catch (e) {
            console.error('❌ Error en contraoferta:', e.message);
        }
    });

    socket.on('aceptar_viaje', async (data) => {
        try {
            const { idViaje, idChofer } = data;
            const viaje = await Viaje.findOne({ idViaje });
            const chofer = await Chofer.findOne({ idChofer });
            if (!viaje || viaje.estado !== 'buscando' || !chofer) return;

            const pin = Math.floor(1000 + Math.random() * 9000).toString();
            viaje.estado = 'asignado';
            viaje.pin = pin;
            viaje.choferId = chofer.idChofer;
            viaje.choferNombre = chofer.nombre;
            viaje.choferVehiculo = chofer.vehiculo;
            viaje.choferPlacas = chofer.placas;
            viaje.choferFoto = chofer.fotoChofer || '';
            await viaje.save();

            delete ofertasMap[idViaje];
            io.emit('viaje_tomado', { idViaje });
            socket.join(idViaje);

            const etiquetaCliente = viaje.canal === 'telegram' ? `${viaje.pasajeroNombre} (Telegram)` : viaje.pasajeroContacto;
            socket.emit('viaje_asignado_ok', {
                idViaje,
                pasajero: etiquetaCliente,
                contactoVisible: etiquetaCliente,
                origen: viaje.origen,
                destino: viaje.destino,
                tarifa: viaje.tarifa,
                esTaximetro: viaje.esTaximetro,
                pin
            });

            const linkRastreo = `${DOMINIO_PUBLICO}/rastreo.html?id=${idViaje}`;
            await notificarPasajero(
                viaje.canal,
                viaje.pasajeroContacto,
                `✅ *¡Taxi asignado en GusDrive!*\n\n🚕 Conductor: ${chofer.nombre}\n🚘 Vehículo: ${chofer.vehiculo} (${chofer.placas})\n${viaje.esTaximetro ? '📟 Tarifa: Taxímetro oficial' : `💵 Tarifa acordada: $${viaje.tarifa} MXN`}\n🔐 Tu PIN de abordaje: *${pin}*\n\n📍 Sigue tu taxi en vivo aquí:\n${linkRastreo}\n\n💬 Puedes escribir mensajes aquí mismo para hablar con tu chofer.`
            );
        } catch (e) {
            console.error('❌ Error aceptando viaje:', e.message);
        }
    });

    socket.on('ubicacion_chofer', (data) => {
        if (data?.idViaje) {
            io.to(data.idViaje).emit('ubicacion_taxi', data);
        }
    });

    socket.on('mensaje_chat_chofer', async (data) => {
        try {
            const { idViaje, texto } = data;
            if (!idViaje || !texto) return;
            const viaje = await Viaje.findOne({ idViaje });
            if (!viaje) return;

            viaje.mensajes.push({ emisor: 'chofer', texto });
            await viaje.save();

            io.to(idViaje).emit('nuevo_mensaje_chat', { idViaje, emisor: 'chofer', texto });
            await notificarPasajero(viaje.canal, viaje.pasajeroContacto, `🚕 *Mensaje de tu conductor:*\n${texto}`);
        } catch (e) {
            console.error('❌ Error enviando chat de chofer:', e.message);
        }
    });

    socket.on('iniciar_viaje', async (data) => {
        try {
            const viaje = await Viaje.findOneAndUpdate({ idViaje: data.idViaje }, { estado: 'en_curso' }, { new: true });
            if (viaje) {
                io.to(viaje.idViaje).emit('estado_viaje_actualizado', { estado: 'en_curso' });
                await notificarPasajero(viaje.canal, viaje.pasajeroContacto, '🚀 *¡Tu viaje en GusDrive ha comenzado!* Buen camino.');
            }
        } catch (e) {}
    });

    socket.on('finalizar_viaje', async (data) => {
        try {
            const viaje = await Viaje.findOneAndUpdate({ idViaje: data.idViaje }, { estado: 'finalizado' }, { new: true });
            if (viaje) {
                io.to(viaje.idViaje).emit('estado_viaje_actualizado', { estado: 'finalizado' });
                await notificarPasajero(
                    viaje.canal,
                    viaje.pasajeroContacto,
                    `🏁 *¡Llegaste a tu destino!* Gracias por viajar con GusDrive.\n${viaje.esTaximetro ? '📟 Por favor paga lo que indique el taxímetro oficial.' : `💵 Total a pagar en efectivo: $${viaje.tarifa} MXN`}\n\nEscribe "Hola" cuando necesites otro taxi.`
                );
            }
        } catch (e) {}
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, async () => {
    console.log(`🚀 Servidor GusDrive corriendo en puerto ${PORT}`);
    if (TELEGRAM_BOT_TOKEN && DOMINIO_PUBLICO) {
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
