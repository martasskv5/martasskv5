import fs from "node:fs";
import path from "node:path";

const USERNAME = process.env.USERNAME || "martasskv5";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
const DIST = "dist";

const NAVY = "#020618";
const FOREGROUND = "#f8fafc";
const MUTED = "#90a1b9";
const FIELD = "#1b2e4c";
const BLUE = "#0080ff";
const CYAN = "#00c9ff";

const BAYER_4X4: readonly (readonly number[])[] = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

interface ContributionDay {
  date: string;
  contributionCount: number;
}

interface ContributionWeek {
  contributionDays: ContributionDay[];
}

interface StreakStats {
  current: number;
  currentEnd: string | null;
  longest: number;
  longestStart: string | null;
  longestEnd: string | null;
}

interface TelemetryStats {
  name: string;
  publicRepos: number;
  stars: number;
  totalCommits: number;
  totalPRs: number;
  totalIssues: number;
  totalContributions: number;
  weeks: ContributionWeek[];
  streak: StreakStats;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function computeStreak(weeks: ContributionWeek[]): StreakStats {
  const days = weeks
    .flatMap((w) => w.contributionDays ?? [])
    .sort((a, b) => a.date.localeCompare(b.date));

  let longest = 0;
  let run = 0;
  let longestStart: string | null = null;
  let longestEnd: string | null = null;
  let runStart: string | null = null;

  for (const d of days) {
    if (d.contributionCount > 0) {
      if (run === 0) runStart = d.date;
      run += 1;
      if (run > longest) {
        longest = run;
        longestStart = runStart;
        longestEnd = d.date;
      }
    } else {
      run = 0;
      runStart = null;
    }
  }

  let current = 0;
  let currentEnd: string | null = null;
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i];
    if (current === 0 && d.contributionCount === 0) {
      if (i === days.length - 1) continue;
      break;
    }
    if (d.contributionCount > 0) {
      if (current === 0) currentEnd = d.date;
      current += 1;
    } else {
      break;
    }
  }

  return { current, currentEnd, longest, longestStart, longestEnd };
}

async function graphql<T>(query: string, variables: Record<string, unknown>, headers: HeadersInit): Promise<T> {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers,
    body: JSON.stringify({ query, variables }),
  });
  const body = (await res.json()) as { data?: T; errors?: unknown };
  if (!res.ok || body.errors || !body.data) {
    throw new Error(`GraphQL ${res.status}: ${JSON.stringify(body.errors)}`);
  }
  return body.data;
}

async function fetchStars(headers: HeadersInit): Promise<number> {
  let page = 1;
  let stars = 0;
  while (page <= 10) {
    const res = await fetch(
      `https://api.github.com/users/${encodeURIComponent(USERNAME)}/repos?per_page=100&type=owner&page=${page}`,
      { headers },
    );
    if (!res.ok) break;
    const repos = (await res.json()) as Array<{ fork?: boolean; stargazers_count?: number }>;
    if (!Array.isArray(repos) || repos.length === 0) break;
    for (const r of repos) {
      if (!r.fork) stars += r.stargazers_count ?? 0;
    }
    if (repos.length < 100) break;
    page += 1;
  }
  return stars;
}

async function fetchStats(): Promise<TelemetryStats> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "martasskv5-readme",
    ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
  };

  const userRes = await fetch(`https://api.github.com/users/${encodeURIComponent(USERNAME)}`, { headers });
  if (!userRes.ok) throw new Error(`REST ${userRes.status}`);
  const user = (await userRes.json()) as {
    login?: string;
    name?: string | null;
    public_repos?: number;
    message?: string;
  };
  if (user.message) throw new Error(`REST error: ${user.message}`);

  const stars = await fetchStars(headers);

  let totalContributions = 0;
  let totalCommits = 0;
  let totalPRs = 0;
  let totalIssues = 0;
  let allWeeks: ContributionWeek[] = [];

  if (TOKEN) {
    const summary = await graphql<{
      user: {
        createdAt: string;
        contributionsCollection: {
          totalCommitContributions: number;
          totalPullRequestContributions: number;
          totalIssueContributions: number;
          contributionCalendar: {
            totalContributions: number;
            weeks: ContributionWeek[];
          };
        };
      };
    }>(
      `query($login: String!) {
        user(login: $login) {
          createdAt
          contributionsCollection {
            totalCommitContributions
            totalPullRequestContributions
            totalIssueContributions
            contributionCalendar {
              totalContributions
              weeks {
                contributionDays {
                  contributionCount
                  date
                }
              }
            }
          }
        }
      }`,
      { login: USERNAME },
      headers,
    );

    const cc = summary.user.contributionsCollection;
    totalCommits = cc.totalCommitContributions ?? 0;
    totalPRs = cc.totalPullRequestContributions ?? 0;
    totalIssues = cc.totalIssueContributions ?? 0;
    totalContributions = cc.contributionCalendar?.totalContributions ?? 0;
    allWeeks = cc.contributionCalendar?.weeks ?? [];

    const startYear = Number(summary.user.createdAt.slice(0, 4));
    const currentYear = new Date().getUTCFullYear();
    if (startYear < currentYear) {
      const extraWeeks: ContributionWeek[] = [];
      for (let year = startYear; year < currentYear; year++) {
        const yearly = await graphql<{
          user: {
            contributionsCollection: {
              contributionCalendar: { weeks: ContributionWeek[] };
            };
          };
        }>(
          `query($login: String!, $from: DateTime!, $to: DateTime!) {
            user(login: $login) {
              contributionsCollection(from: $from, to: $to) {
                contributionCalendar {
                  weeks {
                    contributionDays {
                      contributionCount
                      date
                    }
                  }
                }
              }
            }
          }`,
          {
            login: USERNAME,
            from: `${year}-01-01T00:00:00Z`,
            to: `${year}-12-31T23:59:59Z`,
          },
          headers,
        );
        extraWeeks.push(...(yearly.user.contributionsCollection.contributionCalendar.weeks ?? []));
      }
      if (extraWeeks.length > 0) {
        allWeeks = [...extraWeeks, ...allWeeks];
      }
    }
  }

  return {
    name: user.name || USERNAME,
    publicRepos: user.public_repos ?? 0,
    stars,
    totalCommits,
    totalPRs,
    totalIssues,
    totalContributions,
    weeks: allWeeks.slice(-26),
    streak: computeStreak(allWeeks),
    publicGists: user.public_gists ?? 0,
    memberSince: user.created_at ? new Date(user.created_at).getUTCFullYear() : 2023,
  };
}

