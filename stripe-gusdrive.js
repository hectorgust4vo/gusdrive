const express = require('express');
const router = express.Router();

let stripe = null;
if (process.env.STRIPE_SECRET_KEY) {
  stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
}

const PLANES_STRIPE = {
  semanal: { priceId: process.env.STRIPE_PRICE_SEMANAL, dias: 7, nombre: 'Suscripción Semanal ($249 MXN)' },
  quincenal: { priceId: process.env.STRIPE_PRICE_QUINCENAL, dias: 15, nombre: 'Suscripción Quincenal ($449 MXN)' },
  mensual: { priceId: process.env.STRIPE_PRICE_MENSUAL, dias: 30, nombre: 'Suscripción Mensual ($849 MXN)' },
  bimestral: { priceId: process.env.STRIPE_PRICE_BIMESTRAL, dias: 60, nombre: 'Suscripción Bimestral ($1,449 MXN)' },
  trimestral: { priceId: process.env.STRIPE_PRICE_TRIMESTRAL, dias: 90, nombre: 'Suscripción 3 Meses ($2,449 MXN)' },
  semestral: { priceId: process.env.STRIPE_PRICE_SEMESTRAL, dias: 180, nombre: 'Suscripción 6 Meses ($4,449 MXN)' },
  anual: { priceId: process.env.STRIPE_PRICE_ANUAL, dias: 365, nombre: 'Suscripción Anual ($7,490 MXN)' }
};

function calcularFechaVencimiento(plan) {
  const dias = (PLANES_STRIPE[plan] && PLANES_STRIPE[plan].dias) || 7;
  const fecha = new Date();
  fecha.setDate(fecha.getDate() + dias);
  return fecha;
}

router.post('/api/stripe/crear-sesion', async (req, res) => {
  try {
    if (!stripe) return res.status(500).json({ error: 'Stripe no está configurado en el servidor.' });
    const { idChofer, plan } = req.body;
    const planObj = PLANES_STRIPE[plan];
    if (!idChofer || !planObj || !planObj.priceId) {
      return res.status(400).json({ error: 'Plan de suscripción inválido o no configurado en Render.' });
    }

    const dominio = process.env.DOMINIO_PUBLICO || 'https://gusdriveapp.com';
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [{ price: planObj.priceId, quantity: 1 }],
      metadata: { idChofer: String(idChofer), plan: String(plan) },
      subscription_data: {
        metadata: { idChofer: String(idChofer), plan: String(plan) }
      },
      success_url: `${dominio}/suscripcion-chofer.html?pago=exitoso&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${dominio}/suscripcion-chofer.html?pago=cancelado`
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error('Error creando sesión Stripe:', err.message);
    res.status(500).json({ error: 'No se pudo iniciar el pago con Stripe.' });
  }
});

router.post('/api/stripe/confirmar-pago', async (req, res) => {
  try {
    if (!stripe) return res.status(500).json({ ok: false });
    const { sessionId } = req.body;
    if (!sessionId) return res.status(400).json({ ok: false });

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    if (session && (session.payment_status === 'paid' || session.status === 'complete')) {
      const idChofer = session.metadata?.idChofer;
      const plan = session.metadata?.plan || 'semanal';
      if (idChofer) {
        const { Chofer } = require('./models');
        const vence = calcularFechaVencimiento(plan);
        const chofer = await Chofer.findOneAndUpdate(
          { idChofer },
          {
            $set: {
              aprobado: true,
              pausado: false,
              stripeCustomerId: session.customer || '',
              stripeSubscriptionId: session.subscription || '',
              planSuscripcion: plan,
              suscripcionActivaHasta: vence
            }
          },
          { new: true }
        );
        return res.json({ ok: true, idChofer, chofer });
      }
    }
    res.json({ ok: false });
  } catch (err) {
    console.error('Error confirmando pago Stripe:', err.message);
    res.status(500).json({ ok: false });
  }
});

function crearWebhookStripe(ChoferModel) {
  return async (req, res) => {
    try {
      if (!stripe) return res.status(500).send('Stripe no configurado');
      const sig = req.headers['stripe-signature'];
      const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;
      let event;

      if (endpointSecret && sig && req.rawBody) {
        event = stripe.webhooks.constructEvent(req.rawBody, sig, endpointSecret);
      } else {
        event = req.body;
      }

      if (event.type === 'checkout.session.completed' || event.type === 'invoice.paid') {
        const obj = event.data.object;
        const meta = obj.metadata || (obj.parent && obj.parent.subscription_details && obj.parent.subscription_details.metadata) || {};
        const idChofer = meta.idChofer;
        const plan = meta.plan || 'semanal';
        const subId = obj.subscription || (obj.parent && obj.parent.subscription_details && obj.parent.subscription_details.subscription) || '';
        const vence = calcularFechaVencimiento(plan);

        if (idChofer) {
          await ChoferModel.findOneAndUpdate(
            { idChofer },
            {
              pausado: false,
              aprobado: true,
              stripeCustomerId: obj.customer || '',
              stripeSubscriptionId: subId,
              planSuscripcion: plan,
              suscripcionActivaHasta: vence
            }
          );
        } else if (subId) {
          const chExistente = await ChoferModel.findOne({ stripeSubscriptionId: subId });
          const venceRenov = calcularFechaVencimiento(chExistente?.planSuscripcion || plan);
          await ChoferModel.findOneAndUpdate(
            { stripeSubscriptionId: subId },
            { pausado: false, aprobado: true, suscripcionActivaHasta: venceRenov }
          );
        }
      } else if (event.type === 'customer.subscription.deleted' || event.type === 'invoice.payment_failed') {
        const obj = event.data.object;
        const subId = obj.id || obj.subscription;
        if (subId) {
          await ChoferModel.findOneAndUpdate(
            { stripeSubscriptionId: subId },
            { pausado: true, aprobado: false, disponible: false }
          );
        }
      }

      res.json({ received: true });
    } catch (err) {
      console.error('Error en webhook Stripe:', err.message);
      res.status(400).send(`Webhook Error: ${err.message}`);
    }
  };
}

module.exports = { router, crearWebhookStripe };
