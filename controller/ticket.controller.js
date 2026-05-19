import QRCode from 'qrcode'
import nodemailer from 'nodemailer'
import Ticket from '../model/ticket.model.js'
import Event from '../model/event.model.js'
import User from '../model/user.model.js'

const paystackSecretKey = process.env.PAYSTACK_SECRET_KEY

function getTransporter() {
  return nodemailer.createTransport({
    host:   process.env.EMAIL_HOST,
    port:   Number(process.env.EMAIL_PORT),
    secure: false,
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
  })
}

/* ── shared: generate QR + send ticket email ── */
async function sendTicketEmail(ticket, event) {
  const ticketUrl = buildTicketUrl(ticket.ticketId)

  // encode the ticket URL into a QR PNG (base64, no file needed)
  const qrDataUrl = await QRCode.toDataURL(ticketUrl, {
    width:  400,
    margin: 2,
    color:  { dark: '#0a0a0a', light: '#ffffff' },
  })

  // strip the "data:image/png;base64," prefix for the attachment
  const qrBase64 = qrDataUrl.replace(/^data:image\/png;base64,/, '')

  const transporter = getTransporter()
  await transporter.sendMail({
    from:    `"EventSphere" <${process.env.EMAIL_USER}>`,
    to:      ticket.attendeeEmail,
    subject: `Your ticket for ${event.title} ✦`,
    html: `
      <div style="font-family:sans-serif;max-width:480px;margin:0 auto;
                  background:#14141a;color:#e8e8ec;border-radius:16px;overflow:hidden;">

        <!-- header -->
        <div style="background:#1c1c24;padding:28px 32px;border-bottom:1px solid rgba(255,255,255,0.07)">
          <p style="margin:0 0 4px;font-size:22px;color:#a78bfa">✦</p>
          <h1 style="margin:0;font-size:22px;font-weight:800">${event.title}</h1>
          <p style="margin:6px 0 0;color:#6b6b76;font-size:14px">
            ${event.startDate} · ${event.startTime}${event.location ? ' · ' + event.location : ''}
          </p>
        </div>

        <!-- ticket body -->
        <div style="padding:28px 32px;text-align:center">
          <p style="margin:0 0 6px;font-size:12px;font-weight:700;
                    text-transform:uppercase;letter-spacing:.5px;color:#6b6b76">
            Your ticket
          </p>
          <p style="margin:0 0 24px;font-size:16px;font-weight:700;color:#f0f0f4">
            ${ticket.attendeeName}
          </p>

          <!-- QR code -->
          <img src="cid:qrcode" alt="QR code"
            style="width:200px;height:200px;border-radius:12px;border:4px solid #2a2a32" />

          <p style="margin:16px 0 0;font-size:11px;color:#3d3d4a;font-family:monospace;
                    letter-spacing:.1em">
            ${ticket.ticketId}
          </p>

          <p style="margin:10px 0 0;font-size:12px;color:#6b6b76">
            Open your ticket here: <a href="${ticketUrl}" style="color:#a78bfa;text-decoration:none">${ticketUrl}</a>
          </p>
        </div>

        <!-- footer -->
        <div style="padding:20px 32px;border-top:1px solid rgba(255,255,255,0.07);
                    text-align:center;color:#3d3d4a;font-size:12px">
          Show this QR code at the entrance. One-time use only.
        </div>
      </div>
    `,
    attachments: [
      {
        filename:    'ticket-qr.png',
        content:     qrBase64,
        encoding:    'base64',
        cid:         'qrcode',       // inline image referenced by cid: above
        contentType: 'image/png',
      },
    ],
  })
}

