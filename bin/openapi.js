#!/usr/bin/env node
/**
 * Writes openapi/openapi.json from the route files' @openapi blocks.
 *   pnpm openapi:generate   write the file
 *   pnpm openapi:check      fail when the committed file is out of date
 */
const fs = require('fs');
const {
  buildSpec,
  serializeSpec,
  SPEC_PATH,
} = require('../src/presentation/openapi/buildSpec.js');

const generated = serializeSpec(buildSpec());

if (process.argv.includes('--check')) {
  const committed = fs.existsSync(SPEC_PATH)
    ? fs.readFileSync(SPEC_PATH, 'utf8')
    : '';
  if (committed !== generated) {
    console.error(
      'openapi/openapi.json is out of date. Run pnpm openapi:generate.',
    );
    process.exit(1);
  }
  console.log('openapi/openapi.json is up to date.');
} else {
  fs.mkdirSync(require('path').dirname(SPEC_PATH), { recursive: true });
  fs.writeFileSync(SPEC_PATH, generated);
  console.log(`Wrote ${SPEC_PATH}.`);
}
