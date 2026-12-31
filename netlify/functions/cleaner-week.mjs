// Sunday week text to cleaners — 23:00 UTC Sunday (6pm ET in winter, 7pm ET in
// summer). Asks the site to text each working cleaner her jobs for the coming
// week with her portal link, where she confirms and marks the days she can work.
export default async () => {
  const siteUrl = process.env.SITE_URL || "https://manhattanmintnyc.com";
  const res = await fetch(`${siteUrl}/api/reports/cleaner-week/`, {
    headers: { "x-cron-secret": process.env.CRON_SECRET || "" },
  });
  const body = await res.text();
  console.log("[cleaner-week]", res.status, body.slice(0, 800));
};

export const config = {
  schedule: "0 23 * * 0",
};
