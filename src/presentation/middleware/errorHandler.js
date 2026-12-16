const createError = require('http-errors');

/** Terminal 404: nothing matched, so hand a 404 to the error handler. */
function notFoundHandler(req, res, next) {
  next(createError(404));
}

/**
 * Single JSON error shape for every failed request: `{ error }`, plus the
 * fields of an http error's `details` object when it has one (for example
 * the favorite team limit's `league` and `limit`).
 */
// eslint-disable-next-line no-unused-vars
function errorHandler(error, req, res, next) {
  console.error(`${req.method} ${req.originalUrl} failed:`, error);
  const body = { error: error.message ?? 'Internal server error' };
  if (error.expose && error.details && typeof error.details === 'object') {
    for (const [key, value] of Object.entries(error.details)) {
      if (key !== 'error') body[key] = value;
    }
  }
  res.status(error.status || 500).json(body);
}

module.exports = { notFoundHandler, errorHandler };
