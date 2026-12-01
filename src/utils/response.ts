const responseBodyLengths = new WeakMap<Response, number>()

export const setResponseBodyLength = (response: Response, length: number): void => {
  responseBodyLengths.set(response, length)
}

export const getResponseBodyLength = (response: Response): number | undefined => {
  return responseBodyLengths.get(response)
}
