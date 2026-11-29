// Requests in the download scope that reach the server mean the worker is not active: never render a page.
import { defineEventHandler, setResponseHeaders, setResponseStatus } from '#imports'

export default defineEventHandler((event) => {
  setResponseStatus(event, 404)
  setResponseHeaders(event, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  return 'Download not available'
})