/* ─────────────────────────────────────────────────
   POST /api/events/:eventId/register
   Body: { name, email }

  • Free event  → create confirmed ticket immediately, send email
  • Paid event  → create pending ticket, return Paystack checkout URL
───────────────────────────────────────────────── */
export async function registerForEvent(req, res) {
  try {
    const { eventId } = req.params
    const nameInput = String(req.body?.name  || '').trim()
    const email = String(req.body?.email || '').trim().toLowerCase()
    const ticketType = String(req.body?.ticketType || 'regular').trim() || 'regular'
    const name = nameInput || deriveNameFromEmail(email)

    if (!email) {
      return res.status(400).json({ message: 'Name and email are required' })
    }

    const event = await Event.findById(eventId)
    if (!event) return res.status(404).json({ message: 'Event not found' })

    if (!name) {
      return res.status(400).json({ message: 'A valid email is required so we can create the ticket name' })
    }

    const isFree = isFreeTicketPrice(event.ticketPrice)

    // prevent duplicate tickets for the same email
    const existing = await Ticket.findOne({ eventId, attendeeEmail: email })
    if (existing) {
      if (existing.status === 'confirmed' || existing.status === 'checked-in') {
        return res.status(200).json({
          message: 'A ticket for this email already exists',
          ticket: toClientTicket(existing),
          paymentRequired: false,
          redirect: null,
        })
      }

      if (existing.status === 'pending') {
        if (isFree) {
          existing.status = 'confirmed'
          existing.attendeeName = existing.attendeeName || name
          await existing.save()

          sendTicketEmail(existing, event).catch(err =>
            console.error('Ticket email error:', err)
          )

          return res.status(200).json({
            message: 'Your ticket has already been created.',
            ticket: toClientTicket(existing),
            paymentRequired: false,
            redirect: null,
          })
        }

        return res.status(200).json({
          message: 'Proceed to payment',
          ticket: toClientTicket(existing),
          paymentRequired: true,
          amount: parsePriceToKobo(event.ticketPrice),
        })
      }

      return res.status(200).json({
        message: 'A ticket for this email already exists',
        ticket: toClientTicket(existing),
        paymentRequired: false,
        redirect: null,
      })
    }

    /* ── FREE flow ── */
    if (isFree) {
      const ticket = await Ticket.create({
        eventId,
        attendeeName:  name,
        attendeeEmail: email,
        ticketType,
        price:         0,
        status:        'confirmed',
      })

      // fire-and-forget — don't block the response on email
      sendTicketEmail(ticket, event).catch(err =>
        console.error('Ticket email error:', err)
      )

      return res.status(201).json({
        message:  'Registered! Check your email for your ticket.',
        ticket:   toClientTicket(ticket),
        redirect: null,
      })
    }

    /* ── PAID flow ── */
    const priceInKobo = parsePriceToKobo(event.ticketPrice)

    // create a pending ticket first so we have its ID
    const ticket = await Ticket.create({
      eventId,
      attendeeName:  name,
      attendeeEmail: email,
      ticketType,
      price:         priceInKobo / 100,
      status:        'pending',
    })

    ticket.paymentReference = ''
    await ticket.save()

    return res.status(201).json({
      message:    'Proceed to payment',
      ticket:     toClientTicket(ticket),
      paymentRequired: true,
      amount:     priceInKobo,
    })
  } catch (err) {
    console.error('Register error:', err)
    return res.status(500).json({ message: 'Registration failed' })
  }
}