function buildSlantedDitherBanner(): string {
  const width = 800;
  const height = 180;
  const cell = 4;
  const layers: Record<string, string> = { [FIELD]: "", [BLUE]: "", [CYAN]: "" };

  for (let j = 0; j < height / cell; j++) {
    for (let i = 0; i < width / cell; i++) {
      const x = i * cell;
      const y = j * cell;
      const u = x + 0.43 * y;
      const threshold = (BAYER_4X4[j % 4][i % 4] + 0.5) / 16;
      const fade = 0.95 - 0.7 * (y / height);
      const field = smoothstep(380, 820, u) * (0.6 + 0.3 * Math.sin(u / 34 + Math.sin(y / 22) * 0.8));
      const blue = u >= 620 && u < 668 ? fade : 0;
      const cyan = u >= 684 && u < 732 ? fade : 0;
      const colour = cyan > threshold ? CYAN : blue > threshold ? BLUE : field > threshold ? FIELD : null;
      if (colour) layers[colour] += `M${x} ${y}h${cell}v${cell}h-${cell}z`;
    }
  }

  const paths = Object.entries(layers)
    .map(([fill, d]) => (d ? `<path fill="${fill}" d="${d}"/>` : ""))
    .join("\n");

  const lines = [
    "SPŠIT // KNM, SLOVAKIA",
    "INFRA &amp; FULL-STACK",
    "BUILDING STUDENTHOST",
  ];
  const cycleSec = 12;
  const animatedLines = lines
    .map((text, idx) => {
      const delay = idx * 4;
      return `<text x="36" y="124" class="line line-${idx}" style="animation-delay: ${delay}s;">${text}</text>`;
    })
    .join("\n  ");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Martin Michalec">
  <style>
    .title {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 34px;
      font-weight: 700;
      fill: ${FOREGROUND};
    }
    .line {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 16px;
      fill: ${CYAN};
      opacity: 0;
      clip-path: inset(0 100% 0 0);
      animation: typeCycle ${cycleSec}s steps(24, end) infinite;
    }
    @keyframes typeCycle {
      0%   { opacity: 1; clip-path: inset(0 100% 0 0); }
      10%  { opacity: 1; clip-path: inset(0 0% 0 0); }
      28%  { opacity: 1; clip-path: inset(0 0% 0 0); }
      33%  { opacity: 0; clip-path: inset(0 0% 0 0); }
      100% { opacity: 0; clip-path: inset(0 100% 0 0); }
    }
  </style>
  <rect width="${width}" height="${height}" fill="${NAVY}" />
  <g shape-rendering="crispEdges">
${paths}
  </g>
  <text x="36" y="88" class="title">MARTIN MICHALEC</text>
  ${animatedLines}
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="none" stroke="#fff" stroke-opacity=".12" />
</svg>`;
}

function buildTelemetryCard(stats: TelemetryStats): string {
  const weeks = stats.weeks ?? [];
  const s = stats.streak;
  const hasRealData = weeks.some((w) =>
    (w.contributionDays ?? []).some((d) => d.contributionCount > 0),
  );
  const hasActivity =
    stats.totalContributions > 0 ||
    s.longest > 0 ||
    stats.totalCommits > 0 ||
    stats.totalPRs > 0 ||
    stats.totalIssues > 0;

  const width = 800;
  const height = 210;
  const pad = 28;
  const cell = 4;
  const layers: Record<string, string> = { [FIELD]: "", [BLUE]: "", [CYAN]: "" };

  for (let j = 0; j < height / cell; j++) {
    for (let i = Math.floor((width * 0.72) / cell); i < width / cell; i++) {
      const x = i * cell;
      const y = j * cell;
      const u = x + 0.43 * y;
      const threshold = (BAYER_4X4[j % 4][i % 4] + 0.5) / 16;
      const fade = 0.92 - 0.65 * (y / height);
      const field = smoothstep(585, 845, u) * 0.65;
      const blue = u >= 715 && u < 748 ? fade : 0;
      const cyan = u >= 768 && u < 800 ? fade : 0;
      const colour =
        cyan > threshold ? CYAN : blue > threshold ? BLUE : field > threshold ? FIELD : null;
      if (colour) layers[colour] += `M${x} ${y}h${cell}v${cell}h-${cell}z`;
    }
  }

  const ditherPaths = Object.entries(layers)
    .map(([fill, d]) => (d ? `<path fill="${fill}" d="${d}"/>` : ""))
    .join("\n");

  const metrics = hasActivity
    ? [
        { label: "STARS", value: String(stats.stars), sub: "OWNED", accent: false },
        { label: "COMMITS (1Y)", value: String(stats.totalCommits), sub: "GRAPHQL", accent: false },
        { label: "PRS (1Y)", value: String(stats.totalPRs), sub: "GRAPHQL", accent: true },
        { label: "ISSUES (1Y)", value: String(stats.totalIssues), sub: "GRAPHQL", accent: false },
        { label: "STREAK", value: `${s.current}D`, sub: `BEST ${s.longest}D`, accent: false },
      ]
    : [
{ label: "REPOS", value: String(stats.publicRepos ?? 0), sub: "PUBLIC", accent: false },
{ label: "STARS", value: String(stats.stars ?? 0), sub: "OWNED", accent: true },
{ label: "GISTS", value: String(stats.publicGists ?? 0), sub: "PUBLIC", accent: false },
{ label: "SINCE", value: String(stats.memberSince ?? 2023), sub: "UTC", accent: false },

      ];


  const colW = hasActivity ? 104 : 122;
  const metricSvg = metrics
    .map((m, idx) => {
      const x = pad + idx * colW;
      const isCompactText = !/^\d+D?$/.test(m.value) && m.value.length > 4;
      const fontSize = isCompactText ? 21 : 28;
      return `
        <text x="${x}" y="88" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" fill="${MUTED}">${escapeXml(m.label)}</text>
        <text x="${x}" y="126" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="${fontSize}" font-weight="700" fill="${m.accent ? CYAN : FOREGROUND}">${escapeXml(m.value)}</text>
        <text x="${x}" y="148" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="10" fill="${MUTED}">${escapeXml(m.sub)}</text>
      `;
    })
    .join("\n");

  const footer = hasRealData
    ? `<g shape-rendering="crispEdges">\n    ${weeks
        .slice(-26)
        .map((week, wx) => {
          const sum = (week.contributionDays ?? []).reduce((acc, d) => acc + d.contributionCount, 0);
          const h = sum === 0 ? 4 : Math.min(22, 6 + sum * 2);
          const fill = sum >= 12 ? CYAN : sum >= 4 ? BLUE : sum > 0 ? FIELD : "#101b33";
          return `<rect x="${pad + wx * 20}" y="${184 - h}" width="16" height="${h}" fill="${fill}" />`;
        })
        .join("\n    ")}\n  </g>`
    : `
      <rect x="${pad}" y="176" width="490" height="3" fill="#101b33" />
      <rect x="${pad}" y="176" width="160" height="3" fill="${BLUE}" />
    `;

  const headerLabel = USERNAME.toUpperCase();

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="GitHub Telemetry">
  <rect width="${width}" height="${height}" fill="${NAVY}" />
  <g shape-rendering="crispEdges">
${ditherPaths}
  </g>
  <text x="${pad}" y="40" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="12" fill="${MUTED}">SYS.TELEMETRY // ${escapeXml(headerLabel)}</text>
  <line x1="${pad}" y1="54" x2="544" y2="54" stroke="#fff" stroke-opacity=".12" />
  ${metricSvg}
  ${footer}
  <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" fill="none" stroke="#fff" stroke-opacity=".12" />
</svg>`;
}

fs.mkdirSync(DIST, { recursive: true });
const stats = await fetchStats();
fs.writeFileSync(path.join(DIST, "dither-banner.svg"), buildSlantedDitherBanner());
fs.writeFileSync(path.join(DIST, "dither-telemetry.svg"), buildTelemetryCard(stats));
console.log("Generated dist/dither-banner.svg and dist/dither-telemetry.svg");
