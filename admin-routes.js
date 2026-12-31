const express = require('express');

module.exports = function crearAdminRoutes({ Chofer, Pasajero, Viaje, io }) {
  const router = express.Router();
  const DEV_PIN = '8901';

  const validarClave = (claveIngresada) => {
    const validas = [process.env.ADMIN_PASSWORD, process.env.VERIFY_TOKEN, 'GusAdmin2026'].filter(Boolean);
    return claveIngresada && validas.includes(String(claveIngresada).trim());
  };

  const verificarPinDev = (req) => {
    const b = req.body || {};
    const q = req.query || {};
    const h = req.headers || {};
    const pin = b.pinDeveloper || b.pin || b.pinDev || b.codigo || q.pin || h['x-dev-pin'] || '';
    return String(pin).trim() === DEV_PIN;
  };

  const manejarLogin = (req, res) => {
    const { password, clave, pass, token } = req.body || {};
    const ingresada = password || clave || pass || token || '';
    if (validarClave(ingresada)) {
      return res.json({ ok: true, token: 'GUS_ADMIN_OK' });
    }
    return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });
  };

  router.post('/api/admin/login', manejarLogin);
  router.post('/api/login-admin', manejarLogin);
  router.post('/api/admin/verificar', manejarLogin);
  router.post('/admin/login', manejarLogin);

  router.get('/api/admin/resumen', async (req, res) => {
    try {
      const clave = req.query.clave || req.headers['x-admin-pass'] || '';
      if (!validarClave(clave)) {
        return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });
      }
      const [choferes, pasajerosRaw, viajesRaw] = await Promise.all([
        Chofer.find({}).sort({ fechaRegistro: -1 }),
        Pasajero.find({}).sort({ ultimoAcceso: -1 }),
        Viaje.find({}).sort({ fechaCreacion: -1, fechaSolicitud: -1 }).limit(100)
      ]);

      const pasajeros = pasajerosRaw.map(p => {
        const obj = p.toObject();
        const rawId = String(obj.idPasajero || obj.telefono || '');
        const limpio = rawId.replace(/^(whatsapp:|telegram:)/i, '').trim();
        const canalDetectado = obj.canal || obj.plataforma || (rawId.startsWith('telegram:') ? 'telegram' : 'whatsapp');
        const conteo = viajesRaw.filter(v => {
          const vId = String(v.pasajeroId || v.pasajeroTelefono || '').replace(/^(whatsapp:|telegram:)/i, '').trim();
          return vId !== '' && vId === limpio;
        }).length;

        return {
          ...obj,
          idPasajero: limpio,
          telefono: limpio,
          telefonoOId: limpio,
          canal: canalDetectado,
          ultimoContacto: obj.ultimoContacto || obj.ultimoAcceso || null,
          totalSolicitudes: conteo,
          totalViajes: conteo,
          viajes: conteo
        };
      });

      const viajes = viajesRaw.map(v => {
        const obj = v.toObject();
        const rawMsgs = Array.isArray(obj.mensajesChat) && obj.mensajesChat.length > 0
          ? obj.mensajesChat
          : (Array.isArray(obj.mensajes) ? obj.mensajes : []);

        const listaMsgs = rawMsgs.map(m => ({
          remitente: m.remitente || 'pasajero',
          texto: m.texto || '',
          hora: m.hora || (m.fecha ? new Date(m.fecha).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' }) : '')
        }));

        const pasajeroTelLimpio = String(obj.pasajeroTelefono || obj.contactoVisible || obj.pasajeroId || 'Usuario')
          .replace(/^(whatsapp:|telegram:)/i, '');

        return {
          ...obj,
          estado: String(obj.estado || 'PENDIENTE').toUpperCase(),
          fechaSolicitud: obj.fechaSolicitud || obj.fechaCreacion || new Date(),
          modalidad: obj.modalidad || (String(obj.tipoTarifa || '').toUpperCase().includes('TAXI') ? 'TAXIMETRO' : 'OFERTA'),
          oferta: obj.oferta !== undefined ? obj.oferta : (obj.tarifaAcordada || 0),
          pasajeroId: pasajeroTelLimpio,
          pasajeroTelefono: pasajeroTelLimpio,
          choferNombre: obj.choferNombre || obj.nombreChofer || 'Sin asignar',
          placas: obj.placas || obj.placasChofer || '---',
          mensajes: listaMsgs
        };
      });

      res.json({ ok: true, choferes, pasajeros, viajes });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/api/admin/choferes/aprobar', async (req, res) => {
    try {
      const idChofer = req.body.id || req.body.idChofer;
      await Chofer.updateOne({ idChofer }, { $set: { aprobado: true } });
      io.emit('estado_chofer_actualizado', { idChofer, aprobado: true });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/api/admin/choferes/pausar', async (req, res) => {
    try {
      const idChofer = req.body.id || req.body.idChofer;
      const pausar = req.body.pausado !== undefined ? Boolean(req.body.pausado) : true;
      await Chofer.updateOne({ idChofer }, {
        $set: {
          pausado: pausar,
          disponible: pausar ? false : undefined
        }
      });
      io.emit('estado_chofer_actualizado', { idChofer, aprobado: true, pausado: pausar });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/api/admin/choferes/eliminar', async (req, res) => {
    if (!verificarPinDev(req)) return res.status(403).json({ ok: false, error: 'PIN incorrecto' });
    const idChofer = req.body.id || req.body.idChofer;
    await Chofer.deleteOne({ idChofer });
    res.json({ ok: true });
  });

  router.post('/api/admin/pasajeros/eliminar', async (req, res) => {
    if (!verificarPinDev(req)) return res.status(403).json({ ok: false, error: 'PIN incorrecto' });
    const id = String(req.body.id || req.body.idPasajero || '');
    await Pasajero.deleteMany({
      $or: [
        { idPasajero: id },
        { idPasajero: 'whatsapp:' + id },
        { idPasajero: 'telegram:' + id },
        { telefono: id }
      ]
    });
    res.json({ ok: true });
  });

  router.post('/api/admin/viajes/eliminar', async (req, res) => {
    if (!verificarPinDev(req)) return res.status(403).json({ ok: false, error: 'PIN incorrecto' });
    const idViaje = req.body.id || req.body.idViaje;
    await Viaje.deleteOne({ idViaje });
    res.json({ ok: true });
  });

  return router;
};
