// Reads public GitHub data for the profile cards and saves it to profile/data/github.json.
// Needs GITHUB_TOKEN. A PROFILE_TOKEN of the profile owner also counts private commits.
// With no token it exits quietly.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
const token = process.env.PROFILE_TOKEN || process.env.GITHUB_TOKEN;

if (!token) {
  console.log('fetch: no GITHUB_TOKEN set, skipping. The cards will use sample data.');
  process.exit(0);
}

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'profile-cards',
    },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) {
    throw new Error(`GraphQL failed (${res.status}): ${JSON.stringify(body.errors || body)}`);
  }
  return body.data;
}

const USER_QUERY = `
query($login: String!) {
  user(login: $login) {
    createdAt
    followers { totalCount }
    pullRequests { totalCount }
    issues { totalCount }
    contributionsCollection {
      totalCommitContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount contributionLevel } }
      }
    }
  }
}`;

const REPO_QUERY = `
query($login: String!, $after: String) {
  user(login: $login) {
    repositories(ownerAffiliations: OWNER, isFork: false, first: 100, after: $after) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        isPrivate
        stargazerCount
        languages(first: 12, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name color } }
        }
      }
    }
  }
}`;

// Public, non-fork repos of the orgs named in config.json (orgs you run, like watchthelight-labs).
const ORG_QUERY = `
query($org: String!, $after: String) {
  organization(login: $org) {
    repositories(isFork: false, privacy: PUBLIC, first: 100, after: $after) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        isPrivate
        stargazerCount
        languages(first: 12, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name color } }
        }
      }
    }
  }
}`;

const LEVEL = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };

const login = config.username;
const u = (await gql(USER_QUERY, { login })).user;
// PROFILE_TOKEN is the owner's own read-only token, which also sees private commits.
// The workflow's GITHUB_TOKEN sees public ones only.
const ownToken = Boolean(process.env.PROFILE_TOKEN);

let repos = [];
let after = null;
let totalRepos = 0;
do {
  const page = (await gql(REPO_QUERY, { login, after })).user.repositories;
  totalRepos = page.totalCount;
  repos = repos.concat(page.nodes);
  after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
} while (after);

const orgs = config.orgs || [];
for (const org of orgs) {
  let cursor = null;
  do {
    const page = (await gql(ORG_QUERY, { org, after: cursor })).organization.repositories;
    repos = repos.concat(page.nodes);
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    if (!cursor) totalRepos += page.totalCount;
  } while (cursor);
}

const languages = {};
for (const r of repos) {
  for (const e of r.languages.edges) {
    const key = e.node.name;
    languages[key] = languages[key] || { name: key, color: e.node.color, size: 0 };
    languages[key].size += e.size;
  }
}

const cc = u.contributionsCollection;
const days = cc.contributionCalendar.weeks.flatMap((w) =>
  w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: LEVEL[d.contributionLevel] ?? 0 })),
);

const data = {
  fetchedAt: new Date().toISOString(),
  login,
  stats: {
    // restrictedContributionsCount is every private contribution (issues and reviews too),
    // so it is not added here. Commits are the public ones unless the token is the owner's.
    commits: cc.totalCommitContributions,
    commitsPrivate: ownToken,
    prs: u.pullRequests.totalCount,
    issues: u.issues.totalCount,
    orgs,
    stars: repos.reduce((s, r) => s + r.stargazerCount, 0),
    repos: totalRepos,
    followers: u.followers.totalCount,
  },
  languages: Object.values(languages).sort((a, b) => b.size - a.size),
  calendar: { total: cc.contributionCalendar.totalContributions, days },
};

await mkdir(join(here, 'data'), { recursive: true });
await writeFile(join(here, 'data', 'github.json'), JSON.stringify(data, null, 2));
console.log(`fetch: saved ${days.length} days, ${repos.length} repos (${orgs.length} orgs), ${data.languages.length} languages.`);
console.log(`fetch: commits ${data.stats.commits}${ownToken ? '' : ' public'}, PRs ${data.stats.prs}, issues ${data.stats.issues}, stars ${data.stats.stars}, repos ${data.stats.repos}.`);
