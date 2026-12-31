const mongoose = require('mongoose');

const choferSchema = new mongoose.Schema({
  idChofer: { type: String, unique: true },
  nombre: String,
  email: String,
  telefono: String,
  nip: String,
  telegramChatId: String,
  vehiculo: String,
  placas: String,
  numeroEconomico: String,
  fotoChofer: String,
  fotoQR: String,
  fotoTarjetaCirculacion: String,
  fotoLicencia: String,
  fotoSeguro: String,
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
  mensajes: Array,
  fechaCreacion: { type: Date, default: Date.now }
});

module.exports = {
  Chofer: mongoose.model('Chofer', choferSchema),
  Pasajero: mongoose.model('Pasajero', pasajeroSchema),
  Viaje: mongoose.model('Viaje', viajeSchema)
};
