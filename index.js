/**
 * Kashyap CRM — WhatsApp Microservice
 *
 * Standalone Node.js service running whatsapp-web.js.
 * Communicates with PHP CRM via REST API.
 *
 * Runs on: https://wa.kashyapdigital.in
 * CRM at:  https://crm.kashyapdigital.in
 *
 * Config via .env file:
 *   PORT=3002
 *   API_TOKEN=shared-secret
 *   CRM_API_URL=https://crm.kashyapdigital.in
 */

require('dotenv').config();

const express = require('express');
const authMiddleware = require('./middleware/auth');
const messageRoutes = require('./routes/messages');
const contactRoutes = require('./routes/contacts');
const whatsapp = require('./services/whatsapp');

const app = express();
const PORT = process.env.PORT || 3002;

// --- Middleware ---
app.use(express.json());

// Health check (no auth)
app.get('/health', (req, res) => {
    res.json({
        success: true,
        service: 'whatsapp-service',
        uptime: process.uptime(),
    });
});

// Auth on all /api routes
app.use('/api', authMiddleware);

// --- Routes ---
app.use('/api', messageRoutes);
app.use('/api', contactRoutes);

// --- Error handler ---
app.use((err, req, res, next) => {
    console.error('[Server] Unhandled error:', err.message);
    res.status(500).json({
        success: false,
        error: 'Internal server error',
    });
});

// --- Start ---
app.listen(PORT, () => {
    console.log(`[Server] WhatsApp microservice running on port ${PORT}`);
    console.log(`[Server] CRM API: ${process.env.CRM_API_URL || 'https://crm.kashyapdigital.in'}`);

    // Initialize WhatsApp client
    whatsapp.initialize();
});

// Graceful shutdown
process.on('SIGINT', () => {
    console.log('[Server] Shutting down...');
    process.exit(0);
});

process.on('unhandledRejection', (reason) => {
    console.error('[Server] Unhandled rejection:', reason);
});
