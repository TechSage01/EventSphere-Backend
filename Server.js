import 'dotenv/config'
import express from 'express'
import cors from 'cors'
import connectDB from './config/db.js'
import authRoutes from './routes/Auth.route.js'
import eventRoutes from './routes/Event.route.js'
import ticketRoutes from './routes/Ticket.route.js'
import awardRoutes from './routes/Award.route.js'

const app = express()

app.use(cors())
app.use(express.json({ limit: '10mb' }))

// health check — hit this first in Thunder Client to confirm server is up
app.get('/', (req, res) => res.json({ message: 'EventSphere API is running ✅' }))

// routes
app.use('/api/auth', authRoutes)
app.use('/api/events', eventRoutes)
app.use('/api/tickets', ticketRoutes)
app.use('/api/awards', awardRoutes)

// fallback — shows all registered routes if a path isn't found
app.use((req, res) => {
  res.status(404).json({ message: `Cannot ${req.method} ${req.path}` })
})

// use 3000 from .env, or 3001 as fallback if PORT is missing
const PORT = process.env.PORT || 3001

const startApp = async () => {
  try {
    await connectDB()
    app.listen(PORT, () => {
      console.log(`✅ Server running on http://localhost:${PORT}`)
      console.log(`✅ Test: http://localhost:${PORT}/api/auth/send-otp`)
    })
  } catch (error) {
    console.error('❌ Failed to start server:', error.message)
    process.exit(1)
  }
}

startApp()