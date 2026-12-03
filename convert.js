import { convertObj, convertStr } from 'swagger2openapi';

// Turns raw spec text into the { type, input } body that POST /import/openapi expects.
// The Postman endpoint documents OpenAPI 3.x only, so Swagger 2.0 is converted first.

// patch fixes common omissions (such as a missing response description) and warnOnly reports
// the rest as warnings instead of failing, so real-world Swagger 2.0 files still convert.
const CONVERT_OPTIONS = { patch: true, warnOnly: true };
const SWAGGER2_YAML = /^swagger:\s*['"]?2\.0/m;
const SPEC_YAML = /^(openapi|swagger):/m;

function parseJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function isSpecText(raw) {
  const doc = parseJson(raw);
  if (doc !== undefined) {
    return doc !== null && typeof doc === 'object' && ('openapi' in doc || 'swagger' in doc);
  }
  return SPEC_YAML.test(raw);
}

export async function prepareSpec(raw) {
  const doc = parseJson(raw);
  if (doc !== undefined) {
    if (doc?.swagger === '2.0') {
      const { openapi } = await convertObj(doc, CONVERT_OPTIONS);
      return { type: 'json', input: openapi };
    }
    return { type: 'json', input: doc };
  }
  if (SWAGGER2_YAML.test(raw)) {
    const { openapi } = await convertStr(raw, CONVERT_OPTIONS);
    return { type: 'json', input: openapi };
  }
  return { type: 'string', input: raw };
}
