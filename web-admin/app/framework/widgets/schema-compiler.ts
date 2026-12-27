import Ajv from 'ajv'

const ajv = new Ajv({
  allErrors: true,
  useDefaults: true,
  removeAdditional: false,
})

export const compileProps = (schema: Record<string, unknown>) => ajv.compile(schema)
