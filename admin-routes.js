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
    const pin = b.pin || b.pinDev || b.codigo || q.pin || h['x-dev-pin'] || h['x-pin'] || '';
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
      const [choferes, pasajeros, viajes] = await Promise.all([
        Chofer.find({}).sort({ fechaRegistro: -1 }),
        Pasajero.find({}).sort({ ultimoAcceso: -1 }),
        Viaje.find({}).sort({ fechaCreacion: -1 }).limit(100)
      ]);
      res.json({ ok: true, choferes, pasajeros, viajes });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.get('/api/admin/datos', async (req, res) => {
    try {
      const pass = req.headers['x-admin-pass'] || req.query.pass || '';
      if (pass && !validarClave(pass)) {
        return res.status(401).json({ ok: false, error: 'Contraseña incorrecta' });
      }
      const [choferes, pasajeros, viajes] = await Promise.all([
        Chofer.find({}).sort({ fechaRegistro: -1 }),
        Pasajero.find({}).sort({ ultimoAcceso: -1 }),
        Viaje.find({}).sort({ fechaCreacion: -1 }).limit(100)
      ]);
      res.json({ ok: true, choferes, pasajeros, viajes });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.get('/api/admin/choferes', async (req, res) => {
    res.json(await Chofer.find({}).sort({ fechaRegistro: -1 }));
  });

  router.get('/api/admin/pasajeros', async (req, res) => {
    res.json(await Pasajero.find({}).sort({ ultimoAcceso: -1 }));
  });

  router.get('/api/admin/viajes', async (req, res) => {
    res.json(await Viaje.find({}).sort({ fechaCreacion: -1 }).limit(100));
  });

  router.post('/api/admin/choferes/aprobar', async (req, res) => {
    const { idChofer } = req.body;
    await Chofer.updateOne({ idChofer }, { $set: { aprobado: true, pausado: false } });
    io.emit('estado_chofer_actualizado', { idChofer, aprobado: true });
    res.json({ ok: true });
  });

  router.post('/api/admin/choferes/pausar', async (req, res) => {
    const { idChofer } = req.body;
    await Chofer.updateOne({ idChofer }, { $set: { aprobado: false, pausado: true, disponible: false } });
    io.emit('estado_chofer_actualizado', { idChofer, aprobado: false });
    res.json({ ok: true });
  });

  router.post('/api/admin/choferes/eliminar', async (req, res) => {
    if (!verificarPinDev(req)) return res.status(403).json({ ok: false, error: 'PIN de desarrollador incorrecto' });
    const id = req.body.idChofer || req.body.id;
    await Chofer.deleteOne({ idChofer: id });
    res.json({ ok: true });
  });

  router.post('/api/admin/pasajeros/eliminar', async (req, res) => {
    if (!verificarPinDev(req)) return res.status(403).json({ ok: false, error: 'PIN de desarrollador incorrecto' });
    const id = req.body.idPasajero || req.body.id;
    await Pasajero.deleteOne({ idPasajero: id });
    res.json({ ok: true });
  });

  router.post('/api/admin/viajes/eliminar', async (req, res) => {
    if (!verificarPinDev(req)) return res.status(403).json({ ok: false, error: 'PIN de desarrollador incorrecto' });
    const id = req.body.idViaje || req.body.id;
    await Viaje.deleteOne({ idViaje: id });
    res.json({ ok: true });
  });

  router.post('/api/admin/eliminar', async (req, res) => {
    if (!verificarPinDev(req)) return res.status(403).json({ ok: false, error: 'PIN de desarrollador incorrecto' });
    const { tipo, id } = req.body || {};
    if (tipo === 'chofer' || tipo === 'choferes') await Chofer.deleteOne({ idChofer: id });
    if (tipo === 'pasajero' || tipo === 'pasajeros') await Pasajero.deleteOne({ idPasajero: id });
    if (tipo === 'viaje' || tipo === 'viajes') await Viaje.deleteOne({ idViaje: id });
    res.json({ ok: true });
  });

  return router;
};
