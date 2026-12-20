export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (/^\/@[a-z0-9._]{3,24}\/?$/i.test(url.pathname)) {
    const indexUrl = new URL("/index.html", url.origin);
    return context.env.ASSETS.fetch(indexUrl);
  }
  return context.next();
}
