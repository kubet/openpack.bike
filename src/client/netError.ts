// Error copy for requests to the OpenPack server. fetch() rejects with a bare TypeError
// ("Failed to fetch", "Load failed", "NetworkError…") when the server cannot be reached, and a
// proxy error page is not JSON; neither message means anything to a rider.

export const OFFLINE_MESSAGE="Can’t reach the OpenPack server. Check your connection, then retry.";

export function requestErrorMessage(error:unknown):string{
  const e=error as Error|undefined;
  if(e instanceof TypeError&&/fetch|network|load failed/i.test(e.message))return OFFLINE_MESSAGE;
  if(e instanceof SyntaxError)return "The server sent an unexpected reply. Retry in a moment.";
  return e?.message||"Something went wrong. Retry in a moment.";
}
