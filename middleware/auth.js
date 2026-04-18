/**
 * Auth Middleware — Bearer Token Validation
 *
 * Validates Authorization: Bearer {TOKEN} header on every request.
 * Shared secret between WhatsApp service and CRM.
 */

const API_TOKEN = process.env.API_TOKEN || '';

function authMiddleware(req, res, next) {
    // Skip auth for health check
    if (req.path === '/health') return next();

    if (!API_TOKEN) {
        console.warn('[Auth] WARNING: API_TOKEN is empty — all requests allowed');
        return next();
    }

    const authHeader = req.headers['authorization'] || '';
    const token = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : '';

    if (!token || token !== API_TOKEN) {
        return res.status(401).json({
            success: false,
            error: 'Unauthorized — invalid or missing Bearer token',
        });
    }

    next();
}

module.exports = authMiddleware;
