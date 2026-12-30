// openpack.bike's own visit counts: Umami, self-hosted on the same machine, cookieless, served from
// our own address (Caddy sends /telemetry.js and /telemetry/event to it; deploy/openpack.caddy).
// The tag goes into the game's page only when the server is given a website id
// (OPENPACK_UMAMI_WEBSITE_ID), so development and other hosts count nothing.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The website id, if one is set and well formed (it goes into the page as is). */
export function umamiWebsite(id: string | undefined): string | null {
  return id && UUID.test(id.trim()) ? id.trim().toLowerCase() : null;
}

/** The page with Umami's tag: only on openpack.bike, and not for riders who ask not to be tracked. */
export function withAnalytics(html: string, websiteId: string): string {
  const tag = `<script defer src="/telemetry.js" data-website-id="${websiteId}" data-domains="openpack.bike" data-do-not-track="true"></script>`;
  return html.includes("</head>") ? html.replace("</head>", `  ${tag}\n</head>`) : html;
}
