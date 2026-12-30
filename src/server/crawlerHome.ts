// The home page for crawlers and Google's checks (search, link previews, the Google sign-in review):
// the same HTML, without the game. Its readable part (what OpenPack is, how Google sign-in data is
// used, the privacy policy and terms) is what they need; the game is a 3D app whose script, on a
// server's software-drawn WebGL, left Google's review calling the page "unresponsive" although every
// request was answered. Same content as people see before the game starts: not a different page.

/** Google's agents (the sign-in review's renderer is plain "Google"), search engines, link previews. */
const CRAWLER = /^Google$|Googlebot|GoogleAgent|Google-Agent|GoogleOther|Google-InspectionTool|Google-Site-Verification|Google-Read-Aloud|APIs-Google|AdsBot-Google|Mediapartners-Google|FeedFetcher-Google|Storebot-Google|bingbot|BingPreview|DuckDuckBot|YandexBot|Baiduspider|Applebot|facebookexternalhit|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|TelegramBot/i;

export function isCrawler(userAgent: string | null | undefined): boolean {
  return !!userAgent && CRAWLER.test(userAgent.trim());
}

/** index.html as a plain page: no game script, no early model fetch, no loading splash. */
export function crawlerHtml(indexHtml: string): string {
  return indexHtml
    .replace(/<script type="module" src="\/dist\/main\.js"><\/script>\s*/g, "")
    .replace(/<script>if \(navigator\.userAgentData\)[\s\S]*?<\/script>\s*/g, "")
    .replace(/<link rel="preload"[^>]*cyclist[^>]*>\s*/g, "")
    .replace(/<div class="boot-splash" id="boot-splash">[\s\S]*?<\/div>\s*<\/div>\s*<\/div>\s*/, "")
    // A picture of the game, for them alone (people get the game itself instead).
    .replace(/(<p class="static-lead">[\s\S]*?<\/p>)/, `$1\n        <img class="static-shot" src="/og-image.jpg" width="1200" height="630" alt="Low-poly cyclists riding a winding mountain road in OpenPack" />`);
}