/* ─────────────────────────────────────────────────
   POST /api/tickets/paystack/verify
   Called by the ticket page after Paystack redirects back.
───────────────────────────────────────────────── */
export async function verifyPaystackPayment(req, res) {
  try {
    const ticketId = String(req.body?.ticketId || '').trim()
    const reference = String(req.body?.reference || '').trim()

    if (!ticketId || !reference) {
      return res.status(400).json({ message: 'Ticket ID and payment reference are required' })
    }

    if (!paystackSecretKey) {
      return res.status(500).json({ message: 'Paystack secret key is missing' })
    }

    const ticket = await Ticket.findOne({ ticketId })
    if (!ticket) return res.status(404).json({ message: 'Ticket not found' })

    if (ticket.status === 'confirmed') {
      const event = await Event.findById(ticket.eventId)
      return res.json({ message: 'Payment already verified', ticket: toClientTicket(ticket), event })
    }

    const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${paystackSecretKey}` },
    })

    const payload = await response.json()
    if (!response.ok || !payload.status) {
      return res.status(400).json({ message: payload?.message || 'Payment verification failed' })
    }

    if (payload.data?.status !== 'success') {
      return res.status(400).json({ message: 'Payment not completed yet' })
    }

    ticket.status = 'confirmed'
    ticket.paymentReference = reference
    await ticket.save()

    const event = await Event.findById(ticket.eventId)
    if (event) {
      sendTicketEmail(ticket, event).catch(console.error)
    }

    return res.json({ message: 'Payment verified', ticket: toClientTicket(ticket), event })
  } catch (err) {
    console.error('Verify payment error:', err)
    return res.status(500).json({ message: 'Payment verification failed' })
  }
}

/* ─────────────────────────────────────────────────
   GET /api/tickets/:ticketId
   Public — guest uses this to view their ticket
   (linked from the success URL in the email)
───────────────────────────────────────────────── */
export async function getTicket(req, res) {
  try {
    const ticket = await Ticket.findOne({ ticketId: req.params.ticketId })
    if (!ticket) return res.status(404).json({ message: 'Ticket not found' })

    const event = await Event.findById(ticket.eventId)
    return res.json({ ticket: toClientTicket(ticket), event })
  } catch (err) {
    console.error('Get ticket error:', err)
    return res.status(500).json({ message: 'Failed to load ticket' })
  }
}

/* ─────────────────────────────────────────────────
   POST /api/tickets/:ticketId/verify
   Protected (organiser only) — called by scanner
   Body: { ticketId } (also in URL param)
───────────────────────────────────────────────── */
export async function verifyTicket(req, res) {
  try {
    const { ticketId } = req.params
    const ticket = await Ticket.findOne({ ticketId })

    if (!ticket) {
      return res.status(404).json({ valid: false, message: 'Ticket not found' })
    }

    // make sure this organiser owns the event
    const event = await Event.findOne({
      _id:         ticket.eventId,
      organizerId: req.user.userId,
    })
    if (!event) {
      return res.status(403).json({ valid: false, message: 'Not your event' })
    }

    if (ticket.status === 'pending') {
      return res.status(400).json({ valid: false, message: 'Payment not completed' })
    }

    if (ticket.status === 'checked-in') {
      return res.status(409).json({
        valid:       false,
        message:     'Ticket already used',
        checkedInAt: ticket.checkedInAt,
      })
    }

    // ✅ mark as checked-in
    ticket.status      = 'checked-in'
    ticket.checkedInAt = new Date()
    await ticket.save()

    return res.json({
      valid:   true,
      message: 'Check-in successful',
      ticket:  toClientTicket(ticket),
      event:   { title: event.title, startDate: event.startDate, startTime: event.startTime },
    })
  } catch (err) {
    console.error('Verify ticket error:', err)
    return res.status(500).json({ valid: false, message: 'Verification failed' })
  }
}

/* ─────────────────────────────────────────────────
   GET /api/events/:eventId/tickets
   Protected — organiser sees all tickets for event
───────────────────────────────────────────────── */
export async function listEventTickets(req, res) {
  try {
    const { eventId } = req.params
    const event = await Event.findOne({ _id: eventId, organizerId: req.user.userId })
    if (!event) return res.status(404).json({ message: 'Event not found' })

    const tickets = await Ticket.find({ eventId }).sort({ createdAt: -1 })
    return res.json({ tickets: tickets.map(toClientTicket) })
  } catch (err) {
    console.error('List tickets error:', err)
    return res.status(500).json({ message: 'Failed to load tickets' })
  }
}

/* ── helpers ── */
function toClientTicket(t) {
  return {
    id:            t._id,
    ticketId:      t.ticketId,
    eventId:       t.eventId,
    attendeeName:  t.attendeeName,
    attendeeEmail: t.attendeeEmail,
    ticketType:    t.ticketType,
    price:         t.price,
    status:        t.status,
    checkedInAt:   t.checkedInAt,
    createdAt:     t.createdAt,
  }
}

// parse "₦5,000" or "5000" or "5000 NGN" → kobo (integer)
function parsePriceToKobo(priceString) {
  const num = parseFloat(String(priceString).replace(/[^0-9.]/g, ''))
  if (isNaN(num) || num <= 0) return 50000  // fallback ₦500
  return Math.round(num * 100)
}

function deriveNameFromEmail(email) {
  const localPart = String(email || '').split('@')[0] || ''
  const cleaned = localPart
    .replace(/[._+-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned) return ''

  return cleaned
    .split(' ')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function buildTicketUrl(ticketId) {
  const baseUrl = process.env.FRONTEND_URL || 'http://localhost:5174'
  return `${baseUrl.replace(/\/$/, '')}/tickets/${ticketId}`
}

function isFreeTicketPrice(priceValue) {
  const normalized = String(priceValue ?? '').trim().toLowerCase()
  if (!normalized) return true
  if (normalized === 'free') return true
  const numeric = Number(normalized.replace(/[^0-9.]/g, ''))
  return Number.isFinite(numeric) && numeric <= 0
}