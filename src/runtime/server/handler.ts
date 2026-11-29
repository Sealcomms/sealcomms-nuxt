// The built-in BFF route: `<prefix>/**` is forwarded to the upstream API (section 10).
import { defineEventHandler, createError } from '#imports'
import { forwardSealcommsRequest, sealcommsBffApiPath } from './utils/sealcomms'

export default defineEventHandler(async (event) => {
  const apiPath = sealcommsBffApiPath(event)
  if (apiPath === null) throw createError({ statusCode: 404 })
  return forwardSealcommsRequest(event, { apiPath })
})
