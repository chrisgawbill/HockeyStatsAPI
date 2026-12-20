const express = require('express');
const createError = require('http-errors');

/**
 * Auth endpoints:
 *   POST /api/auth/google   body { credential }  -> { token, email }
 *   POST /api/auth/discord  body { code, codeVerifier, redirectUri }  -> { token, email }
 *     (OAuth2 authorization code + PKCE: codeVerifier is the RFC 7636 verifier
 *     whose S256 challenge the frontend sent to Discord)
 * Sign-in failures are 401 with a fixed message; 400 for a missing or invalid
 * field. A Google and a Discord identity share one account when both carry the
 * same verified email.
 *   GET  /api/auth/me       Authorization: Bearer <token>  -> { email }
 */
function createAuthRouter({ authService }) {
  const router = express.Router();

  /**
   * @openapi
   * /api/auth/google:
   *   post:
   *     tags: [Auth]
   *     summary: Signs in with a Google Identity Services credential.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [credential]
   *             properties:
   *               credential:
   *                 type: string
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/SignIn'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.post('/google', async (req, res, next) => {
    try {
      const { credential } = req.body || {};
      const signedInUser = await authService.signInWithGoogle(credential);
      res.send(signedInUser);
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/auth/discord:
   *   post:
   *     tags: [Auth]
   *     summary: Signs in with a Discord authorization code (PKCE).
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [code, codeVerifier, redirectUri]
   *             properties:
   *               code:
   *                 type: string
   *               codeVerifier:
   *                 type: string
   *               redirectUri:
   *                 type: string
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/SignIn'
   *       '400':
   *         $ref: '#/components/responses/BadRequest'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.post('/discord', async (req, res, next) => {
    try {
      const { code, codeVerifier, redirectUri } = req.body || {};
      const signedInUser = await authService.signInWithDiscord({
        code,
        codeVerifier,
        redirectUri,
      });
      res.send(signedInUser);
    } catch (error) {
      next(error);
    }
  });

  /**
   * @openapi
   * /api/auth/me:
   *   get:
   *     tags: [Auth]
   *     summary: The signed-in user's email.
   *     security:
   *       - sessionToken: []
   *     responses:
   *       '200':
   *         description: OK
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/SessionUser'
   *       '401':
   *         $ref: '#/components/responses/Unauthorized'
   *       default:
   *         $ref: '#/components/responses/Error'
   */
  router.get('/me', async (req, res, next) => {
    try {
      const authorizationHeader = req.get('authorization') || '';
      const [scheme, token] = authorizationHeader.split(' ');
      if (scheme !== 'Bearer' || !token) {
        throw createError(401, 'Unauthorized');
      }
      res.send(await authService.getSessionUser(token));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { createAuthRouter };
