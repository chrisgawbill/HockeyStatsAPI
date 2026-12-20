const path = require('path');
const swaggerJsdoc = require('swagger-jsdoc');
const { version } = require('../../../package.json');

const ROOT = path.join(__dirname, '../../..');

/** Where the generated spec is committed, and served from. */
const SPEC_PATH = path.join(ROOT, 'openapi/openapi.json');

/**
 * Builds the OpenAPI 3.1 document from the route files' @openapi blocks and
 * the component YAML files beside this one. Its version is package.json's.
 */
function buildSpec() {
  return swaggerJsdoc({
    failOnErrors: true,
    definition: {
      openapi: '3.1.0',
      info: {
        title: 'HockeyStatsAPI',
        version,
        description:
          'The routes the HockeyStats web app calls. Errors answer `{ error }`.',
      },
      // Public unless an operation names the session token or diagnostics key.
      security: [],
    },
    apis: [
      path.join(ROOT, 'src/composition/app.js'),
      path.join(ROOT, 'src/presentation/routes/*.js'),
      path.join(__dirname, '*.yaml'),
    ],
  });
}

/** The spec as committed: two-space JSON with a final newline. */
function serializeSpec(spec) {
  return `${JSON.stringify(spec, null, 2)}\n`;
}

module.exports = { buildSpec, serializeSpec, SPEC_PATH };
