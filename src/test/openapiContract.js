const Ajv2020 = require('ajv/dist/2020');
const spec = require('../../openapi/openapi.json');

/**
 * Checks HTTP exchanges against the committed OpenAPI document. The route
 * tests' `request` helper calls `assertMatchesSpec` on every response, so a
 * response that stops matching its documented schema fails the test that
 * produced it. Paths the document does not describe are not checked.
 */

const SPEC_ID = 'openapi.json';
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addSchema(spec, SPEC_ID);

/** Escapes one JSON Pointer segment. */
function pointerSegment(text) {
  return text.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** Each documented path as a regex, literal segments first so `/trim-notice` wins over `/{triCode}`. */
const documentedPaths = Object.keys(spec.paths)
  .map((specPath) => ({
    specPath,
    params: (specPath.match(/\{[^}]+\}/g) ?? []).length,
    pattern: new RegExp(
      `^${specPath
        .replace(/[.*+?^$()|[\]\\]/g, '\\$&')
        .replace(/\{[^}]+\}/g, '[^/]+')}$`,
    ),
  }))
  .sort((pathA, pathB) => pathA.params - pathB.params);

/** The documented path that `requestPath` (query and trailing slash ignored) matches, or null. */
function findSpecPath(requestPath) {
  const [pathOnly] = requestPath.split('?');
  const normalized = pathOnly.length > 1 ? pathOnly.replace(/\/+$/, '') : pathOnly;
  return (
    documentedPaths.find(({ pattern }) => pattern.test(normalized))?.specPath ??
    null
  );
}

const validators = new Map();

/** A compiled validator for the schema at `pointer` in the document. */
function validatorAt(pointer) {
  if (!validators.has(pointer)) {
    validators.set(pointer, ajv.getSchema(`${SPEC_ID}#${pointer}`));
  }
  return validators.get(pointer);
}

/** Resolves a `#/components/...` $ref, or returns the object itself. */
function resolveRef(node) {
  if (!node?.$ref) return node;
  return node.$ref
    .slice(2)
    .split('/')
    .reduce((parent, key) => parent[key], spec);
}

function describeErrors(validate) {
  return ajv.errorsText(validate.errors, { dataVar: 'body', separator: '\n  ' });
}

/**
 * Throws when a response (and, for a 2xx, its request body) does not match
 * the document. Returns quietly for paths and methods it does not describe.
 *
 * @param {{ method: string, path: string, requestBody?: unknown,
 *           status: number, body: unknown }} exchange
 */
function assertMatchesSpec({ method, path, requestBody, status, body }) {
  const specPath = findSpecPath(path);
  const verb = method.toLowerCase();
  const operation = specPath && spec.paths[specPath][verb];
  if (!operation) return;

  const label = `${method} ${path} -> ${status} (${specPath})`;
  const operationPointer = `/paths/${pointerSegment(specPath)}/${verb}`;
  const statusKey = operation.responses[String(status)]
    ? String(status)
    : 'default';
  const response = resolveRef(operation.responses[statusKey]);
  if (!response) {
    throw new Error(`${label}: status ${status} is not documented.`);
  }

  const jsonSchema = response.content?.['application/json']?.schema;
  if (!jsonSchema) {
    if (body !== null && body !== undefined) {
      throw new Error(`${label}: documented without a body but sent one.`);
    }
  } else {
    const responsePointer = operation.responses[statusKey].$ref
      ? `${operation.responses[statusKey].$ref.slice(1)}/content/application~1json/schema`
      : `${operationPointer}/responses/${statusKey}/content/application~1json/schema`;
    const validate = validatorAt(responsePointer);
    if (!validate(body)) {
      throw new Error(`${label}: response does not match the spec:\n  ${describeErrors(validate)}`);
    }
  }

  const requestSchema =
    operation.requestBody?.content?.['application/json']?.schema;
  if (requestSchema && status >= 200 && status < 300) {
    const validate = validatorAt(
      `${operationPointer}/requestBody/content/application~1json/schema`,
    );
    if (!validate(requestBody)) {
      throw new Error(`${label}: request body does not match the spec:\n  ${describeErrors(validate)}`);
    }
  }
}

module.exports = { spec, findSpecPath, assertMatchesSpec };
